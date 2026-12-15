import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import { createSpeechEngine, type SpeechEngine, SpeechError, type SpeechFetch } from "@agenteschat/adapters";

/** Only the helper installed from Settings (ADR 0100). A separately configured speech server owns its lifetime. */
const IDLE_MS = 5 * 60_000;
const START_MS = 10_000;
const GRACE_MS = 2_000;
const MODEL = "whisper-1";

function later(ms: number, run: () => void) {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

interface Options {
  bin: string;
  models: string;
  cpus: number;
  spawn?: typeof spawn;
  fetch?: SpeechFetch;
  schedule?: typeof later;
  log: (message: string, fields?: Record<string, unknown>) => void;
  failed: (detail: string) => void;
}

const unavailable = () => new SpeechError("busy", "Local speech stopped");

/** One process, one random key. Wait for exit even on a failed start before reusing the memory for another. */
function launch(options: Options) {
  const schedule = options.schedule ?? later;
  const key = randomBytes(24).toString("base64url");
  const proc = (options.spawn ?? spawn)(options.bin, ["--models", options.models, "--port", "0"], {
    env: {
      PATH: process.env.PATH ?? "",
      SPEECH_API_KEY: key,
      SPEECH_WORKERS: options.cpus >= 8 ? "2" : "1",
      SPEECH_THREADS: "2",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const events = proc as unknown as EventEmitter;
  const force = () => proc.kill("SIGKILL");
  process.once("exit", force);
  let exited = false;
  let cancelKill: (() => void) | undefined;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const ready = new Promise<SpeechEngine>((resolve, reject) => {
    let line = "";
    let tail = "";
    let listening = false;
    const cancelStart = schedule(START_MS, () => reject(new Error("Speech helper did not start in time")));
    const end = (code: number | null, signal: string | null) => {
      if (exited) return;
      exited = true;
      cancelStart();
      cancelKill?.();
      process.off("exit", force);
      if (!listening) reject(new Error(tail.trim() || `Speech helper exited: ${code ?? signal}`));
      options.log("speech helper stopped", { code, signal });
      finish();
    };
    events.once("exit", end);
    events.once("close", end);
    events.on("error", (error: Error) => {
      // A failed spawn can emit only error, with no process (and no exit event).
      if (proc.pid === undefined) {
        tail = error.message;
        end(null, null);
      }
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      if (!listening) tail = (tail + String(chunk)).slice(-2000);
    });
    proc.stdout?.on("data", (chunk: Buffer) => {
      if (listening || exited) return;
      line += String(chunk);
      const newline = line.indexOf("\n");
      if (newline < 0 && line.length < 4096) return;
      cancelStart();
      try {
        if (newline < 0 || newline > 4096) throw new Error();
        const { event, port, ready } = JSON.parse(line.slice(0, newline));
        if (event !== "listening" || !Number.isInteger(port) || port < 1 || port > 65535 || ready === false) {
          throw new Error();
        }
        const engine = createSpeechEngine(
          "local",
          { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: key, model: MODEL },
          { fetch: options.fetch },
        );
        if (!engine) throw new Error();
        listening = true;
        options.log("speech helper ready", { port });
        resolve(engine);
      } catch {
        reject(new Error("Speech helper is not ready"));
      }
    });
  });

  function stop() {
    if (!exited && !cancelKill) {
      cancelKill = schedule(GRACE_MS, force);
      proc.kill();
    }
    return done;
  }
  return { ready, done, stop };
}

/**
 * Expose a stable engine without a warm hook. The phone can check recording permission just by opening a chat.
 * Only a real file starts a helper. Retiring the process also releases native inference arenas and swapped pages
 * that dropping the model handles inside a long-lived helper may leave behind.
 */
export function managedSpeech(options: Options) {
  let current: ReturnType<typeof launch> | undefined;
  let opening: Promise<SpeechEngine> | undefined;
  let retired = Promise.resolve();
  let stopped = false;
  let active = 0;
  let cancelIdle: (() => void) | undefined;

  function retire() {
    cancelIdle?.();
    cancelIdle = undefined;
    if (current) {
      const old = current;
      current = undefined;
      retired = old.stop();
    }
    return retired;
  }

  async function open(): Promise<SpeechEngine> {
    await retired;
    for (let attempt = 0; ; attempt++) {
      if (stopped) throw unavailable();
      try {
        const child = launch(options);
        current = child;
        void child.done.then(() => {
          if (current === child) {
            current = undefined;
            cancelIdle?.();
            cancelIdle = undefined;
          }
        });
        const engine = await child.ready;
        if (child !== current) throw unavailable();
        return engine;
      } catch (error) {
        await retire();
        if (stopped) throw unavailable();
        // Retry startup once. Never replay an audio request on an ambiguous failure.
        if (attempt > 0) {
          stopped = true;
          options.failed(error instanceof Error ? error.message : String(error));
          throw unavailable();
        }
      }
    }
  }

  const engine: SpeechEngine = {
    id: "local",
    model: MODEL,
    nanoUsdPerHour: 0,
    minBilledSeconds: 0,
    async file(input) {
      if (stopped) throw unavailable();
      cancelIdle?.();
      cancelIdle = undefined;
      active++;
      try {
        if (!opening && !current) {
          opening = open().finally(() => {
            opening = undefined;
          });
        }
        const helper = await (opening ?? current?.ready);
        if (!helper || stopped || !current) throw unavailable();
        return await helper.file(input);
      } finally {
        active--;
        if (!active && current && !stopped) {
          const child = current;
          const schedule = options.schedule ?? later;
          cancelIdle = schedule(IDLE_MS, () => {
            if (!active && child === current) void retire();
          });
        }
      }
    },
  };
  return {
    engine,
    stop() {
      stopped = true;
      return retire();
    },
  };
}
