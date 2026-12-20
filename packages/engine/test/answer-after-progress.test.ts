import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type Brain,
  type BrainTurn,
  createAgentConversation,
  createJobHandlers,
  drainOutbox,
  insertMessage,
  openDm,
  quietForPeople,
  SAY_NOW_TOOL,
  type ToolSource,
} from "../src";
import { deliverNotice } from "../src/delivery";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

setDefaultTimeout(30_000);
let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const progress = "Vou reunir as referências e enviar o quadro.";
const answer = "O quadro das três referências está pronto.";

async function returned(
  where: "dm" | "named" | "thread",
  recover: boolean,
  offered = true,
  options: { quiet?: boolean; grok?: boolean; noFailure?: boolean; connected?: boolean; promise?: boolean } = {},
) {
  const kind = options.grok ? "grok" : "antigravity";
  const calls: string[] = [];
  const source: ToolSource = {
    name: "test-computer",
    tools: async () => [
      {
        name: "run_code",
        description: "Read an existing report.",
        ...(options.connected ? { connectionId: crypto.randomUUID() } : {}),
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          calls.push("checked");
          return { content: "3 sources" };
        },
      },
    ],
  };
  f = await setup({
    sayNow: true,
    toolSources: offered ? [source] : [],
    judge: (job, _id, state) =>
      options.promise && job === "follow_through" ? (state.reply === progress ? "continue" : "done") : undefined,
  });
  const orgId = f.org.id;
  const agentId = f.agent.id;
  const p = await pairMachine(f, f.owner.id, orgId, {
    name: "Computer",
    os: "linux",
    arch: "x64",
    version: "0.1.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  await f.db.update(schema.agents).set({ machineId: p.machineId, brain: kind }).where(eq(schema.agents.id, agentId));
  const dm = await openDm(f.db, f.owner.id, orgId, { agentId });
  const channelId =
    where === "thread"
      ? f.general.id
      : where === "dm"
        ? dm.id
        : (
            await createAgentConversation(f, f.owner.id, orgId, {
              agentId,
              requestId: crypto.randomUUID(),
              title: "Research",
            })
          ).channelId;
  const root = await insertMessage(f.db, {
    orgId,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: "Compare as referências.",
  });
  const threadId = where === "thread" ? root.id : null;
  const [first] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      channelId,
      agentId,
      status: "done",
      triggerMessageId: root.id,
      threadRootId: root.id,
      trigger: where === "thread" ? "mention" : "dm",
      replyInThread: !!threadId,
      hop: 1,
      startedAt: new Date(),
      finishedAt: new Date(),
    })
    .returning();
  if (!first) throw new Error("missing original run");
  const turns: BrainTurn[] = [];
  const brain: Brain = {
    kind,
    async *run(turn, io) {
      turns.push(turn);
      if (options.promise && (turns.length === 1 || turns.length === 3)) {
        yield { type: "done", text: turns.length === 1 ? progress : recover ? answer : "" };
        return;
      }
      if (turns.length === 1 && !options.quiet) {
        const call = { id: "line", name: SAY_NOW_TOOL, input: { text: progress } };
        yield { type: "tool_call", ...call, executed: await io.executeTool(call) };
      }
      if (recover && turns.length > 1 && turn.trigger.includes("run_code")) {
        const call = { id: "check", name: "run_code", input: {} };
        yield { type: "tool_call", ...call, executed: await io.executeTool(call) };
        yield { type: "done", text: answer };
        return;
      }
      yield {
        type: "tool_call",
        id: `native-${turns.length}`,
        name: options.grok ? "run_terminal_command" : "run_command",
        input: {},
        executed: { isError: !options.noFailure, content: "synthetic private diagnostics" },
      };
      yield { type: "done", text: "" };
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { [kind]: () => brain },
    machines: {
      status: async (id) => ({
        id,
        orgId,
        name: "Computer",
        online: true,
        execAllowed: true,
        os: "linux",
        protocol: MACHINE_PROTOCOL_VERSION,
        executors: {
          [kind]: { version: options.grok ? "grok 1.0.106" : "agy 1.5.30" },
          detectedAt: new Date().toISOString(),
        },
      }),
    },
  });
  await f.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId,
      channelId,
      agentId,
      threadId,
      hop: 1,
      stretchId: first.id,
      trigger: where === "thread" ? "mention" : "dm",
      notice: {
        kind: "consult_reply",
        refs: { runId: first.id },
        from: "@research",
        text: "Três referências conferidas.",
      },
      after: first,
    }),
  );
  await drainOutbox(f.db, handlers);
  await drainOutbox(f.db, handlers);
  const runs = (await f.db.select().from(schema.agentRuns)).filter((r) => r.id !== first.id);
  const messages = (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt))).filter(
    (m) => m.authorType === "agent" && !m.meta.notice,
  );
  expect(runs).toHaveLength(1);
  if (!options.quiet) expect(messages[0]?.body).toBe(progress);
  for (const m of messages) {
    expect(m).toMatchObject({ channelId, threadId, authorAgentId: agentId });
    expect(JSON.stringify(m)).not.toContain("synthetic private diagnostics");
  }
  return { calls, turns, run: runs[0], messages };
}

for (const place of ["dm", "named", "thread"] as const) {
  for (const recover of [true, false]) {
    test(`returned consultation in a ${place}: public promise then denied command, recovery ${recover}`, async () => {
      const { run, messages, turns, calls } = await returned(place, recover, true, {
        promise: true,
        grok: place === "thread",
      });
      expect(turns).toHaveLength(3);
      expect(turns[2]?.trigger).toContain("Only your progress message reached");
      expect(turns[2]?.trigger).not.toContain("synthetic private diagnostics");
      expect(messages).toHaveLength(2);
      if (recover) {
        expect(run?.status).toBe("done");
        expect(messages[1]?.body).toBe(answer);
      } else {
        expect(run?.status).toBe("failed");
        expect(messages[1]?.meta).toMatchObject({ bodyCode: "brain_interrupted", replyMissing: { runId: run?.id } });
      }
      expect(calls).toEqual([]);
      expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
    });
  }

  test(`a colleague's result in a ${place}: a refused native command uses the offered bridge once, without replay`, async () => {
    const { run, messages, turns, calls } = await returned(place, true);
    expect(run?.status).toBe("done");
    expect(messages.map((m) => m.body)).toEqual([progress, answer]);
    expect(calls).toEqual(["checked"]);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.system).not.toContain("Use them freely to read and investigate");
    expect(turns[1]?.trigger).toContain("run_code");
    expect(turns[1]?.trigger).not.toContain("synthetic private diagnostics");
    expect(turns[1]?.runId).toBe(turns[0]?.runId);
  });
}

for (const place of ["named", "thread"] as const) {
  test(`no command tool in a ${place}: an exhausted answer closes the promise once, in place`, async () => {
    const { calls, messages, turns, run } = await returned(place, false, false);
    expect(run).toMatchObject({ status: "failed", error: "cli_empty: Antigravity CLI", replyMessageId: null });
    expect(calls).toEqual([]);
    expect(turns).toHaveLength(3);
    expect(turns[1]?.trigger).not.toContain("run_code");
    expect(messages).toHaveLength(2);
    expect(messages[1]?.meta).toMatchObject({ replyMissing: { runId: run?.id } });
    expect(quietForPeople(messages[1]?.meta ?? {})).toBe(true);
    expect(turns[2]?.trigger).toContain("Do not call any more tools");
    expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
  });
}

test("a returned consultation that never posted a progress line still leaves a single failure notice", async () => {
  const { messages, run } = await returned("dm", false, true, { quiet: true });
  expect(messages).toHaveLength(1);
  expect(messages[0]?.agentRunId).toBeNull();
  expect(messages[0]?.meta).toMatchObject({ bodyCode: "brain_interrupted", replyMissing: { runId: run?.id } });
  expect(run?.status).toBe("failed");
});

test("a successful native command does not switch tools or ask for its execution again", async () => {
  const { calls, turns } = await returned("thread", true, true, { noFailure: true });
  expect(calls).toEqual([]);
  expect(turns[1]?.trigger).not.toContain("run_code");
  expect(turns[1]?.trigger).not.toContain("failed");
});

test("a connected service with the same tool name is not the workspace command tool", async () => {
  const { calls, turns } = await returned("named", true, true, { connected: true });
  expect(turns[1]?.trigger).not.toContain("run_code");
  expect(calls).toEqual([]);
});

test("Grok can finish after a denied native command, in the original topic", async () => {
  const { messages, run, turns, calls } = await returned("thread", true, true, { grok: true });
  expect(run?.status).toBe("done");
  expect(messages.map((m) => m.body)).toEqual([progress, answer]);
  expect(calls).toEqual(["checked"]);
  expect(turns).toHaveLength(2);
});
