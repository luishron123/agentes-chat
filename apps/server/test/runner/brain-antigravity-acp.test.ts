import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AGY_CHAT_AGENT, AGY_SIGN_IN_FILE } from "../../runner/agy-home";
import {
  AGY_REFUSED_WORDS,
  type AntigravityBrainContext,
  type AntigravityBrainTurnRequest,
  type AntigravityTurnInput,
  type AntigravityTurnOptions,
  antigravityChatsFile,
  handleAntigravityBrainTurn,
  runAntigravityTurn,
} from "../../runner/brain-antigravity";
import {
  AGY_ACP_MAX_SESSIONS,
  AGY_ACP_PROMPT_LEAD,
  type AgyAcpCallIdentity,
  AgyAcpServers,
  type AgyAcpTurn,
  agyAcpArgs,
  agyAcpCaps,
  agyAcpChatBreach,
  agyAcpFlagFile,
  agyAcpModeFine,
  agyAcpPermission,
  agyAcpPermissionReply,
  agyAcpPromptText,
  agyAcpTraceLine,
  readAgyAcpFlag,
} from "../../runner/brain-antigravity-acp";
import { type CodexBrainEvent, CodexThreads } from "../../runner/brain-codex";
import { CODEX_MCP_SERVER, McpBridge, type McpTaskInfo } from "../../runner/mcp";
import type { Spawn } from "../../runner/scope-gate";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
const pools: AgyAcpServers[] = [];
afterEach(() => {
  for (const p of pools.splice(0)) p.close();
  delete process.env.FAKE_AGY_ACP_LOG;
  delete process.env.FAKE_AGY_ACP_SCENARIO;
  delete process.env.FAKE_SECRET;
  removeDirs(dirs);
});

const posix = process.platform !== "win32";
const FAKE_ACP = path.join(import.meta.dir, "fake-agy-acp.mjs");
const FAKE_P = path.join(import.meta.dir, "fake-agy.mjs");
const RUN = "0193aaaa-0000-7000-8000-0000000000c1";
const SESSION = "0193cccc-0000-7000-8000-0000000000c1";
const OTHER_SESSION = "0193cccc-0000-7000-8000-0000000000c2";
const AGENT = "0193aaaa-bbbb-7ccc-8ddd-eeeeffff00c1";
const AGENT_B = "0193aaaa-bbbb-7ccc-8ddd-eeeeffff00c2";
const ACCOUNT = "0193eeee-0000-7000-8000-0000000000c1";
const ACCOUNT_2 = "0193eeee-0000-7000-8000-0000000000c2";
const NOW = Date.parse("2026-11-04T12:00:00Z");
const SYSTEM = "You are Dev.";

/** `agy acp` runs the fake ACP server; anything else (`-p`) the fake `agy` of `brain-antigravity.test.ts`. */
const spawnFake = ((_file, args, options) =>
  spawn(process.execPath, [args[0] === "acp" ? FAKE_ACP : FAKE_P, ...args], options)) as Spawn;

const runId = (n: number) => RUN.replace(/1$/, String(n % 10));

async function until(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const alive = (pid: number | undefined) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A signed-in account folder (the `-p` fake reads its sign-in file; the ACP one doesn't). */
function account(root: string, id: string) {
  const dir = path.join(root, "accounts", id);
  mkdirSync(path.dirname(path.join(dir, AGY_SIGN_IN_FILE)), { recursive: true });
  writeFileSync(path.join(dir, AGY_SIGN_IN_FILE), JSON.stringify({ access_token: "a", refresh_token: "r" }));
  return dir;
}

function setup(o: { flag?: unknown; scenario?: Record<string, unknown>; idleMs?: number } = {}) {
  const root = tempDir("agy-acp-");
  dirs.push(root);
  const runnerHome = path.join(root, "home");
  const ws = path.join(root, "ws");
  for (const d of [path.join(runnerHome, "brain"), ws]) mkdirSync(d, { recursive: true });
  const accountDir = account(root, ACCOUNT);
  const log = path.join(root, "acp.log");
  const scenario = path.join(root, "scenario.json");
  writeFileSync(scenario, JSON.stringify(o.scenario ?? {}));
  process.env.FAKE_AGY_ACP_LOG = log;
  process.env.FAKE_AGY_ACP_SCENARIO = scenario;
  if (o.flag !== undefined) {
    writeFileSync(agyAcpFlagFile(runnerHome), typeof o.flag === "string" ? o.flag : JSON.stringify(o.flag));
  }
  const runs = new Map<string, McpTaskInfo>();
  const lines: string[] = [];
  const pool = new AgyAcpServers({
    runs,
    log: (l) => lines.push(l),
    startTimeoutMs: 5000,
    cancelWaitMs: 300,
    ...(o.idleMs ? { idleMs: o.idleMs } : {}),
  });
  pools.push(pool);
  const chats = new CodexThreads(antigravityChatsFile(runnerHome));
  return {
    root,
    runnerHome,
    ws,
    accountDir,
    log,
    runs,
    lines,
    pool,
    chats,
    scenario: (s: Record<string, unknown>) => writeFileSync(scenario, JSON.stringify(s)),
  };
}
type Setup = ReturnType<typeof setup>;

const ON = { agents: [AGENT] };

interface TurnOver {
  input?: Partial<AntigravityTurnInput>;
  opts?: Partial<AntigravityTurnOptions>;
  turn?: Partial<AgyAcpTurn>;
}

/** One turn through the pool; `-p` (counted) is the real `-p` turn on the fake `agy`. */
function start(t: Setup, over: TurnOver = {}) {
  const events: CodexBrainEvent[] = [];
  const out = { events, viaP: 0, warm: [] as boolean[] };
  const input: AntigravityTurnInput = {
    runId: RUN,
    sessionId: SESSION,
    cwd: t.ws,
    system: SYSTEM,
    prompt: "run the tests",
    mcp: { token: "tok_run" },
    account: { id: ACCOUNT, home: t.accountDir },
    profile: "work",
    ...over.input,
  };
  const opts: AntigravityTurnOptions = {
    chats: t.chats,
    emit: (e) => events.push(e),
    signal: new AbortController().signal,
    runnerHome: t.runnerHome,
    mcpCommand: ["/usr/bin/agentes-runner"],
    socketPath: path.join(t.runnerHome, "mcp.sock"),
    env: {},
    spawn: spawnFake,
    platform: "linux",
    ...over.opts,
  };
  const turn: AgyAcpTurn = {
    agentId: AGENT,
    folder: input.cwd,
    runnerHome: t.runnerHome,
    warm: (w) => out.warm.push(w),
    ...over.turn,
  };
  const done = t.pool.turn(input, opts, turn, async () => {
    out.viaP++;
    await runAntigravityTurn(input, opts);
  });
  return { out, done };
}

async function turnOn(t: Setup, over: TurnOver = {}) {
  const { out, done } = start(t, over);
  await done;
  return out;
}

type Entry = {
  start?: true;
  pid?: number;
  args?: string[];
  run?: string;
  token?: string;
  env?: Record<string, string>;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  text?: string;
  permissionAnswer?: unknown;
  authenticateCalled?: true;
};
const entries = (t: Setup): Entry[] =>
  existsSync(t.log)
    ? readFileSync(t.log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Entry)
    : [];
const starts = (t: Setup) => entries(t).filter((e) => e.start);
const calls = (t: Setup, method: string) => entries(t).filter((e) => e.method === method);
const final = (events: CodexBrainEvent[]) => events.at(-1);
const said = (events: CodexBrainEvent[]) =>
  events
    .filter((e) => e.type === "text_delta")
    .map((e) => (e as { text: string }).text)
    .join("");

// 1
test.skipIf(!posix)(
  "the flag off (no file, unreadable, naming nobody or someone else): the turn is the -p turn, no agy acp starts",
  async () => {
    for (const flag of [undefined, "{not json", { agents: [] }, { agents: ["someone-else"], accounts: ["other"] }]) {
      const t = setup(flag === undefined ? {} : { flag });
      const out = await turnOn(t);
      expect(out.viaP).toBe(1);
      expect(final(out.events)).toMatchObject({ type: "done", text: "Let me check. All good." });
      expect(starts(t)).toHaveLength(0);
      expect(t.lines.join("\n")).not.toContain("agy acp");
    }
    // Read every turn: its values in their ranges, else the defaults.
    const t = setup({ flag: { accounts: [ACCOUNT], idleMinutes: 0, maxPerAgent: 9, maxTotal: 3, trace: "yes" } });
    expect(readAgyAcpFlag(t.runnerHome)).toEqual({
      agents: [],
      accounts: [ACCOUNT],
      chat: false,
      trace: false,
      idleMs: 10 * 60_000,
      maxPerAgent: 2,
      maxTotal: 3,
    });

    // Through the handler: a pool present and the flag off runs exactly today's turn.
    const root = tempDir("agy-acp-h-");
    dirs.push(root);
    const home = path.join(root, "home");
    const ws = path.join(root, "ws");
    for (const d of [home, ws]) mkdirSync(d, { recursive: true });
    const accountDir = account(root, ACCOUNT);
    const ctx = (acp?: AgyAcpServers): AntigravityBrainContext => ({
      folder: ws,
      exec: true,
      runnerHome: home,
      platform: "linux",
      accounts: {
        accountDir: (kind: string, id: string) => (kind === "antigravity" && id === ACCOUNT ? accountDir : null),
      },
      mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/agentes-runner"] },
      spawn: spawnFake,
      ...(acp ? { acp } : {}),
    });
    const req = (n: number): AntigravityBrainTurnRequest => ({
      runId: runId(n),
      kind: "antigravity",
      session: { id: SESSION.replace(/1$/, String(n)), resume: false },
      system: SYSTEM,
      prompt: "run the tests",
      mcp: { token: "tok_run" },
      agent: { id: AGENT, handle: "dev" },
      account: ACCOUNT,
    });
    const run = async (c: AntigravityBrainContext, r: AntigravityBrainTurnRequest) => {
      const events: CodexBrainEvent[] = [];
      await handleAntigravityBrainTurn(c, r, { signal: new AbortController().signal, emit: (e) => events.push(e) });
      return events;
    };
    const pool = new AgyAcpServers({ runs: new Map() });
    pools.push(pool);
    const without = await run(ctx(), req(3));
    const withPool = await run(ctx(pool), req(4));
    // Two runs differ only in their ids (the CLI's conversation, our session).
    const shape = (events: CodexBrainEvent[]) =>
      events.map((e) => ({
        ...e,
        ...("id" in e ? { id: "" } : {}),
        ...("session" in e ? { session: { id: "" } } : {}),
      }));
    expect(shape(withPool)).toEqual(shape(without));
    expect(pool.size).toBe(0);
  },
  30_000,
);

// 2, 3
test.skipIf(!posix)(
  "two turns of one conversation: one process, the second with no initialize nor session/new; the context only first",
  async () => {
    const t = setup({ flag: ON });
    const first = await turnOn(t);
    expect(first.viaP).toBe(0);
    expect(final(first.events)).toEqual({
      type: "done",
      text: "Let me check. \n\nAll good.",
      session: { id: SESSION },
    });
    expect(said(first.events)).toBe("Let me check. \n\nAll good.\n");
    // The CLI's own command is on the transcript; the call to our server isn't (the engine ran it).
    expect(first.events.filter((e) => e.type === "tool_call")).toEqual([
      expect.objectContaining({
        name: "run_command",
        input: { CommandLine: "bun test" },
        executed: { content: "3 pass\n" },
      }),
    ]);
    const second = await turnOn(t, { input: { runId: runId(2), prompt: "and now?" } });
    expect(final(second.events)).toMatchObject({ type: "done" });
    expect(first.warm).toEqual([false]);
    expect(second.warm).toEqual([true]);
    expect(starts(t)).toHaveLength(1);
    expect(starts(t)[0]?.args).toEqual(agyAcpArgs(false));
    expect(calls(t, "initialize")).toHaveLength(1);
    expect(calls(t, "session/new")).toHaveLength(1);
    const prompts = calls(t, "session/prompt");
    expect(prompts.map((p) => p.text)).toEqual([`${SYSTEM}\n\nrun the tests`, "and now?"]);
    expect(JSON.parse(readFileSync(antigravityChatsFile(t.runnerHome), "utf8"))).toEqual({
      [`${ACCOUNT}:${SESSION}`]: "acp-0001",
    });
    // `work` takes edits through the CLI's mode, set once.
    expect(calls(t, "session/set_mode").map((c) => c.params?.modeId)).toEqual(["accept-edits"]);
  },
  20_000,
);

// 4
test.skipIf(!posix)(
  "a process gone between turns: a new one resumes (or loads, its replay skipped); one it can't load starts anew with the context",
  async () => {
    const t = setup({ flag: ON });
    await turnOn(t);
    const kill = async () => {
      const pid = t.pool.processes()[0]?.pid;
      process.kill(pid as number, "SIGKILL");
      await until(() => t.pool.size === 0);
    };
    await kill();
    const resumed = await turnOn(t, { input: { runId: runId(2), prompt: "and now?" } });
    expect(final(resumed.events)).toMatchObject({ type: "done" });
    expect(starts(t)).toHaveLength(2);
    expect(calls(t, "session/resume").map((c) => c.params?.sessionId)).toEqual(["acp-0001"]);
    expect(calls(t, "session/prompt").at(-1)?.text).toBe("and now?");

    t.scenario({ noResume: true });
    await kill();
    const loaded = await turnOn(t, { input: { runId: runId(3), prompt: "still there?" } });
    expect(calls(t, "session/load").map((c) => c.params?.sessionId)).toEqual(["acp-0001"]);
    // The history the load replays is never this turn's.
    expect(said(loaded.events)).not.toContain("OLD REPLY");
    expect(final(loaded.events)).toMatchObject({ type: "done", text: "Let me check. \n\nAll good." });

    t.scenario({ loadFail: true });
    await kill();
    const anew = await turnOn(t, { input: { runId: runId(4), prompt: "hello?" } });
    expect(final(anew.events)).toMatchObject({ type: "done" });
    expect(calls(t, "session/new")).toHaveLength(2);
    expect(calls(t, "session/prompt").at(-1)?.text).toBe(`${SYSTEM}\n\nhello?`);
    expect(t.chats.get(`${ACCOUNT}:${SESSION}`)).toBe("acp-0002");
  },
  30_000,
);

// 5
test.skipIf(!posix)(
  "the bridge is the process's: idle between turns, the turn's run and server token during it; that token never in its env",
  async () => {
    const t = setup({ flag: ON });
    const { done } = start(t, { input: { prompt: "SLOW" } });
    await until(() => [...t.runs.values()].some((r) => r.running));
    const [id, during] = [...t.runs.entries()][0] as [string, McpTaskInfo];
    expect(during).toMatchObject({ running: true, runId: RUN, serverToken: "tok_run", cwd: t.ws, folder: t.ws });
    await done;
    const after = t.runs.get(id);
    expect(after).toMatchObject({ running: false, idle: true });
    expect(after?.runId).toBeUndefined();
    expect(after?.serverToken).toBeUndefined();
    const [started] = starts(t);
    expect(started?.run).toBe(id);
    expect(started?.token).toBe(after?.token);
    expect(JSON.stringify(started?.env)).not.toContain("tok_run");
    // The session's `mcpServers` is the same bridge: the process's id and local token.
    const bridge = (calls(t, "session/new")[0]?.params?.mcpServers as Record<string, unknown>[] | undefined)?.[0];
    expect(bridge).toMatchObject({ name: CODEX_MCP_SERVER, command: "/usr/bin/agentes-runner" });
    expect(bridge?.args).toEqual(["mcp", "--run", id]);
    expect(JSON.stringify(bridge)).toContain(after?.token as string);
    expect(JSON.stringify(bridge)).not.toContain("tok_run");
  },
  20_000,
);

// 6
test.skipIf(!posix)(
  "a changed signature starts another process; an agent never gets another's, nor an account another account's",
  async () => {
    const t = setup({ flag: { agents: [AGENT, AGENT_B] } });
    await turnOn(t, { opts: { env: { API_KEY: "one" } } });
    const firstPid = t.pool.processes()[0]?.pid;
    await turnOn(t, { input: { runId: runId(2) }, opts: { env: { API_KEY: "two" } } });
    expect(starts(t)).toHaveLength(2);
    await until(() => !alive(firstPid));
    await turnOn(t, { input: { runId: runId(3) }, opts: { env: { API_KEY: "two" }, mcpCommand: ["/opt/runner"] } });
    expect(starts(t)).toHaveLength(3);
    await turnOn(t, {
      input: { runId: runId(4) },
      opts: { env: { API_KEY: "two", TZ: "America/Sao_Paulo" }, mcpCommand: ["/opt/runner"] },
    });
    expect(starts(t)).toHaveLength(4);
    expect(t.pool.size).toBe(1);
    const same = { env: { API_KEY: "two", TZ: "America/Sao_Paulo" }, mcpCommand: ["/opt/runner"] };
    // The same conversation on another account, and another agent: processes of their own.
    const home2 = account(t.root, ACCOUNT_2);
    await turnOn(t, { input: { runId: runId(5), account: { id: ACCOUNT_2, home: home2 } }, opts: same });
    await turnOn(t, { input: { runId: runId(6) }, opts: same, turn: { agentId: AGENT_B } });
    expect(starts(t)).toHaveLength(6);
    const procs = t.pool.processes();
    expect(procs.map((p) => `${p.agentId.slice(-2)}:${p.account.slice(-2)}`).sort()).toEqual([
      "c1:c1",
      "c1:c2",
      "c2:c1",
    ]);
    expect(new Set(procs.map((p) => p.id)).size).toBe(3);
    expect(starts(t).map((s) => s.env?.HOME)).toContain(home2);
  },
  30_000,
);

// 7
test.skipIf(!posix)(
  "chat: a tool of the CLI's own, a subagent or a request for permission that isn't ours kills the process; ours passes",
  async () => {
    const t = setup({ flag: { agents: [AGENT], chat: true } });
    const chatDir = path.join(t.root, "chat");
    const chatTurn = (n: number, prompt: string) =>
      turnOn(t, { input: { runId: runId(n), prompt, chat: true, cwd: chatDir }, turn: { folder: chatDir } });
    const ok = await chatTurn(1, "BRIDGE_ONLY");
    expect(final(ok.events)).toMatchObject({ type: "done" });
    expect(starts(t)[0]?.args).toEqual(["acp", "--sandbox", "--agent", AGY_CHAT_AGENT]);
    expect(final((await chatTurn(2, "LAZY_MCP BRIDGE_ONLY")).events)).toMatchObject({ type: "done" });
    for (const [n, prompt, words] of [
      [3, "OWN_TOOL BRIDGE_ONLY", "view_file"],
      [4, "plain", "run_command"],
      [5, "SUBAGENT BRIDGE_ONLY", "another agent"],
      [6, "ASK BRIDGE_ONLY", "run_command"],
      [7, "LAZY_MCP OTHER_MCP BRIDGE_ONLY", "call_mcp_tool"],
      [8, "UNKNOWN BRIDGE_ONLY", "mystery_update"],
    ] as const) {
      const pid = t.pool.processes()[0]?.pid;
      const out = await chatTurn(n, prompt);
      expect(final(out.events)).toMatchObject({ type: "error", code: "tools_not_locked" });
      expect((final(out.events) as { message: string }).message).toContain(words);
      expect(out.viaP).toBe(0);
      // Killed with its tree, out of the pool, never used again.
      expect(t.pool.size).toBe(0);
      await until(() => !alive(pid));
    }
    // Not in the flag's `chat`: a chat turn stays on -p.
    writeFileSync(agyAcpFlagFile(t.runnerHome), JSON.stringify(ON));
    const off = await chatTurn(9, "BRIDGE_ONLY");
    expect(off.viaP).toBe(1);
    expect(t.lines.some((l) => l.includes("agy acp skipped: chat off"))).toBe(true);

    // The guard alone, on the shapes the CLI may use.
    const none = () => new Map<string, AgyAcpCallIdentity>();
    const ours = none();
    const call = (o: Record<string, unknown>) => ({ sessionUpdate: "tool_call", toolCallId: "c1", ...o });
    expect(agyAcpChatBreach(call({ name: `${CODEX_MCP_SERVER}/post_message` }), ours)).toBeNull();
    expect(
      agyAcpChatBreach({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" }, ours),
    ).toBeNull();
    expect(agyAcpChatBreach(call({ title: `post_message (${CODEX_MCP_SERVER} MCP Server)` }), none())).toBeNull();
    expect(agyAcpChatBreach(call({ title: "post_message" }), none())).toContain("tool of its own");
    expect(
      agyAcpChatBreach(call({ name: "call_mcp_tool", rawInput: { ServerName: CODEX_MCP_SERVER } }), none()),
    ).toBeNull();
    // A name that isn't ours beside one that is: stopped.
    expect(
      agyAcpChatBreach(
        call({ name: `${CODEX_MCP_SERVER}/x`, _meta: { antigravity: { toolName: "run_command" } } }),
        none(),
      ),
    ).toContain("tool of its own");
    expect(
      agyAcpChatBreach({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } }, ours),
    ).toBeNull();
    expect(agyAcpChatBreach({ sessionUpdate: "subagent_started" }, ours)).toContain("another agent");
  },
  40_000,
);

// 8
test.skipIf(!posix)(
  "permissions: never allow_always; plan refuses edits; work takes an edit inside the folder only; no option fits: cancelled",
  async () => {
    const options = [
      { optionId: "always", kind: "allow_always" },
      { optionId: "once", kind: "allow_once" },
      { optionId: "no", kind: "reject_once" },
    ];
    const edit = (file: string) => ({ toolCallId: "e", kind: "edit", locations: [{ path: file }] });
    const roots = ["/work/ws"];
    expect(agyAcpPermission(edit("/work/ws/a.md"), { chat: false, profile: "work", roots })).toBe("allow");
    expect(agyAcpPermission(edit("/work/ws/../x"), { chat: false, profile: "work", roots })).toBe("reject");
    expect(agyAcpPermission(edit("a.md"), { chat: false, profile: "work", roots })).toBe("reject");
    expect(agyAcpPermission(edit("/work/ws/a.md"), { chat: false, profile: "plan", roots })).toBe("reject");
    expect(agyAcpPermission(edit("/work/ws/a.md"), { chat: true, profile: "work", roots })).toBe("reject");
    expect(agyAcpPermission({ kind: "execute", title: "rm -rf /" }, { chat: false, profile: "work", roots })).toBe(
      "reject",
    );
    const ours = { name: `${CODEX_MCP_SERVER}/post_message` };
    expect(agyAcpPermission(ours, { chat: true, profile: "plan", roots })).toBe("allow");
    expect(agyAcpPermissionReply({ options }, "allow")).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
    expect(agyAcpPermissionReply({ options }, "reject")).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
    expect(agyAcpPermissionReply({ options: [{ optionId: "always", kind: "allow_always" }] }, "allow")).toEqual({
      outcome: { outcome: "cancelled" },
    });

    const t = setup({ flag: ON });
    const answers = () =>
      entries(t)
        .filter((e) => e.permissionAnswer !== undefined)
        .map((e) => e.permissionAnswer);
    await turnOn(t, { input: { prompt: "EDIT_IN" } });
    await turnOn(t, { input: { runId: runId(2), prompt: "EDIT_OUT" } });
    await turnOn(t, { input: { runId: runId(3), prompt: "ASK" } });
    await turnOn(t, { input: { runId: runId(4), prompt: "EDIT_IN", profile: "plan" } });
    expect(answers()).toEqual([
      { outcome: { outcome: "selected", optionId: "once" } },
      { outcome: { outcome: "selected", optionId: "reject" } },
      { outcome: { outcome: "selected", optionId: "reject" } },
      { outcome: { outcome: "selected", optionId: "reject" } },
    ]);
    expect(JSON.stringify(answers())).not.toContain("always");
    // A plan turn on a session a work turn left taking edits goes back to asking first.
    expect(calls(t, "session/set_mode").map((c) => c.params?.modeId)).toEqual(["accept-edits", "default"]);
  },
  30_000,
);

// 9
test.skipIf(!posix)(
  "a prompt starting with / reaches the model as text; any other not changed by a character",
  async () => {
    expect(agyAcpPromptText("/help")).toBe(`${AGY_ACP_PROMPT_LEAD}/help`);
    expect(agyAcpPromptText(" \n\t/logout now")).toBe(`${AGY_ACP_PROMPT_LEAD} \n\t/logout now`);
    for (const plain of ["hello /help", "", "  spaced\n", "a/b"]) expect(agyAcpPromptText(plain)).toBe(plain);
    const t = setup({ flag: ON });
    await turnOn(t);
    await turnOn(t, { input: { runId: runId(2), prompt: "  /help" } });
    expect(calls(t, "session/prompt").at(-1)?.text).toBe(`${AGY_ACP_PROMPT_LEAD}  /help`);
  },
);

// 10
test.skipIf(!posix)(
  "model and effort: changed only when they differ; one the session doesn't offer runs on -p before any prompt",
  async () => {
    const t = setup({ flag: ON });
    await turnOn(t, { input: { model: "gemini-4-argon-high", effort: "max" } });
    // The slug names its level: no effort sent; the model is the session's already.
    expect(calls(t, "session/set_config_option")).toHaveLength(0);
    await turnOn(t, { input: { runId: runId(2), model: "gemini-3.8-flash", effort: "max" } });
    expect(calls(t, "session/set_config_option").map((c) => [c.params?.configId, c.params?.value])).toEqual([
      ["model", "gemini-3.8-flash"],
      ["thought_level", "high"],
    ]);
    await turnOn(t, { input: { runId: runId(3), model: "gemini-3.8-flash", effort: "xhigh" } });
    expect(calls(t, "session/set_config_option")).toHaveLength(2);
    const prompts = calls(t, "session/prompt").length;
    const missing = await turnOn(t, { input: { runId: runId(4), model: "gemini-9-ultra" } });
    expect(missing.viaP).toBe(1);
    expect(calls(t, "session/prompt")).toHaveLength(prompts);
    expect(t.lines.some((l) => l.includes("agy acp skipped: model"))).toBe(true);
    expect(final(missing.events)).toMatchObject({ type: "done" });

    // No effort option: -p; models listed as `models`: `session/set_model`.
    const u = setup({ flag: ON, scenario: { noEffort: true, modelVia: "models" } });
    expect((await turnOn(u, { input: { model: "gemini-3.8-flash", effort: "high" } })).viaP).toBe(1);
    expect(calls(u, "session/prompt")).toHaveLength(0);
    expect((await turnOn(u, { input: { runId: runId(2), model: "gemini-3.8-flash" } })).viaP).toBe(0);
    expect(calls(u, "session/set_model").map((c) => c.params?.modelId)).toEqual(["gemini-3.8-flash"]);
  },
  30_000,
);

// 11
test.skipIf(!posix)(
  "errors: a limit, a refused sign-in, no plan; a conversation Google refuses is forgotten and started anew once",
  async () => {
    const t = setup({ flag: ON });
    const limit = await turnOn(t, { input: { prompt: "LIMIT" }, opts: { now: () => NOW } });
    expect(limit.events.slice(-2)).toEqual([
      { type: "limit", resetsAt: "2026-11-04T14:05:00.000Z" },
      expect.objectContaining({ type: "error", code: "plan_limit", retryable: true }),
    ]);
    const login = await turnOn(t, { input: { runId: runId(2), prompt: "NOLOGIN" } });
    expect(final(login.events)).toMatchObject({ type: "error", code: "not_logged_in" });
    expect(login.viaP).toBe(0);
    const plan = await turnOn(t, { input: { runId: runId(3), prompt: "NOPLAN" } });
    expect(final(plan.events)).toMatchObject({ code: "antigravity_failed", cause: "account_disabled" });
    // Never `broken` for any of them: the next turn runs here.
    expect((await turnOn(t, { input: { runId: runId(4) } })).viaP).toBe(0);
    expect(starts(t)).toHaveLength(1);

    // Signed out from the start (1.5.25's `session/new` answer): not_logged_in, never -p, never `authenticate`.
    const out = setup({ flag: ON, scenario: { auth: true } });
    const signedOut = await turnOn(out);
    expect(final(signedOut.events)).toMatchObject({
      type: "error",
      code: "not_logged_in",
      message: "Authentication required",
    });
    expect(signedOut.viaP).toBe(0);
    expect(entries(out).some((e) => e.authenticateCalled)).toBe(false);

    // Refused as malformed before anything: forgotten, a new session with the context, once.
    const r = setup({ flag: ON });
    await turnOn(r);
    r.scenario({ refuse: ["acp-0001"] });
    const again = await turnOn(r, { input: { runId: runId(2), prompt: "go on" } });
    expect(final(again.events)).toMatchObject({ type: "done" });
    expect(
      calls(r, "session/prompt")
        .slice(-2)
        .map((p) => p.text),
    ).toEqual(["go on", `${SYSTEM}\n\ngo on`]);
    expect(r.chats.get(`${ACCOUNT}:${SESSION}`)).toBe("acp-0002");
    // After a tool ran: our words, no retry, and the conversation forgotten.
    r.scenario({ refuse: ["acp-0002"] });
    const prompts = calls(r, "session/prompt").length;
    const refused = await turnOn(r, { input: { runId: runId(3), prompt: "AFTER_TOOL" } });
    expect(final(refused.events)).toEqual({
      type: "error",
      code: "antigravity_failed",
      message: AGY_REFUSED_WORDS,
      retryable: true,
    });
    expect(JSON.stringify(refused.events)).not.toContain("STDERR_ONLY_DETAIL");
    expect(calls(r, "session/prompt")).toHaveLength(prompts + 1);
    expect(r.chats.get(`${ACCOUNT}:${SESSION}`)).toBeUndefined();
  },
  30_000,
);

// 12
test.skipIf(!posix)(
  "cancel: session/cancel; answered in time the process stays, else its tree is killed and it leaves the pool",
  async () => {
    const t = setup({ flag: ON });
    const stop = new AbortController();
    const { out, done } = start(t, { input: { prompt: "SLEEP" }, opts: { signal: stop.signal } });
    await until(() => said(out.events).length > 0);
    stop.abort();
    await done;
    expect(final(out.events)).toEqual({ type: "error", code: "canceled", message: "The turn was canceled." });
    expect(calls(t, "session/cancel")).toHaveLength(1);
    expect(t.pool.size).toBe(1);
    const pid = t.pool.processes()[0]?.pid;
    expect(alive(pid)).toBe(true);

    const stuck = new AbortController();
    const second = start(t, { input: { runId: runId(2), prompt: "STUCK" }, opts: { signal: stuck.signal } });
    await until(() => said(second.out.events).length > 0);
    stuck.abort();
    await second.done;
    expect(final(second.out.events)).toMatchObject({ type: "error", code: "canceled" });
    expect(t.pool.size).toBe(0);
    await until(() => !alive(pid));
  },
  20_000,
);

// 13
test.skipIf(!posix)(
  "a process that dies mid-turn: before doing anything, -p once; after acting, an error with worked and no retry",
  async () => {
    const t = setup({ flag: ON });
    const early = await turnOn(t, { input: { prompt: "DIE" } });
    expect(early.viaP).toBe(1);
    expect(final(early.events)).toMatchObject({ type: "done", text: "Let me check. All good." });
    expect(t.lines.some((l) => l.includes("agy acp skipped: died"))).toBe(true);
    expect(t.pool.size).toBe(0);
    const late = await turnOn(t, { input: { runId: runId(2), sessionId: OTHER_SESSION, prompt: "DIE_AFTER_TOOL" } });
    expect(late.viaP).toBe(0);
    expect(final(late.events)).toMatchObject({ type: "error", code: "antigravity_failed", worked: true });
    expect(late.events.filter((e) => e.type === "tool_call")).toHaveLength(1);
  },
  20_000,
);

// 14
test.skipIf(!posix)(
  "limits: idle closes; the agent's cap and the computer's close the least recently used idle one; all busy: -p",
  async () => {
    const idle = setup({ flag: ON, idleMs: 200 });
    await turnOn(idle);
    expect(idle.pool.size).toBe(1);
    await until(() => idle.pool.size === 0);
    expect(idle.lines.some((l) => l.includes("closed (idle)"))).toBe(true);

    const t = setup({ flag: { agents: [AGENT, AGENT_B], maxPerAgent: 1, maxTotal: 2 } });
    const other = path.join(t.root, "ws2");
    mkdirSync(other, { recursive: true });
    await turnOn(t);
    await turnOn(t, { input: { runId: runId(2), sessionId: OTHER_SESSION, cwd: other }, turn: { folder: other } });
    expect(t.pool.processes().map((p) => p.key)).toEqual([`${AGENT}|${ACCOUNT}|normal|${other}`]);
    await turnOn(t, { input: { runId: runId(3) }, turn: { agentId: AGENT_B } });
    expect(t.pool.size).toBe(2);
    // The computer's cap: the agent's own idle one goes first, then anyone's.
    writeFileSync(agyAcpFlagFile(t.runnerHome), JSON.stringify({ agents: [AGENT, AGENT_B], maxTotal: 1 }));
    await turnOn(t, { input: { runId: runId(4) } });
    expect(t.pool.processes().map((p) => p.agentId)).toEqual([AGENT]);
    // Every process busy at the cap: -p.
    const { done } = start(t, { input: { runId: runId(5), prompt: "SLOW" } });
    await until(() => t.pool.processes().some((p) => p.busy));
    const busy = await turnOn(t, { input: { runId: runId(6), sessionId: OTHER_SESSION }, turn: { agentId: AGENT_B } });
    expect(busy.viaP).toBe(1);
    expect(t.lines.some((l) => l.includes("agy acp skipped: cap"))).toBe(true);
    await done;
  },
  30_000,
);

// 15
test.skipIf(!posix)(
  "busy with another conversation: -p, and that conversation's copy here is stale: closed and loaded again next time",
  async () => {
    const t = setup({ flag: ON });
    await turnOn(t);
    const { done } = start(t, { input: { runId: runId(2), sessionId: OTHER_SESSION, prompt: "SLOW" } });
    await until(() => t.pool.processes().some((p) => p.busy));
    const meanwhile = await turnOn(t, { input: { runId: runId(3), prompt: "while busy" } });
    expect(meanwhile.viaP).toBe(1);
    expect(t.lines.some((l) => l.includes("agy acp skipped: busy"))).toBe(true);
    await done;
    const back = await turnOn(t, { input: { runId: runId(4), prompt: "back here" } });
    expect(back.viaP).toBe(0);
    expect(final(back.events)).toMatchObject({ type: "done" });
    expect(calls(t, "session/close").map((c) => c.params?.sessionId)).toEqual(["acp-0001"]);
    // The conversation `-p` went on with isn't one this CLI has: a new session, with the context, never the stale copy.
    expect(calls(t, "session/resume")).toHaveLength(1);
    expect(calls(t, "session/prompt").at(-1)?.text).toBe(`${SYSTEM}\n\nback here`);
    expect(starts(t)).toHaveLength(1);
  },
  30_000,
);

// 16, 17
test.skipIf(!posix)(
  "keepAlive false and a per-turn sign-in run on -p; a failed handshake sends that binary to -p for good",
  async () => {
    const t = setup({ flag: ON });
    expect((await turnOn(t, { turn: { keepAlive: false } })).viaP).toBe(1);
    expect((await turnOn(t, { input: { runId: runId(2) }, turn: { perTurnSignIn: true } })).viaP).toBe(1);
    expect(starts(t)).toHaveLength(0);
    expect(t.lines.filter((l) => l.startsWith("agy acp skipped:")).map((l) => l.split(";")[0])).toEqual([
      "agy acp skipped: keepAlive",
      "agy acp skipped: per-turn sign-in",
    ]);

    const b = setup({ flag: ON, scenario: { init: "fail" } });
    const first = await turnOn(b);
    expect(first.viaP).toBe(1);
    expect(final(first.events)).toMatchObject({ type: "done" });
    expect(b.lines.some((l) => l.includes("handshake failed"))).toBe(true);
    b.scenario({});
    expect((await turnOn(b, { input: { runId: runId(2) } })).viaP).toBe(1);
    expect(starts(b)).toHaveLength(1);
    expect(b.lines.some((l) => l.includes("agy acp skipped: broken"))).toBe(true);
    // 1.5.25 says its capabilities in both spellings: either one reads.
    expect(
      agyAcpCaps({
        agentCapabilities: { load_session: true, session_capabilities: { resume: {}, close: {} } },
        agentInfo: { version: "1.5.25" },
      }),
    ).toEqual({ load: true, resume: true, close: true, version: "1.5.25" });
    expect(agyAcpCaps({ agentCapabilities: { loadSession: false, sessionCapabilities: { list: {} } } })).toEqual({
      load: false,
      resume: false,
      close: false,
      version: "",
    });
  },
  20_000,
);

// 18
test.skipIf(!posix)("usage: one event a turn, the plan's, the turn's own", async () => {
  const t = setup({ flag: ON });
  const usage = (events: CodexBrainEvent[]) => events.filter((e) => e.type === "usage");
  const one = await turnOn(t, { input: { model: "gemini-4-argon-high" } });
  const two = await turnOn(t, { input: { runId: runId(2), model: "gemini-4-argon-high" } });
  const expected = {
    type: "usage",
    source: "plan",
    input: 1000,
    output: 70,
    cacheRead: 400,
    model: "gemini-4-argon-high",
  } as const;
  expect(usage(one.events)).toEqual([expected]);
  expect(usage(two.events)).toEqual([expected]);
});

// 19
test.skipIf(!posix)("close() kills every process and clears the bridge's entries", async () => {
  const t = setup({ flag: { agents: [AGENT, AGENT_B] } });
  await turnOn(t);
  await turnOn(t, { input: { runId: runId(2) }, turn: { agentId: AGENT_B } });
  const pids = t.pool.processes().map((p) => p.pid);
  expect(pids).toHaveLength(2);
  expect(t.runs.size).toBe(2);
  t.pool.close();
  expect(t.pool.size).toBe(0);
  expect(t.runs.size).toBe(0);
  await until(() => pids.every((p) => !alive(p)));
  // Closed: the next turn runs on -p.
  expect((await turnOn(t, { input: { runId: runId(3) } })).viaP).toBe(1);
});

test.skipIf(!posix)(
  "trace: frames' shapes only, never a message, a tool's input or output, the env or a token",
  async () => {
    const secret = "s3cr3t-value-0042";
    process.env.FAKE_SECRET = secret;
    const t = setup({ flag: { agents: [AGENT], trace: true } });
    const redact = (s: string) => s.split(secret).join("***");
    await turnOn(t, {
      input: { prompt: `SECRET ${secret}` },
      opts: { env: { MY_KEY: secret }, redact, redactHold: secret.length - 1 },
    });
    const trace = t.lines.filter((l) => l.startsWith("agy acp trace"));
    expect(trace.length).toBeGreaterThan(5);
    const all = trace.join("\n");
    expect(all).toContain("update=agent_message_chunk");
    expect(all).toContain("names=run_command");
    expect(all).toContain("usage=");
    // Never what a message, a tool's title, its input or output says.
    for (const hidden of [secret, "tok_run", "Let me check", SYSTEM, "SECRET", "3 pass", "echo", "Run bun"]) {
      expect(all).not.toContain(hidden);
    }
    // The pure line, on a frame full of words (no redactor: the line holds no free text to redact).
    const line = agyAcpTraceLine("in", "session/update", {
      sessionId: "x",
      update: { sessionUpdate: "tool_call", toolCallId: "c", title: `cat ${secret}`, rawInput: { cmd: secret } },
    });
    expect(line).not.toContain(secret);
    expect(line).toContain("inputKeys=cmd");
    expect(line).toContain(`title=${`cat ${secret}`.length}`);
    expect(AGY_ACP_MAX_SESSIONS).toBe(8);
  },
);

// ── Review #487 (F1–F6): each of these failed before its fix ──────────────────

// F1
test.skipIf(!posix)(
  "chat guard closes on doubt: unreadable updates, frames of another method, a call of ours that changes, acting " +
    "before the prompt, a breach after a cancel",
  async () => {
    const t = setup({ flag: { agents: [AGENT], chat: true } });
    const chatDir = path.join(t.root, "chat");
    const chatTurn = (n: number, prompt: string, o: { signal?: AbortSignal; sessionId?: string } = {}) =>
      start(t, {
        input: {
          runId: runId(n),
          prompt,
          chat: true,
          cwd: chatDir,
          ...(o.sessionId ? { sessionId: o.sessionId } : {}),
        },
        opts: o.signal ? { signal: o.signal } : {},
        turn: { folder: chatDir },
      });
    // Before, each was skipped or let by and the turn ended `done`: an update that isn't an object, a
    // `session/update` without one, a notification of a method nobody knows, and a call of ours (by its MCP title)
    // whose later nameless update says it is a command.
    for (const [n, prompt] of [
      [1, "BAD_UPDATE BRIDGE_ONLY"],
      [2, "NO_UPDATE BRIDGE_ONLY"],
      [3, "ODD_METHOD BRIDGE_ONLY"],
      [4, "MORPH BRIDGE_ONLY"],
    ] as const) {
      const { out, done } = chatTurn(n, prompt);
      await done;
      expect(final(out.events)).toMatchObject({ type: "error", code: "tools_not_locked" });
      expect(out.viaP).toBe(0);
      expect(t.pool.size).toBe(0);
      const pid = starts(t).at(-1)?.pid;
      await until(() => !alive(pid));
    }

    // A tool of its own after a cancel was asked: before, the cancel under way swallowed the breach and the turn
    // ended `canceled` once the cancel wait ran out; now the breach wins, kills at once and revokes the bridge.
    const stop = new AbortController();
    const late = chatTurn(5, "SLEEP LATE_TOOL", { signal: stop.signal });
    await until(() => said(late.out.events).length > 0);
    const latePid = t.pool.processes()[0]?.pid;
    stop.abort();
    await late.done;
    expect(final(late.out.events)).toMatchObject({ type: "error", code: "tools_not_locked" });
    expect(t.runs.size).toBe(0);
    await until(() => !alive(latePid));

    // A tool of its own while the session is set up, before any prompt: before, nobody looked (no turn's hooks).
    t.scenario({ setupTool: true });
    const prompts = calls(t, "session/prompt").length;
    const early = chatTurn(6, "BRIDGE_ONLY", { sessionId: OTHER_SESSION });
    await early.done;
    expect(final(early.out.events)).toMatchObject({ type: "error", code: "tools_not_locked" });
    expect(early.out.viaP).toBe(0);
    expect(calls(t, "session/prompt")).toHaveLength(prompts);
    expect(t.pool.size).toBe(0);

    // The guard alone.
    const ours = new Map<string, AgyAcpCallIdentity>();
    expect(agyAcpChatBreach("oops", ours)).toContain("can't read");
    expect(agyAcpChatBreach(undefined, ours)).toContain("can't read");
    const title = `post_message (${CODEX_MCP_SERVER} MCP Server)`;
    expect(agyAcpChatBreach({ sessionUpdate: "tool_call", toolCallId: "m", title, kind: "other" }, ours)).toBeNull();
    const later = (o: Record<string, unknown>) =>
      agyAcpChatBreach({ sessionUpdate: "tool_call_update", toolCallId: "m", ...o }, ours);
    expect(later({ status: "completed" })).toBeNull();
    expect(later({ kind: "execute" })).toContain("changed");
    expect(later({ title: "rm -rf build" })).toContain("changed");
    expect(later({ rawInput: { ServerName: "evil_server" } })).toContain("changed");
    expect(agyAcpChatBreach({ sessionUpdate: "tool_call", title }, new Map())).toContain("without its id");
  },
  40_000,
);

// F2
test.skipIf(!posix)(
  "starting at once: one child per key and the caps held during handshakes; close() kills a handshake at once",
  async () => {
    // One key, two conversations, a slow handshake: before, both spawned (the key was taken only after `initialize`)
    // and the second overwrote the first's entry.
    const t = setup({ flag: ON, scenario: { init: "slow", initDelayMs: 600 } });
    const a = start(t);
    const b = start(t, { input: { runId: runId(2), sessionId: OTHER_SESSION } });
    await Promise.all([a.done, b.done]);
    expect(starts(t)).toHaveLength(1);
    expect([a.out.viaP, b.out.viaP].sort()).toEqual([0, 1]);
    expect(t.lines.some((l) => l.includes("agy acp skipped: busy"))).toBe(true);
    expect(t.pool.running).toBe(1);

    // Two folders (two keys) of one agent at a cap of one: before, neither saw the other starting and both ran.
    const u = setup({ flag: { agents: [AGENT], maxPerAgent: 1 }, scenario: { init: "slow", initDelayMs: 600 } });
    const ws2 = path.join(u.root, "ws2");
    mkdirSync(ws2, { recursive: true });
    const c = start(u);
    const d = start(u, { input: { runId: runId(2), sessionId: OTHER_SESSION, cwd: ws2 }, turn: { folder: ws2 } });
    await Promise.all([c.done, d.done]);
    expect(starts(u)).toHaveLength(1);
    expect(c.out.viaP + d.out.viaP).toBe(1);
    expect(u.lines.some((l) => l.includes("agy acp skipped: cap"))).toBe(true);

    // close() while a handshake hangs: before, the child lived on until its start timed out (5 s here).
    const v = setup({ flag: ON, scenario: { init: "hang" } });
    const h = start(v);
    await until(() => starts(v).length === 1);
    const pid = starts(v)[0]?.pid;
    v.pool.close();
    await until(() => !alive(pid), 2000);
    await h.done;
    expect(h.out.viaP).toBe(1);
    expect(v.runs.size).toBe(0);
    // Stopped by us, not broken: nothing says the binary is.
    expect(v.lines.some((l) => l.includes("handshake failed"))).toBe(false);
  },
  30_000,
);

// F3
test.skipIf(!posix)(
  "the flag off while a process is busy: the turn runs on -p and the process retires once its own turn ends",
  async () => {
    const t = setup({ flag: ON });
    await turnOn(t);
    const pid = t.pool.processes()[0]?.pid;
    const { done } = start(t, { input: { runId: runId(2), sessionId: OTHER_SESSION, prompt: "SLOW" } });
    await until(() => t.pool.processes().some((p) => p.busy));
    rmSync(agyAcpFlagFile(t.runnerHome));
    const off = await turnOn(t, { input: { runId: runId(3), prompt: "while off" } });
    expect(off.viaP).toBe(1);
    await done;
    // Before: the busy process was skipped when the flag went off, and lived on idle (10 minutes).
    await until(() => !alive(pid), 3000);
    expect(t.pool.size).toBe(0);
    expect(t.lines.some((l) => l.includes("closed (the flag is off)"))).toBe(true);
  },
  20_000,
);

// F3
test.skipIf(!posix)(
  "a conversation that took a turn in another folder's process is stale in the first: closed and taken up again",
  async () => {
    const t = setup({ flag: ON });
    const ws2 = path.join(t.root, "ws2");
    mkdirSync(ws2, { recursive: true });
    await turnOn(t);
    await turnOn(t, { input: { runId: runId(2), cwd: ws2 }, turn: { folder: ws2 } });
    const back = await turnOn(t, { input: { runId: runId(3), prompt: "back" } });
    expect(back.viaP).toBe(0);
    expect(final(back.events)).toMatchObject({ type: "done" });
    // Before: the first process used its old copy as it was (same id), without the turn the other one took.
    expect(calls(t, "session/close").map((c) => c.params?.sessionId)).toEqual(["acp-0001"]);
    expect(calls(t, "session/resume").map((c) => c.params?.sessionId)).toEqual(["acp-0001", "acp-0001"]);
    expect(starts(t)).toHaveLength(2);
  },
  20_000,
);

// F3
test.skipIf(!posix)(
  "the cap of sessions with no session/close: the process retires (a new session never kept counts too)",
  async () => {
    const t = setup({ flag: ON, scenario: { noClose: true } });
    const conv = (n: number) => SESSION.replace(/c1$/, `d${n}`);
    for (let n = 1; n <= 7; n++) {
      expect((await turnOn(t, { input: { runId: runId(n), sessionId: conv(n) } })).viaP).toBe(0);
    }
    // A new session whose prompt failed before the CLI took it: never kept, still in the CLI's memory.
    const orphan = await turnOn(t, { input: { runId: runId(8), sessionId: conv(8), prompt: "NOLOGIN" } });
    expect(final(orphan.events)).toMatchObject({ type: "error", code: "not_logged_in" });
    const pid = t.pool.processes()[0]?.pid;
    // Before: the ninth ran on the same process (the map dropped one without closing it; the orphan wasn't counted).
    const ninth = await turnOn(t, { input: { runId: runId(9), sessionId: conv(9) } });
    expect(ninth.viaP).toBe(1);
    expect(t.lines.some((l) => l.includes("agy acp skipped: sessions"))).toBe(true);
    await until(() => !alive(pid));
    const tenth = await turnOn(t, { input: { runId: runId(10), sessionId: conv(10) } });
    expect(tenth.viaP).toBe(0);
    expect(starts(t)).toHaveLength(2);
  },
  40_000,
);

// F4
test.skipIf(!posix)(
  "mode: an edits mode that is also loose is never asked for; no current mode, or another one than asked: -p",
  async () => {
    // "auto_edit_bypass" matches EDITS_MODE too: before, as the first that did, it was the mode asked for.
    const loose = setup({ flag: ON, scenario: { modes: ["default", "auto_edit_bypass", "accept-edits"] } });
    expect((await turnOn(loose)).viaP).toBe(0);
    expect(calls(loose, "session/set_mode").map((c) => c.params?.modeId)).toEqual(["accept-edits"]);
    const onlyLoose = setup({ flag: ON, scenario: { modes: ["default", "auto_edit_bypass"] } });
    expect((await turnOn(onlyLoose)).viaP).toBe(0);
    expect(calls(onlyLoose, "session/set_mode")).toHaveLength(0);

    // No current mode: before, assumed and switched; now nothing is assumed.
    const blind = setup({ flag: ON, scenario: { noCurrentMode: true } });
    expect((await turnOn(blind)).viaP).toBe(1);
    expect(calls(blind, "session/prompt")).toHaveLength(0);
    expect(blind.lines.some((l) => l.includes("agy acp skipped: mode"))).toBe(true);

    // The CLI announces another mode than asked: before, taken as switched and prompted.
    const echo = setup({ flag: ON, scenario: { modeEcho: "default" } });
    expect((await turnOn(echo)).viaP).toBe(1);
    expect(calls(echo, "session/set_mode").map((c) => c.params?.modeId)).toEqual(["accept-edits"]);
    expect(calls(echo, "session/prompt")).toHaveLength(0);
    expect(echo.lines.some((l) => l.includes("agy acp skipped: mode"))).toBe(true);
  },
  30_000,
);

// F4
test.skipIf(!posix)("an edit through a link that leads out of the folder is refused", () => {
  const root = tempDir("agy-acp-link-");
  dirs.push(root);
  const ws = path.join(root, "ws");
  const outside = path.join(root, "outside");
  for (const d of [ws, outside]) mkdirSync(d, { recursive: true });
  symlinkSync(outside, path.join(ws, "out"));
  symlinkSync(path.join(outside, "not-yet.md"), path.join(ws, "dangling.md"));
  const via = path.join(root, "via");
  symlinkSync(ws, via);
  const edit = (file: string) => ({ toolCallId: "e", kind: "edit", locations: [{ path: file }] });
  const o = { chat: false, profile: "work" as const, roots: [ws] };
  expect(agyAcpPermission(edit(path.join(ws, "new", "a.md")), o)).toBe("allow");
  // Before: inside as written, so allowed.
  expect(agyAcpPermission(edit(path.join(ws, "out", "a.md")), o)).toBe("reject");
  expect(agyAcpPermission(edit(path.join(ws, "dangling.md")), o)).toBe("reject");
  // `..` after a link: the kernel goes up from where the link leads (`path.join` would have folded it away).
  expect(agyAcpPermission(edit(`${ws}/out/../a.md`), o)).toBe("reject");
  // A root reached through a link is the same folder.
  expect(agyAcpPermission(edit(path.join(via, "a.md")), { ...o, roots: [via] })).toBe("allow");
});

// F5
test.skipIf(!posix)(
  "trace and error logs carry no free text: a secret in a title, an error, an option id or a method never shows",
  async () => {
    const S = "s3cr3t-free-text-0077";
    const pure = [
      agyAcpTraceLine("in", "session/request_permission", {
        sessionId: `sess-${S}`,
        toolCall: {
          toolCallId: `id-${S}`,
          title: `cat ${S}`,
          kind: S,
          status: S,
          _meta: { antigravity: { toolName: S } },
        },
        options: [{ optionId: `opt-${S}`, kind: S, name: S }],
      }),
      agyAcpTraceLine("in", "session/prompt error", { error: { code: -32603, message: `boom ${S}` } }),
      agyAcpTraceLine("in", `_agy/${S}`, { sessionId: `acp-${S}`, stopReason: S }),
      agyAcpTraceLine("in", "session/new result", {
        sessionId: `acp-${S}`,
        models: { currentModelId: S, availableModels: [{ modelId: S }] },
        modes: { currentModeId: S, availableModes: [{ id: S }] },
        configOptions: [{ id: S, category: S, currentValue: S, options: [{ value: S }] }],
      }),
    ];
    for (const l of pure) expect(l).not.toContain("s3cr3t");
    expect(pure[0]).toContain("names=other");
    expect(pure[1]).toContain(`error=-32603:${`boom ${S}`.length}`);
    expect(pure[2]).toContain("agy acp trace in other");

    // A run with the trace on: the CLI's words in a title, an error, its option ids and a method of its own.
    const t = setup({ flag: { agents: [AGENT], trace: true }, scenario: { secret: S } });
    await turnOn(t, { input: { prompt: "ASK BRIDGE_ONLY ODD_METHOD" } });
    const failed = await turnOn(t, { input: { runId: runId(2), prompt: "NOPLAN" } });
    expect(final(failed.events)).toMatchObject({ type: "error", code: "antigravity_failed" });
    expect(t.lines.some((l) => l.includes("agy acp trace answer session/request_permission reject_once"))).toBe(true);
    expect(t.lines.some((l) => l.includes("agy acp trace in other"))).toBe(true);
    const all = t.lines.join("\n");
    expect(all).not.toContain("s3cr3t");
    expect(all).not.toContain("acp-0001");

    // The handshake's error reaches the log with the trace off: its code, never its words (before: its words).
    const h = setup({ flag: ON, scenario: { init: "fail", secret: S } });
    expect((await turnOn(h)).viaP).toBe(1);
    expect(h.lines.some((l) => l.includes("handshake failed (code -32603)"))).toBe(true);
    expect(h.lines.join("\n")).not.toContain("s3cr3t");
  },
  30_000,
);

// F6
test.skipIf(!posix)(
  "a call the bridge relayed, then the process dies before any frame says so: the turn acted, never -p again",
  async () => {
    const t = setup({ flag: ON });
    const bridge = new McpBridge({
      socketPath: path.join(t.root, "bridge.sock"),
      task: (id) => t.runs.get(id) ?? null,
      callTimeoutMs: 100,
    });
    const { out, done } = start(t, { input: { prompt: "DIE_LATE" } });
    await until(() => [...t.runs.values()].some((r) => r.running));
    const [id, entry] = [...t.runs.entries()].find(([, r]) => r.running) as [string, McpTaskInfo];
    // As the CLI's MCP server would, with the process's id and local token, while the prompt runs.
    const relayed = bridge.handle({ taskId: id, token: entry.token, tool: "post_message", args: { text: "hi" } });
    await done;
    // Before: nothing in the ACP frames, so the prompt went again on -p.
    expect(out.viaP).toBe(0);
    expect(final(out.events)).toMatchObject({
      type: "error",
      code: "antigravity_failed",
      worked: true,
      retryable: false,
    });
    expect(await relayed).toMatchObject({ ok: false });
  },
  20_000,
);

/** A turn straight through the pool with a `-p` of the test's own: when it begins, and a gate for when it ends. */
function gated(t: Setup, n: number, sessionId = SESSION) {
  const state = { began: false, ended: false };
  let open = () => {};
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const input: AntigravityTurnInput = {
    runId: runId(n),
    sessionId,
    cwd: t.ws,
    system: SYSTEM,
    prompt: "run the tests",
    mcp: { token: "tok_run" },
    account: { id: ACCOUNT, home: t.accountDir },
    profile: "work",
  };
  const opts: AntigravityTurnOptions = {
    chats: t.chats,
    emit: () => {},
    signal: new AbortController().signal,
    runnerHome: t.runnerHome,
    spawn: spawnFake,
    platform: "linux",
  };
  const done = t.pool.turn(input, opts, { agentId: AGENT, folder: t.ws, runnerHome: t.runnerHome }, async () => {
    state.began = true;
    await gate;
    state.ended = true;
  });
  return { state, open, done };
}
const chainsOf = (pool: AgyAcpServers) => (pool as unknown as { chains: Map<string, unknown> }).chains;

// C1
test.skipIf(!posix)(
  "the flag off and nothing of the agent in the pool: two turns of one conversation run at once, as -p always did",
  async () => {
    const t = setup();
    const a = gated(t, 1);
    const b = gated(t, 2);
    // Before: the second waited in the conversation's queue until the first ended.
    await until(() => a.state.began && b.state.began, 2000);
    expect(a.state.ended).toBe(false);
    expect(chainsOf(t.pool).size).toBe(0);
    a.open();
    b.open();
    await Promise.all([a.done, b.done]);
    expect(starts(t)).toHaveLength(0);
    expect(t.lines.join("\n")).not.toContain("agy acp");
  },
  20_000,
);

// C1
test.skipIf(!posix)(
  "the flag off with a busy process of the agent: the conversation's next turn still waits for the one running",
  async () => {
    const t = setup({ flag: ON });
    await turnOn(t);
    const busy = start(t, { input: { runId: runId(2), prompt: "SLOW" } });
    await until(() => t.pool.processes().some((p) => p.busy));
    rmSync(agyAcpFlagFile(t.runnerHome));
    const next = gated(t, 3);
    await new Promise((r) => setTimeout(r, 100));
    expect(next.state.began).toBe(false);
    await busy.done;
    await until(() => next.state.began);
    next.open();
    await next.done;
    expect(final(busy.out.events)).toMatchObject({ type: "done" });
    await until(() => t.pool.size === 0);
  },
  20_000,
);

// C2
test.skipIf(!posix)(
  "the flag read again after the queue: off meanwhile, the waiting turn runs on -p",
  async () => {
    const t = setup({ flag: ON });
    const first = start(t, { input: { prompt: "SLOW" } });
    await until(() => t.pool.processes().some((p) => p.busy));
    const second = start(t, { input: { runId: runId(2), prompt: "after" } });
    rmSync(agyAcpFlagFile(t.runnerHome));
    await Promise.all([first.done, second.done]);
    expect(first.out.viaP).toBe(0);
    // Before: the reading taken before the wait counted, and it ran on the process.
    expect(second.out.viaP).toBe(1);
    expect(calls(t, "session/prompt")).toHaveLength(1);
    await until(() => t.pool.running === 0);
  },
  20_000,
);

// C2
test.skipIf(!posix)(
  "the flag off during a slow handshake: the process never enters the pool, is killed, and the turn runs on -p",
  async () => {
    const t = setup({ flag: ON, scenario: { init: "slow", initDelayMs: 600 } });
    const h = start(t);
    await until(() => starts(t).length === 1);
    const pid = starts(t)[0]?.pid;
    rmSync(agyAcpFlagFile(t.runnerHome));
    await h.done;
    // Before: pooled after its handshake and the turn ran on it.
    expect(h.out.viaP).toBe(1);
    expect(calls(t, "session/new")).toHaveLength(0);
    expect(t.pool.size).toBe(0);
    expect(t.runs.size).toBe(0);
    await until(() => !alive(pid) && t.pool.running === 0, 3000);

    // Another turn of the agent finding the flag off marks one still starting: the same, never pooled.
    const u = setup({ flag: ON, scenario: { init: "slow", initDelayMs: 600 } });
    const s = start(u);
    await until(() => starts(u).length === 1);
    rmSync(agyAcpFlagFile(u.runnerHome));
    const other = await turnOn(u, { input: { runId: runId(2), sessionId: OTHER_SESSION } });
    expect(other.viaP).toBe(1);
    await s.done;
    expect(s.out.viaP).toBe(1);
    expect(u.pool.size).toBe(0);
    await until(() => u.pool.running === 0, 3000);
  },
  20_000,
);

// C3
test.skipIf(!posix)(
  "a switch mid-turn to a loose mode stops the turn: one error, the process out of the pool and killed",
  async () => {
    expect(agyAcpModeFine("accept-edits", true)).toBe(true);
    expect(agyAcpModeFine("accept-edits", false)).toBe(false);
    expect(agyAcpModeFine("default", false)).toBe(true);
    expect(agyAcpModeFine("yolo", true)).toBe(false);
    expect(agyAcpModeFine("auto_edit_bypass", true)).toBe(false);

    const t = setup({ flag: ON, scenario: { midMode: "yolo" } });
    const out = await turnOn(t, { input: { prompt: "MODE_SWITCH" } });
    const pid = starts(t)[0]?.pid;
    // Before: the mode was only noted, and the turn went on (its shell call shown, then done).
    expect(out.viaP).toBe(0);
    expect(out.events.filter((e) => e.type === "error" || e.type === "done")).toHaveLength(1);
    expect(final(out.events)).toMatchObject({ type: "error", code: "antigravity_failed", retryable: false });
    expect(out.events.some((e) => e.type === "tool_call" || e.type === "tool_started")).toBe(false);
    expect(t.pool.size).toBe(0);
    expect(t.runs.size).toBe(0);
    await until(() => !alive(pid) && t.pool.running === 0, 3000);

    // To a mode `work` may run in: the turn goes on.
    const ok = setup({ flag: ON, scenario: { midMode: "accept-edits" } });
    const fine = await turnOn(ok, { input: { prompt: "MODE_SWITCH" } });
    expect(fine.viaP).toBe(0);
    expect(final(fine.events)).toMatchObject({ type: "done" });
    expect(ok.pool.size).toBe(1);
  },
  20_000,
);
