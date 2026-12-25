import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AcpPool } from "../../runner/acp-pool";
import { AGY_SIGN_IN_FILE } from "../../runner/agy-home";
import { type AntigravityTurnOptions, runAntigravityTurn } from "../../runner/brain-antigravity";
import { type CodexBrainEvent, CodexThreads } from "../../runner/brain-codex";
import { runGrokTurn } from "../../runner/brain-grok";
import { CliCopies } from "../../runner/cli-copies";
import { pickedCli, setCliPick } from "../../runner/executors";
import { removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const pools: AcpPool[] = [];
afterEach(() => {
  for (const pool of pools.splice(0)) pool.close();
  removeDirs(dirs);
});
const drivers = { grok: runGrokTurn, antigravity: runAntigravityTurn };
function setup(kind: keyof typeof drivers, idleMs?: number, max?: number, now?: () => number) {
  const root = tempDir("acp-");
  dirs.push(root);
  const home = path.join(root, "account");
  mkdirSync(home);
  const log = path.join(root, "events");
  const runs = new Map();
  const pool = new AcpPool(runs, idleMs, max, now);
  pools.push(pool);
  const chats = new CodexThreads(path.join(root, "chats.json"));
  const events: CodexBrainEvent[] = [];
  const turn = (
    prompt: string,
    controller = new AbortController(),
    extra: Partial<Parameters<typeof runAntigravityTurn>[0]> = {},
    env: NodeJS.ProcessEnv = {},
    output: CodexBrainEvent[] = events,
  ) => {
    output.length = 0;
    const options: AntigravityTurnOptions = {
      chats,
      acp: { pool, agentId: "agent", borrowed: false },
      emit: (e) => output.push(e),
      signal: controller.signal,
      env: { FAKE_ACP_LOG: log, ...env },
      spawn: (_, args, opts) =>
        spawn(
          process.execPath,
          [path.join(import.meta.dir, kind === "grok" ? "fake-grok.mjs" : "fake-agy.mjs"), ...args],
          opts,
        ),
    };
    return drivers[kind](
      {
        cwd: root,
        runId: "run",
        sessionId: "session",
        system: "context",
        account: { home, id: "account" },
        prompt,
        mcp: { token: "test" },
        ...extra,
      },
      options,
    );
  };
  const frames = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map(
        (s) =>
          JSON.parse(s) as {
            pid: number;
            method: string;
            bytes: number;
            context: boolean;
            value?: string;
            sessionId?: string;
            folder: string;
          },
      );
  const steer = (uuid: string) =>
    pool.steer("agent", { runId: "run", session: "session", messages: [{ uuid, text: uuid }] });
  return { events, turn, frames, steer, runs, pool, home, chats, log };
}
test("Antigravity: a question can finish during a long task while the task's own follow-up stays queued", async () => {
  const { turn, frames, pool, chats, runs } = setup("antigravity");
  const task: CodexBrainEvent[] = [];
  const question: CodexBrainEvent[] = [];
  const follow: CodexBrainEvent[] = [];
  const running = turn(
    "WAIT",
    undefined,
    { runId: "large", sessionId: "task", mcp: { token: "task-token" } },
    {},
    task,
  );
  await waitFor(() => task.some((e) => e.type === "text_delta"));
  const next = turn("Later", undefined, { runId: "later", sessionId: "task" }, {}, follow);
  const short = turn(
    "How far?",
    undefined,
    { runId: "quick", sessionId: "main", mcp: { token: "main-token" } },
    {},
    question,
  );
  await waitFor(() => question.at(-1)?.type === "done", 2500);
  await short;
  expect(question.at(-1)).toMatchObject({ type: "done", text: "ok" });
  expect(follow).toEqual([]);
  expect([...runs.values()].map((r) => [r.runId, r.serverToken])).toEqual([["large", "task-token"]]);
  expect(
    pool.steer("agent", { runId: "large", session: "main", messages: [{ uuid: "bad", text: "other" }] })?.status,
  ).not.toBe("accepted");
  for (const uuid of ["one", "two"]) {
    expect(pool.steer("agent", { runId: "large", session: "task", messages: [{ uuid, text: uuid }] })?.status).toBe(
      "accepted",
    );
  }
  await Promise.all([running, next]);
  expect(task.at(-1)).toMatchObject({ type: "done", text: "waitingsteeredsteereddone" });
  expect(follow.at(-1)).toMatchObject({ type: "done", text: "ok" });
  const prompts = frames().filter((f) => f.method === "session/prompt");
  expect(new Set(prompts.map((f) => f.pid)).size).toBe(2);
  expect(chats.get("account:task")).not.toBe(chats.get("account:main"));
  expect(prompts.map((f) => f.sessionId)).toEqual(
    ["task", "main", "task", "task", "task"].map((room) => chats.get(`account:${room}`)),
  );
  expect(runs.size).toBe(0);
});

test("Antigravity: a stale duplicate mapping and a crash do not touch the ongoing conversation", async () => {
  const { turn, frames, chats, runs, events } = setup("antigravity");
  const job: CodexBrainEvent[] = [];
  const stop = new AbortController();
  const task = turn("WAIT", stop, { runId: "job", sessionId: "job" }, {}, job);
  await waitFor(() => job.some((e) => e.type === "text_delta"), 2500);
  const active = chats.get("account:job");
  if (!active) throw new Error("missing test session");
  chats.set("account:session", active);
  await turn("CRASH", undefined, { promptFresh: "CRASH on a fresh session" });
  expect(events.at(-1)).toMatchObject({ type: "error", retryable: false });
  expect(events.some((e) => e.type === "session_fresh")).toBe(true);
  expect(frames().filter((f) => f.method === "session/resume")).toHaveLength(0);
  expect(chats.get("account:session")).not.toBe(active);
  await turn("again");
  expect(events.at(-1)).toMatchObject({ type: "done" });
  expect([...runs.values()].map((r) => r.runId)).toEqual(["job"]);
  expect(frames().filter((f) => f.method === "session/prompt" && f.sessionId === active)).toHaveLength(1);
  expect(chats.get("account:job")).toBe(active);
  stop.abort();
  await task;
  expect(runs.size).toBe(0);
});

test("Antigravity: capacity includes reservations before spawn, aborts release one waiter and Stop stays local", async () => {
  const { turn, frames, pool, runs, chats } = setup("antigravity");
  const begin = (id: string, prompt: string) => {
    const output: CodexBrainEvent[] = [];
    const stop = new AbortController();
    const done = turn(prompt, stop, { runId: id, sessionId: id, mcp: { token: id } }, {}, output);
    return { output, stop, done };
  };
  const a = begin("one", "WAIT"),
    b = begin("two", "WAIT"),
    c = begin("three", "never"),
    d = begin("four", "now");
  await waitFor(() => [a, b].every((r) => r.output.some((e) => e.type === "text_delta")), 2500);
  expect(runs.size).toBe(2);
  expect(c.output).toEqual([]);
  expect(d.output).toEqual([]);
  c.stop.abort();
  await c.done;
  expect(c.output).toEqual([expect.objectContaining({ type: "error", code: "canceled" })]);
  expect(chats.get("account:three")).toBeUndefined();
  a.stop.abort();
  await Promise.all([a.done, d.done]);
  expect(a.output.at(-1)).toMatchObject({ type: "error", code: "canceled" });
  expect(d.output.at(-1)).toMatchObject({ type: "done", text: "ok" });
  expect([...runs.values()].map((r) => r.serverToken)).toEqual(["two"]);
  expect(b.output.some((e) => e.type === "error")).toBe(false);
  pool.close();
  await b.done;
  expect(b.output.at(-1)).toMatchObject({ type: "error", code: "canceled" });
  expect(frames().filter((f) => f.method === "session/prompt")).toHaveLength(3);
  expect(runs.size).toBe(0);
});

for (const kind of Object.keys(drivers) as (keyof typeof drivers)[]) {
  test(`${kind} preserves active and recent processes under pressure and resumes after a long idle`, async () => {
    let now = 10;
    const { pool, turn, frames, events, steer } = setup(kind, undefined, undefined, () => now);
    await turn("one");
    now += 299_999;
    expect(await pool.reclaimIdle()).toBe(false);
    await turn("two");
    now += 1;
    expect(pool.idleCandidate()).toBeNull();
    now += 300_000;
    expect(pool.idleCandidate("agent:other")).toBeNull();
    expect(await pool.reclaimIdle("agent:session")).toBe(false);
    expect(pool.idleCandidate("other:session")).toEqual({ acp: true, spare: false, since: 300_009 });
    const running = turn("WAIT");
    expect(await pool.reclaimIdle()).toBe(false);
    await waitFor(() => events.some((e) => e.type === "text_delta"));
    now += 600_000;
    expect(await pool.reclaimIdle()).toBe(false);
    expect(steer("one")?.status).toBe("accepted");
    expect(steer("two")?.status).toBe("accepted");
    await running;
    expect(new Set(frames().map((f) => f.pid)).size).toBe(1);
    expect(await pool.reclaimIdle()).toBe(false);
    now += 300_000;
    expect(await pool.reclaimIdle()).toBe(true);
    expect(await pool.reclaimIdle()).toBe(false);
    const count = frames().length;
    await turn("after pressure");
    expect(events.at(-1)).toMatchObject({ type: "done", text: "ok" });
    expect(events.some((e) => e.type === "session_fresh")).toBe(false);
    expect(new Set(frames().map((f) => f.pid)).size).toBe(2);
    expect(
      frames()
        .slice(count)
        .filter((f) => f.method === (kind === "grok" ? "session/load" : "session/resume")),
    ).toHaveLength(1);
  });

  test(`${kind} refuses native permissions, reports the failed tool and keeps the next turn usable`, async () => {
    const { turn, events, frames, runs } = setup(kind);
    await turn("DENIED_NATIVE");
    expect(events.filter((e) => e.type === "tool_call")).toMatchObject([
      { name: kind === "antigravity" ? "run_command" : "run_terminal_command", executed: { isError: true } },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done", text: "" });
    expect(runs.size).toBe(0);
    await turn("Give the verified result");
    expect(events.at(-1)).toMatchObject({ type: "done", text: "ok" });
    expect(frames().filter((f) => f.method === "session/prompt")).toHaveLength(2);
  });

  test(`${kind} ACP keeps the process, sends the entire UTF-8 prompt and handles overlapping steers`, async () => {
    const { turn, events, frames, steer, runs } = setup(kind);
    const text = "日本語".repeat(30000);
    await turn(text);
    expect(events.at(-1)).toMatchObject({ type: "done", text: "ok" });
    expect(frames().find((f) => f.method === "session/prompt")?.bytes).toBeGreaterThan(Buffer.byteLength(text));
    expect(runs.size).toBe(0);
    const task = turn("WAIT");
    await waitFor(() => events.some((e) => e.type === "text_delta"));
    expect(steer("one")?.status).toBe("accepted");
    expect(steer("two")?.status).toBe("accepted");
    await task;
    expect(events.filter((e) => e.type === "steer_read")).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: "done", text: "waitingsteeredsteereddone" });
    expect(new Set(frames().map((f) => f.pid)).size).toBe(1);
    expect(frames().filter((f) => f.method === "authenticate")).toHaveLength(kind === "grok" ? 1 : 0);
    expect(runs.size).toBe(0);
  });
  test(`${kind} gives only a new ACP session the full conversation on resume`, async () => {
    const { turn, events, frames } = setup(kind);
    const extra = { promptFresh: "previous message ".repeat(100) };
    await turn("first", undefined, extra);
    expect(events.filter((e) => e.type === "session_fresh")).toHaveLength(1);
    await turn("next", undefined, extra);
    expect(events.some((e) => e.type === "session_fresh")).toBe(false);
    const prompts = frames().filter((f) => f.method === "session/prompt");
    expect(prompts[0]?.bytes).toBeGreaterThan(1500);
    expect(prompts[1]?.bytes).toBeLessThan(100);
  });
  test(`${kind} canceling a queued chat returns immediately while the active chat and next session stay intact`, async () => {
    const { turn, frames, pool, home, chats, runs } = setup(kind, undefined, 1);
    const folder = (name: string) => path.join(path.dirname(home), name);
    for (const room of ["paper", "photo", "clip"]) mkdirSync(folder(room));
    const one: CodexBrainEvent[] = [],
      two: CodexBrainEvent[] = [],
      three: CodexBrainEvent[] = [];
    const submit = (room: string, prompt: string, out: CodexBrainEvent[], stop?: AbortController) =>
      turn(prompt, stop, { cwd: folder(room), runId: room, sessionId: room }, {}, out);
    const steer = (runId: string, session: string, uuid: string) =>
      pool.steer("agent", { runId, session, messages: [{ uuid, text: uuid }] })?.status;
    const first = submit("paper", "WAIT", one);
    await waitFor(() => one.some((e) => e.type === "text_delta"));
    const controller = new AbortController();
    const second = submit("photo", "Cancel me", two, controller);
    const third = submit("clip", "Next job", three);
    expect(steer("paper", "photo", "wrong")).not.toBe("accepted");
    expect(steer("photo", "photo", "too-early")).not.toBe("accepted");
    controller.abort();
    await waitFor(() => two.length > 0, 800);
    await second;
    expect(two).toEqual([expect.objectContaining({ type: "error", code: "canceled" })]);
    expect(chats.get("account:photo")).toBeUndefined();
    expect(three).toEqual([]);
    expect(runs.size).toBe(1);
    expect(steer("paper", "paper", "first")).toBe("accepted");
    expect(steer("paper", "paper", "second")).toBe("accepted");
    await Promise.all([first, third]);
    expect(one.at(-1)).toMatchObject({ type: "done", text: "waitingsteeredsteereddone" });
    expect(three.at(-1)).toMatchObject({ type: "done", text: "ok" });
    const saved = chats.get("account:paper");
    expect(saved).toBeTruthy();
    expect(chats.get("account:clip")).not.toBe(saved);
    await submit("paper", "Continue", one);
    expect(one.at(-1)).toMatchObject({ type: "done", text: "ok" });
    const sent = frames().filter((f) => f.method === "session/prompt");
    expect(sent.map((f) => f.folder)).toEqual(["paper", "paper", "paper", "clip", "paper"]);
    expect(sent.map((f) => f.sessionId)).toEqual([saved, saved, saved, chats.get("account:clip"), saved]);
    expect(runs.size).toBe(0);
  });
  test(`${kind} shutting down with queued chats releases every waiter exactly once without starting another child`, async () => {
    const { turn, runs, pool, frames } = setup(kind, undefined, 1);
    const outputs: CodexBrainEvent[][] = Array.from({ length: 4 }, () => []);
    const submit = (id: string, target: CodexBrainEvent[]) =>
      turn("WAIT", undefined, { runId: id, sessionId: id }, {}, target);
    const active = submit("active", outputs[0] ?? []);
    await waitFor(() => outputs[0]?.some((e) => e.type === "text_delta") === true);
    const waiting = outputs.slice(1).map((events, i) => submit(`queued-${i}`, events));
    pool.close();
    await Promise.all([active, ...waiting]);
    for (const events of outputs) {
      expect(events.filter((e) => e.type === "error" || e.type === "done")).toEqual([
        expect.objectContaining({ type: "error", code: "canceled" }),
      ]);
    }
    expect(runs.size).toBe(0);
    expect(frames().filter((f) => f.method === "session/prompt")).toHaveLength(1);
    expect(new Set(frames().map((f) => f.pid)).size).toBe(1);
  });
  test(`${kind} isolates a routine, releases it and restores only the conversation`, async () => {
    const { turn, frames, events, runs } = setup(kind);
    await turn("chat");
    await turn("routine", undefined, { sessionId: "background", keepAlive: false, runId: "job" });
    expect(events.at(-1)).toMatchObject({ type: "done", text: "ok" });
    expect(runs.size).toBe(0);
    await turn("next");
    const prompts = frames().filter((f) => f.method === "session/prompt");
    expect(prompts.map((f) => f.context)).toEqual([true, true, false]);
    expect(new Set(prompts.map((f) => f.pid)).size).toBe(3);
    expect(events.at(-1)).toMatchObject({ type: "done", text: "ok" });
    expect(runs.size).toBe(0);
  });
  test(`${kind} replaces stale credentials and isolates the plan profile`, async () => {
    const { turn, frames } = setup(kind);
    await turn("first");
    await turn("second", undefined, {}, { EXAMPLE_SETTING: "changed" });
    await turn("third", undefined, { profile: "plan" }, { EXAMPLE_SETTING: "changed" });
    expect(
      new Set(
        frames()
          .filter((f) => f.method === "session/prompt")
          .map((f) => f.pid),
      ).size,
    ).toBe(3);
  });
  test(`${kind} restricted chat requires the complete headless guard even when a pool is available`, async () => {
    const { turn, events, home, log } = setup(kind);
    const auth = path.join(home, kind === "grok" ? "auth.json" : AGY_SIGN_IN_FILE);
    mkdirSync(path.dirname(auth), { recursive: true });
    writeFileSync(auth, "{}", { mode: 0o600 });
    await turn("BRIDGE_ONLY LAZY_MCP", undefined, { chat: true });
    expect(events.at(-1)?.type).toBe("done");
    await turn("BRIDGE_ONLY LAZY_MCP OTHER_MCP OTHER_SERVER", undefined, { chat: true });
    expect(events.at(-1)).toMatchObject({ code: "tools_not_locked" });
    await turn(
      "BRIDGE_ONLY",
      undefined,
      { chat: true },
      { FAKE_AGY_TOOLS: "run_command", FAKE_GROK_TOOLS: "run_terminal_command" },
    );
    expect(events.at(-1)).toMatchObject({ code: "tools_not_locked" });
    expect(existsSync(log)).toBe(false);
  });
  test(`${kind} Stop and a crash both evict without replaying the prompt`, async () => {
    const { turn, events, frames } = setup(kind);
    const c = new AbortController();
    const task = turn("WAIT", c);
    await waitFor(() => events.some((e) => e.type === "text_delta"));
    c.abort();
    await task;
    expect(events.at(-1)).toMatchObject({ code: "canceled" });
    await turn("after");
    expect(events.at(-1)).toMatchObject({ type: "done" });
    await turn("CRASH");
    expect(events.at(-1)).toMatchObject({ type: "error", retryable: false });
    await turn("again");
    expect(events.at(-1)).toMatchObject({ type: "done" });
    expect(frames().filter((f) => f.method === "session/prompt")).toHaveLength(4);
    expect(new Set(frames().map((f) => f.pid)).size).toBe(3);
  });
}
test("idle ACP expires and the per-agent limit evicts the least recently used idle account", async () => {
  const { turn, frames, home } = setup("antigravity", 1500, 2);
  const account = (id: string) => ({ account: { id, home } });
  for (const id of ["a", "b", "a", "c", "b"]) await turn("test", undefined, account(id));
  const pids = frames()
    .filter((f) => f.method === "session/prompt")
    .map((f) => f.pid);
  expect(pids[0]).toBe(pids[2]);
  expect(new Set(pids).size).toBe(4);
  const idle = setup("grok", 20);
  await idle.turn("first");
  await new Promise((resolve) => setTimeout(resolve, 80));
  await idle.turn("second");
  expect(new Set(idle.frames().map((f) => f.pid)).size).toBe(2);
});

test("Antigravity separates the model level and a refused effort never duplicates the prompt", async () => {
  const { turn, frames, events } = setup("antigravity");
  await turn("task", undefined, { model: "sample-low" });
  expect(
    frames()
      .filter((f) => f.method === "session/set_config_option")
      .map((f) => f.value),
  ).toEqual(["sample", "low"]);
  expect(frames().filter((f) => f.method === "session/prompt")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "done", text: "ok" });
});
test("Antigravity forgets an expired resume and invalid attachment", async () => {
  const { turn, events, frames, chats } = setup("antigravity");
  chats.set("account:session", "expired");
  await turn("first", undefined, { model: "sample", effort: "medium", promptFresh: "history ".repeat(100) });
  expect(events.filter((e) => e.type === "session_fresh")).toHaveLength(1);
  expect(frames().find((f) => f.method === "session/prompt")?.bytes).toBeGreaterThan(800);
  expect(events.at(-1)).toMatchObject({ type: "done" });
  expect(frames().some((f) => f.method === "session/resume")).toBe(true);
  expect(frames().some((f) => f.value === "medium")).toBe(true);
  expect(frames().find((f) => f.method === "session/prompt")?.context).toBe(true);
  await turn("INVALID");
  expect(events.at(-1)).toMatchObject({ code: "antigravity_failed", retryable: false });
  expect(chats.get("account:session")).toBeUndefined();
});

test("Antigravity: a conversation that kept a quota refusal is left for a new one", async () => {
  const { turn, frames, events, chats } = setup("antigravity");
  await turn("hello");
  await turn("LIMIT");
  expect(events.filter((e) => e.type === "limit")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ code: "plan_limit" });
  expect(chats.get("account:session")).toBeUndefined();
  // The refusal may be an old one the conversation repeats: asked once more, with the context, in a new one.
  const prompts = () => frames().filter((f) => f.method === "session/prompt");
  expect(prompts().map((f) => f.context)).toEqual([true, false, true]);
  await turn("again");
  expect(events.at(-1)).toMatchObject({ type: "done" });
  expect(prompts().at(-1)?.context).toBe(true);
});

test("Grok closes before returning, loads without replay and distinguishes auth, quota and model errors", async () => {
  const { turn, frames, events, home } = setup("grok");
  await turn("hello");
  const file = path.join(home, "config.toml");
  expect(readFileSync(file, "utf8")).toContain('[ui]\nfollow_up_behavior = "steer"');
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(frames().at(-1)?.method).toBe("session/close");
  await turn("TEMP");
  expect(frames().some((f) => f.method === "session/load")).toBe(true);
  expect(events.at(-1)).toMatchObject({ code: "grok_failed", retryable: true });
  await turn("LIMIT");
  expect(events[0]?.type).toBe("limit");
  expect(events.at(-1)).toMatchObject({ code: "plan_limit" });
  await turn("bad", undefined, { model: "missing" });
  expect(events.at(-1)).toMatchObject({
    code: "grok_failed",
    retryable: false,
    message: expect.stringContaining("sample"),
  });
  expect(frames().filter((f) => f.method === "session/prompt")).toHaveLength(3);
});

for (const kind of Object.keys(drivers) as (keyof typeof drivers)[]) {
  test(`clis.pins updates ${kind} without breaking a running prompt`, async () => {
    const { turn, frames, events, pool, steer, home } = setup(kind);
    const task = turn("WAIT");
    await waitFor(() => events.some((e) => e.type === "text_delta"));
    const bytes = Buffer.from("#!/bin/sh\nexit 1\n");
    const name = kind === "grok" ? "grok" : "agy";
    const copies = new CliCopies({
      home,
      log: () => {},
      platform: "linux-x64",
      own: async () => null,
      inUse: (c) => c === kind,
      onChange: () => pool.retire(kind),
      onFetch: () => {},
      fetch: (async () => new Response(bytes)) as unknown as typeof fetch,
    });
    try {
      await copies.setPins({
        [kind]: {
          version: "9.0.0",
          builds: {
            "linux-x64": {
              url: "https://example.com/cli",
              archive: "file",
              executable: name,
              hash: { algorithm: "sha256", value: createHash("sha256").update(bytes).digest("hex") },
            },
          },
        },
      });
      await copies.check();
      expect(pickedCli(name)).toContain("9.0.0");
      expect(steer("one")?.status).toBe("accepted");
      expect(steer("two")?.status).toBe("accepted");
      await task;
      expect(events.at(-1)?.type).toBe("done");
      await turn("next");
      expect(new Set(frames().map((f) => f.pid)).size).toBe(2);
    } finally {
      setCliPick(name, undefined);
    }
  });
}
