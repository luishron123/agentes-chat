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
function setup(kind: keyof typeof drivers, idleMs?: number, max?: number) {
  const root = tempDir("acp-");
  dirs.push(root);
  const home = path.join(root, "account");
  mkdirSync(home);
  const log = path.join(root, "events");
  const runs = new Map();
  const pool = new AcpPool(runs, idleMs, max);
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
for (const kind of Object.keys(drivers) as (keyof typeof drivers)[]) {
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
    const { turn, frames, pool, home, chats, runs } = setup(kind);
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
    const { turn, runs, pool, frames } = setup(kind);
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
      onChange: (c) => {
        if (c === kind) pool.retire(kind);
      },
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
