import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalSpeech, type LocalSpeechDeps, SPEECH_MODELS } from "../src";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), "speech-local-"));
  dirs.push(d);
  return join(d, "speech");
};

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const MODEL = new TextEncoder().encode("parakeet weights");
const TOKENS = new TextEncoder().encode("tokens");
const HELPER = new TextEncoder().encode("#!/bin/sh\n");
const models = [
  { path: "parakeet/encoder.int8.onnx", sha256: sha(MODEL), bytes: MODEL.length },
  { path: "parakeet/tokens.txt", sha256: sha(TOKENS), bytes: TOKENS.length },
];
const AUDIO = { audio: new Uint8Array([1, 2]), contentType: "audio/webm", language: "pt", terms: [] };
const BIG = { memoryBytes: 16 * 2 ** 30, cpus: 8, target: "aarch64-apple-darwin" };

/** Our release: the manifest, the helper and the models; `serve` may answer otherwise for a file. */
function release(serve: (name: string, init?: RequestInit) => Response | null = () => null) {
  const asked: { name: string; range?: string }[] = [];
  const files: Record<string, Uint8Array> = {
    "agentes-speech-aarch64-apple-darwin": HELPER,
    "parakeet-encoder.int8.onnx": MODEL,
    "parakeet-tokens.txt": TOKENS,
  };
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    const name = String(url).split("/").pop() ?? "";
    const range = (init?.headers as Record<string, string> | undefined)?.range;
    asked.push({ name, ...(range ? { range } : {}) });
    const other = serve(name, init);
    if (other) return other;
    if (name === "manifest.json") {
      return Response.json({ helpers: { "aarch64-apple-darwin": { sha256: sha(HELPER) } } });
    }
    const body = files[name];
    if (!body) return new Response("no", { status: 404 });
    const from = range ? Number(/bytes=(\d+)-/.exec(range)?.[1]) : 0;
    return new Response(body.slice(from), { status: from ? 206 : 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch: fake, asked };
}

/** A helper that says its port, or exits at once. */
function helper(how: "listens" | "dies") {
  const started: string[][] = [];
  const spawn = ((_bin: string, args: string[]) => {
    started.push(args);
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => proc.emit("exit", null, "SIGTERM"),
    });
    setTimeout(() => {
      if (how === "listens") proc.stdout.emit("data", Buffer.from('{"event":"listening","port":4321}\n'));
      else {
        proc.stderr.emit("data", Buffer.from("missing parakeet/encoder.int8.onnx\n"));
        proc.emit("exit", 1, null);
      }
    }, 1);
    return proc;
  }) as unknown as LocalSpeechDeps["spawn"];
  return { spawn, started };
}

const settled = async (local: ReturnType<typeof createLocalSpeech>) => {
  for (let i = 0; i < 200 && ["downloading", "starting", "off"].includes(local.status().state); i++) await Bun.sleep(5);
  return local.status();
};

test("install and resume make voice available without starting a process, even on a permission check", async () => {
  const dir = folder();
  const { fetch, asked } = release();
  const { spawn, started } = helper("listens");
  const local = createLocalSpeech({ dir, fetch, spawn, models, helperSha256: {}, machine: () => BIG });
  expect((await local.view()).fit).toBe("fits");
  await local.install();
  expect(await settled(local)).toEqual({ state: "ready" });
  expect(local.engine()?.id).toBe("local");
  expect(asked.map((a) => a.name)).toEqual([
    "manifest.json",
    "agentes-speech-aarch64-apple-darwin",
    "parakeet-encoder.int8.onnx",
    "parakeet-tokens.txt",
  ]);
  expect(readFileSync(join(dir, "models/parakeet/tokens.txt"), "utf8")).toBe("tokens");
  expect(readFileSync(join(dir, "models/NOTICE.txt"), "utf8")).toContain("CC BY 4.0");
  expect(local.engine()?.warm).toBeUndefined();
  expect(started).toHaveLength(0);

  // The server again: still available, nothing to download and no process until audio arrives.
  local.stop();
  const again = release();
  const after = createLocalSpeech({
    dir,
    helperSha256: {},
    fetch: again.fetch,
    spawn,
    models,
    machine: () => BIG,
  });
  await Promise.all([after.resume(), after.resume()]);
  expect(await settled(after)).toEqual({ state: "ready" });
  expect(after.engine()?.warm).toBeUndefined();
  expect(started).toHaveLength(0);
  expect(again.asked.filter((a) => a.name !== "manifest.json")).toEqual([]);

  writeFileSync(join(dir, "kept.txt"), "not ours");
  await after.remove();
  // Only its own files: the folder itself may be a volume's mount point.
  expect(readdirSync(dir)).toEqual(["kept.txt"]);
  expect(after.status()).toEqual({ state: "off" });
});

test("a download stopped after its last byte, before its check, is checked as it is (the server answers 416)", async () => {
  const dir = folder();
  mkdirSync(join(dir, "models/parakeet"), { recursive: true });
  writeFileSync(join(dir, "models/parakeet/encoder.int8.onnx.part"), MODEL);
  const { fetch } = release((name, init) =>
    name === "parakeet-encoder.int8.onnx" && (init?.headers as Record<string, string> | undefined)?.range
      ? new Response(null, { status: 416 })
      : null,
  );
  const local = createLocalSpeech({
    dir,
    fetch,
    spawn: helper("listens").spawn,
    models,
    helperSha256: {},
    machine: () => BIG,
  });
  await local.install();
  expect(await settled(local)).toEqual({ state: "ready" });
  expect(readFileSync(join(dir, "models/parakeet/encoder.int8.onnx"))).toEqual(Buffer.from(MODEL));
});

test("a stopped download goes on from the same byte", async () => {
  const dir = folder();
  mkdirSync(join(dir, "models/parakeet"), { recursive: true });
  writeFileSync(join(dir, "models/parakeet/encoder.int8.onnx.part"), MODEL.slice(0, 5));
  const { fetch, asked } = release();
  const local = createLocalSpeech({
    dir,
    fetch,
    spawn: helper("listens").spawn,
    models,
    helperSha256: {},
    machine: () => BIG,
  });
  await local.install();
  expect(await settled(local)).toEqual({ state: "ready" });
  expect(asked).toContainEqual({ name: "parakeet-encoder.int8.onnx", range: "bytes=5-" });
  expect(readFileSync(join(dir, "models/parakeet/encoder.int8.onnx"))).toEqual(Buffer.from(MODEL));
});

test("a damaged file is fetched again once; twice is a download failure with the reason", async () => {
  let damaged = 1;
  const once = release((name) => (name === "parakeet-tokens.txt" && damaged-- > 0 ? new Response("garbage") : null));
  const local = createLocalSpeech({
    dir: folder(),
    helperSha256: {},
    fetch: once.fetch,
    spawn: helper("listens").spawn,
    models,
    machine: () => BIG,
  });
  await local.install();
  expect(await settled(local)).toEqual({ state: "ready" });

  const always = release((name) => (name === "parakeet-tokens.txt" ? new Response("garbage") : null));
  const broken = createLocalSpeech({
    dir: folder(),
    helperSha256: {},
    fetch: always.fetch,
    spawn: helper("listens").spawn,
    models,
    machine: () => BIG,
  });
  await broken.install();
  expect(await settled(broken)).toMatchObject({
    state: "failed",
    reason: "download",
    detail: expect.stringContaining("damaged"),
  });
});

test("an unsuccessful start gets one retry on demand, then fails with its own words", async () => {
  const { spawn, started } = helper("dies");
  const local = createLocalSpeech({
    dir: folder(),
    fetch: release().fetch,
    spawn,
    models,
    helperSha256: {},
    machine: () => BIG,
  });
  await local.install();
  expect(await settled(local)).toEqual({ state: "ready" });
  const engine = local.engine();
  if (!engine) throw new Error("not installed");
  await expect(engine.file(AUDIO)).rejects.toMatchObject({ reason: "busy" });
  expect(await settled(local)).toMatchObject({
    state: "failed",
    reason: "start",
    detail: expect.stringContaining("missing parakeet/encoder.int8.onnx"),
  });
  expect(started).toHaveLength(2);
  expect(local.engine()).toBeNull();
});

test("a machine too small or with no build says why, and nothing downloads", async () => {
  const { fetch, asked } = release();
  const small = createLocalSpeech({
    dir: folder(),
    helperSha256: {},
    fetch,
    models,
    machine: () => ({ ...BIG, memoryBytes: 4 * 2 ** 30 }),
  });
  expect((await small.install()).fit).toBe("memory");
  const other = createLocalSpeech({ dir: folder(), fetch, models, machine: () => ({ ...BIG, target: null }) });
  expect((await other.view()).fit).toBe("platform");
  expect(createLocalSpeech({ dir: null }).status()).toEqual({ state: "off" });
  expect(asked).toEqual([]);
});

test("the pinned models are tools/speech-helper/models.txt's", () => {
  const txt = readFileSync(join(import.meta.dir, "../../../tools/speech-helper/models.txt"), "utf8");
  const rows = txt
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => {
      const [sha256, bytes, path] = l.split(/\s+/);
      return { path, sha256, bytes: Number(bytes) };
    });
  expect(rows).toEqual(SPEECH_MODELS.map((m) => ({ ...m })));
});

/** Drive only the helper's clock. Real timers and other test files are unaffected. */
async function installed(options: { hang?: boolean; ignoreTerm?: boolean; failSpawn?: boolean } = {}) {
  const dir = folder();
  const timers = new Map<() => void, number>();
  const schedule = (ms: number, run: () => void) => {
    timers.set(run, ms);
    return () => timers.delete(run);
  };
  const fire = (ms: number) => {
    const runs = [...timers].filter(([, delay]) => delay === ms);
    expect(runs).toHaveLength(1);
    for (const [run] of runs) {
      timers.delete(run);
      run();
    }
  };
  const children: { proc: EventEmitter; signals: string[]; args: string[]; key: string }[] = [];
  const spawn = ((_bin: string, args: string[], opts: { env: { SPEECH_API_KEY: string } }) => {
    const signals: string[] = [];
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill(signal = "SIGTERM") {
        signals.push(signal);
        if (options.ignoreTerm && signal === "SIGTERM") return true;
        return proc.emit("exit", null, signal);
      },
    });
    children.push({ proc, signals, args, key: opts.env.SPEECH_API_KEY });
    queueMicrotask(() => {
      if (options.failSpawn) return proc.emit("error", new Error("cannot spawn"));
      if (options.hang) return;
      proc.stdout.emit("data", Buffer.from('{"event":"listening",'));
      proc.stdout.emit("data", Buffer.from('"port":4321,"ready":true}\n'));
    });
    return proc;
  }) as unknown as LocalSpeechDeps["spawn"];
  const requests: { answer: (response: Response) => void; auth: string | undefined }[] = [];
  const downloads = release();
  const http = ((url: string, init?: RequestInit) => {
    if (!String(url).startsWith("http://127.0.0.1:")) return downloads.fetch(url, init);
    expect(url).toBe("http://127.0.0.1:4321/v1/audio/transcriptions");
    const auth = new Headers(init?.headers).get("authorization") ?? undefined;
    return new Promise<Response>((answer) => requests.push({ answer, auth }));
  }) as unknown as typeof globalThis.fetch;
  const local = createLocalSpeech({ dir, fetch: http, spawn, models, helperSha256: {}, machine: () => BIG, schedule });
  await local.install();
  expect(await settled(local)).toEqual({ state: "ready" });
  const engine = local.engine();
  if (!engine) throw new Error("not installed");
  return { local, dir, engine, timers, fire, children, requests, downloads: downloads.asked };
}

const IDLE = 300_000;

test("two files share a cold start, the last completion owns the five-minute timer, then a new key on wake", async () => {
  const { local, dir, engine, timers, fire, children, requests, downloads } = await installed();
  const downloaded = downloads.length;
  const first = engine.file(AUDIO);
  const second = engine.file(AUDIO);
  await Bun.sleep(0);
  expect(children).toHaveLength(1);
  expect(children[0]?.args).toEqual(["--models", join(dir, "models"), "--port", "0"]);
  expect(requests).toHaveLength(2);
  expect(requests[0]?.auth).toBe(`Bearer ${children[0]?.key}`);
  requests[1]?.answer(Response.json({ text: "second" }));
  expect(await second).toEqual({ text: "second" });
  expect(timers.size).toBe(0);
  requests[0]?.answer(Response.json({ text: "first" }));
  expect(await first).toEqual({ text: "first" });
  expect([...timers.values()]).toEqual([IDLE]);

  const third = engine.file(AUDIO);
  await Bun.sleep(0);
  expect(timers.size).toBe(0);
  expect(children).toHaveLength(1);
  requests[2]?.answer(new Response("bad recording", { status: 400 }));
  await expect(third).rejects.toMatchObject({ reason: "refused" });
  fire(IDLE);
  expect(children[0]?.signals).toEqual(["SIGTERM"]);
  expect(timers.size).toBe(0);
  expect(local.status().state).toBe("ready");
  expect(local.engine()).toBe(engine);
  expect(children).toHaveLength(1);
  const next = engine.file(AUDIO);
  await Bun.sleep(0);
  expect(children).toHaveLength(2);
  expect(children[1]?.key).not.toBe(children[0]?.key);
  expect(requests[3]?.auth).toBe(`Bearer ${children[1]?.key}`);
  requests[3]?.answer(Response.json({ text: "awake" }));
  expect(await next).toEqual({ text: "awake" });
  expect(downloads).toHaveLength(downloaded);
  await local.remove();
  expect(timers.size).toBe(0);
  expect(children[1]?.signals).toEqual(["SIGTERM"]);
  await expect(engine.file(AUDIO)).rejects.toMatchObject({ reason: "busy" });
  expect(children).toHaveLength(2);
});

test("a file arriving during retirement waits for exit, including a helper that ignores termination", async () => {
  const { local, engine, children, requests, fire } = await installed({ ignoreTerm: true });
  const first = engine.file(AUDIO);
  await Bun.sleep(0);
  requests[0]?.answer(Response.json({ text: "ok" }));
  await first;
  fire(IDLE);
  const next = engine.file(AUDIO);
  await Bun.sleep(0);
  expect(children).toHaveLength(1);
  expect(children[0]?.signals).toEqual(["SIGTERM"]);
  fire(2000);
  await Bun.sleep(0);
  expect(children[0]?.signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(children).toHaveLength(2);
  requests[1]?.answer(Response.json({ text: "after" }));
  expect(await next).toEqual({ text: "after" });
  local.stop();
  fire(2000);
});

test("a crash does not replay audio or relaunch an idle helper and the next recording recovers", async () => {
  const { local, engine, children, requests, timers } = await installed();
  const first = engine.file(AUDIO);
  await Bun.sleep(0);
  children[0]?.proc.emit("exit", 1, null);
  requests[0]?.answer(new Response("", { status: 503 }));
  await expect(first).rejects.toMatchObject({ reason: "busy" });
  expect(requests).toHaveLength(1);
  expect(children).toHaveLength(1);
  expect(timers.size).toBe(0);
  const next = engine.file(AUDIO);
  await Bun.sleep(0);
  expect(children).toHaveLength(2);
  requests[1]?.answer(Response.json({ text: "ok" }));
  expect(await next).toEqual({ text: "ok" });
  children[1]?.proc.emit("exit", 1, null);
  await Bun.sleep(0);
  expect(timers.size).toBe(0);
  expect(children).toHaveLength(2);
  local.stop();
});

test("a start that never announces a port is bounded and removal cancels a pending retry", async () => {
  const { local, engine, children, timers, fire } = await installed({ hang: true });
  const result = engine.file(AUDIO).catch((error: unknown) => error);
  await Bun.sleep(0);
  fire(10_000);
  await Bun.sleep(0);
  expect(children[0]?.signals).toEqual(["SIGTERM"]);
  expect(children).toHaveLength(2);
  await local.remove();
  expect(await result).toMatchObject({ reason: "busy" });
  expect(children[1]?.signals).toEqual(["SIGTERM"]);
  expect(timers.size).toBe(0);
  expect(local.status().state).toBe("off");
});

test("spawn errors without exit do not leave a stuck installation", async () => {
  const { local, engine, children, timers } = await installed({ failSpawn: true });
  await expect(engine.file(AUDIO)).rejects.toMatchObject({ reason: "busy" });
  expect(children).toHaveLength(2);
  expect(timers.size).toBe(0);
  expect(local.status()).toMatchObject({ state: "failed", reason: "start", detail: "cannot spawn" });
  await local.remove();
});

test("a stop during a pending resume cannot bring the engine back or launch a new process", async () => {
  const { local, children, engine } = await installed();
  local.stop();
  const resuming = local.resume();
  local.stop();
  await resuming;
  expect(local.status().state).toBe("off");
  await expect(engine.file(AUDIO)).rejects.toMatchObject({ reason: "busy" });
  expect(children).toHaveLength(0);
});

test("removal aborts an in-progress download and a stale setup cannot re-enable voice", async () => {
  let started!: () => void;
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const fetch = ((_url: string, init: RequestInit) => {
    started();
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    });
  }) as unknown as typeof globalThis.fetch;
  const dir = folder();
  const local = createLocalSpeech({ dir, fetch, models, helperSha256: {}, machine: () => BIG });
  await local.install();
  await pending;
  await Promise.all([local.remove(), local.remove(), local.resume()]);
  expect(local.status()).toEqual({ state: "off" });
  expect(local.engine()).toBeNull();
  expect(readdirSync(dir)).toEqual([]);
});
