import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  createJobHandlers,
  createRoutine,
  drainOutbox,
  listMessages,
  type MachineStatus,
  suspendRunForTool,
} from "../src";
import { runColumns } from "../src/run-state";
import { justBefore } from "./engine-brains-fixtures";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { fire } from "./routine-fixtures";

/**
 * A routine's run whose computer turn stops with an error after tools ran: nobody asks it again, so it goes on once in
 * its session; a second such end fails it, posting nothing.
 */

let f: Fixture;
afterEach(() => f?.close());

const RUNNER = {
  hostname: "mac",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.8.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: 8,
  executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
});

async function scene(script: (n: number, turn: BrainTurn) => BrainEvent[] | AsyncIterable<BrainEvent>) {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const deps = { db: f.db, pubsub: f.pubsub, publicUrl: "https://example.com" };
  const paired = await pairMachine(deps, f.owner.id, f.org.id, { name: "MacBook", ...RUNNER, exec: true });
  await f.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      const n = seen.length;
      seen.push({ ...turn, system: "", messages: [] });
      yield* script(n, turn);
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const routineDeps = { db: f.db, pubsub: f.pubsub, context: f.context };
  const routine = await createRoutine(routineDeps, f.owner.id, f.org.id, {
    name: "Merge queue",
    agentId: f.agent.id,
    prompt: "Merge the green pull requests.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await fire(f, routine.id, new Date(), "schedule");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  const [firing] = await f.db.select().from(schema.routineRuns);
  const lines = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).filter((m) => m.author.type === "agent");
  return { run, firing, lines, seen };
}

const cut = (id: string): BrainEvent[] => [
  { type: "tool_call", id, name: "Bash", input: { command: "gh pr merge 12" }, executed: { content: "merged" } },
  {
    type: "error",
    code: "runner_error",
    message: 'Failed query: select "status", "reply" from "machine_rpc"',
    retryable: false,
  },
];

test("a routine's run cut after tools goes on once in its session and finishes there", async () => {
  const { run, firing, lines, seen } = await scene((n) => (n === 0 ? cut("b-1") : [{ type: "done", text: "Done." }]));

  expect(run?.status).toBe("done");
  expect(firing?.status).not.toBe("failed");
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("do not repeat: Bash");
  expect(seen[1]?.session?.id).toBe(seen[0]?.session?.id);
  expect(lines).toHaveLength(0);
});

test("cut again after its one retry, the firing fails and nothing is posted (ADR 0053 §5)", async () => {
  const { run, firing, lines, seen } = await scene((n) => cut(`b-${n}`));

  expect(seen).toHaveLength(2);
  expect(run?.status).toBe("failed");
  expect(run?.error).toStartWith("brain_interrupted");
  expect([firing?.status, firing?.code]).toEqual(["failed", "runner_error"]);
  expect(lines).toHaveLength(0);
});

test("a call with no recorded end doesn't stop a routine's run: it goes on, told to check that call first", async () => {
  const { run, seen } = await scene((n) =>
    n === 0 ? [{ type: "tool_started", id: "b-0", name: "Bash" }, ...cut("b-1")] : [{ type: "done", text: "Done." }],
  );

  expect(run?.status).toBe("done");
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("no result recorded: Bash. Each may or may not have taken effect");
});

test("a runner that says no call's start: a routine's run goes on told that one may have been running", async () => {
  const { seen } = await scene((n) => (n === 0 ? cut("b-1") : [{ type: "done", text: "Done." }]));

  expect(seen[1]?.trigger).toContain("A command of yours may have been running when the turn was cut");
});

test("a call that paused a routine's run while the crash was handled: it waits with that call, no second turn beside it", async () => {
  const { run, seen } = await scene(async function* (n, turn) {
    if (n > 0) return yield { type: "done", text: "Done." };
    yield* cut("b-1").slice(0, -1);
    const [row] = await f.db.select(runColumns).from(schema.agentRuns).where(eq(schema.agentRuns.id, turn.runId));
    if (!row) throw new Error("no run");
    const pause = { type: "wait" as const, id: "decision-1", content: "Asked." };
    justBefore(
      (query, params) => query.startsWith('update "agent_runs"') && params.includes("routineResumed"),
      () => suspendRunForTool({ db: f.db, pubsub: f.pubsub, tools: null }, row, { id: "ask-1", name: "ask" }, pause),
    );
    yield* cut("b-1").slice(-1);
  });

  expect(seen).toHaveLength(1);
  expect(run?.status).toBe("waiting_input");
  expect(run?.transcript).toMatchObject({ pending: { calls: [{ toolUseId: "ask-1", waitId: "decision-1" }] } });
});
