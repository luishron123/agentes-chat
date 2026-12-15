import type { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import { dirname, join } from "node:path";
import type { SpeechEngine, SpeechFetch } from "@agenteschat/adapters";
import { diskSpace } from "@agenteschat/adapters/host-stats";
import { managedSpeech } from "./speech-helper";

/**
 * Voice into text on the server's own computer (ADR 0100): the installation's owner picks it, and the server
 * downloads agentes-speech (tools/speech-helper) and its models from our pinned GitHub release, checks every file's
 * sha256, and runs the helper on 127.0.0.1 only for recordings. Downloads resume where they stopped
 * (HTTP range); a damaged file is fetched again once by itself. The helper exits after five idle minutes.
 * Nothing of it reaches agentes.chat's own servers, whose engines are set.
 */

export const SPEECH_RELEASE = "speech-helper-v0.1.0";
const RELEASE_URL = `https://github.com/agentes-chat/agentes-chat/releases/download/${SPEECH_RELEASE}`;

/** tools/speech-helper/models.txt, file by file (a test keeps them the same). */
export const SPEECH_MODELS = [
  {
    path: "parakeet/encoder.int8.onnx",
    sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
    bytes: 652282294,
  },
  {
    path: "parakeet/decoder.int8.onnx",
    sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
    bytes: 11845274,
  },
  {
    path: "parakeet/joiner.int8.onnx",
    sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
    bytes: 6355277,
  },
  {
    path: "parakeet/tokens.txt",
    sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
    bytes: 93939,
  },
  {
    path: "whisper/tiny-encoder.int8.onnx",
    sha256: "d24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434",
    bytes: 12937772,
  },
  {
    path: "whisper/tiny-decoder.int8.onnx",
    sha256: "d2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925",
    bytes: 89855401,
  },
] as const;

/** The helper's build for each platform the release has. */
export const SPEECH_TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
} as const;

/** The helper's sha256 per target, from speech-helper-v0.1.0's SHA256SUMS. */
const HELPER_SHA256: Partial<Record<string, string>> = {
  "aarch64-apple-darwin": "8b4ed9687e2e0d5dda3d1df35ed00555bfba7fc2cd74578ea9e6611a9a02462b",
  "x86_64-apple-darwin": "745bcda55d078498a6a4c5f09a0bdd141eb7ee18dc84df09d9229238e1d84495",
  "x86_64-pc-windows-msvc": "899299fc4dd94618a8152f8edae06cafca8930c0aa97e72a608bd57783c438fe",
  "x86_64-unknown-linux-gnu": "bebe620b2a8715204429f64b58ab1bd24a6f6221dfbf3a82879bd3b599ffdd77",
  "aarch64-unknown-linux-gnu": "7d6137114978891b57b70d807abca25306732562dd77153527f5e73c2015e6af",
};

/** Above the download: the files are renamed into place, with room left over. */
export const SPEECH_DISK_BYTES = 2 * 2 ** 30;
/** A personal computer with 8 GB, or a container allowed as much: the models take 1.2 to 1.8 GB while loaded. */
export const SPEECH_MEMORY_BYTES = 7.5 * 2 ** 30;

/** Parakeet's CC BY 4.0 attribution, beside the files (tools/speech-helper/NOTICE has the whole text). */
const NOTICE = `Speech to text on this computer, for agentes.chat voice messages.
Parakeet TDT 0.6B v3 by NVIDIA, https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3, licensed under CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/); exported to ONNX with int8 weights by csukuangfj (k2-fsa),
https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.
Whisper tiny by OpenAI (MIT License), exported by csukuangfj (k2-fsa), https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny.
agentes-speech: AGPL-3.0-only, https://github.com/agentes-chat/agentes-chat/tree/main/tools/speech-helper (its NOTICE).
`;

export type LocalSpeechFit = "fits" | "memory" | "disk" | "platform";

export type LocalSpeechStatus =
  | { state: "off" }
  | { state: "downloading"; doneBytes: number; totalBytes: number }
  | { state: "starting" }
  | { state: "ready" }
  /** `download`: the network stopped it (Resume goes on from the same byte). `start`: the helper's own words. */
  | { state: "failed"; reason: "download" | "disk" | "start"; detail: string };

export interface LocalSpeechView {
  fit: LocalSpeechFit;
  /** What the machine has, for the words beside a choice that doesn't fit. */
  memoryBytes: number;
  freeDiskBytes: number | null;
  needDiskBytes: number;
  /** The whole download. */
  sizeBytes: number;
  status: LocalSpeechStatus;
}

export interface LocalSpeech {
  view(): Promise<LocalSpeechView>;
  /** Downloads what is missing (or goes on with it) and enables transcription. Refused when it doesn't fit. */
  install(): Promise<LocalSpeechView>;
  /** Stops a download or the helper and removes the files. */
  remove(): Promise<LocalSpeechView>;
  /** Available even between recordings while the helper is asleep. */
  engine(): SpeechEngine | null;
  status(): LocalSpeechStatus;
  /** At boot: restore the installed engine without starting a process. */
  resume(): Promise<void>;
  stop(): void;
}

export interface LocalSpeechDeps {
  /** The folder it keeps everything in; null: nowhere to keep it (no files folder on this server). */
  dir: string | null;
  fetch?: SpeechFetch;
  /** Tests: the helper's process. */
  spawn?: typeof spawn;
  /** Tests: advance startup, idle and termination deadlines independently of the wall clock. */
  schedule?: (ms: number, run: () => void) => () => void;
  /** Tests: other files than `SPEECH_MODELS`. */
  models?: readonly { path: string; sha256: string; bytes: number }[];
  /** Tests: other helper pins than the release's (empty: the release's manifest.json is read). */
  helperSha256?: Partial<Record<string, string>>;
  /** Tests: the machine's size. */
  machine?: () => { memoryBytes: number; cpus: number; target: string | null };
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

/** This computer's platform as the release names it; null for one it has no build for. */
export function speechTarget(platform: string = process.platform, arch: string = process.arch): string | null {
  return (SPEECH_TARGETS as Record<string, string>)[`${platform}-${arch}`] ?? null;
}

const machineNow = () => ({
  // A container's memory limit counts, not the host's.
  memoryBytes: Math.min(os.totalmem(), process.constrainedMemory?.() || os.totalmem()),
  cpus: os.availableParallelism(),
  target: speechTarget(),
});

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const sizeOf = (file: string) =>
  stat(file).then(
    (s) => s.size,
    () => 0,
  );

class DownloadError extends Error {}

export function createLocalSpeech(deps: LocalSpeechDeps): LocalSpeech {
  const http = deps.fetch ?? fetch;
  const log = deps.log ?? (() => {});
  const machine = deps.machine ?? machineNow;
  const files = deps.models ?? SPEECH_MODELS;
  const totalBytes = () => files.reduce((n, m) => n + m.bytes, 0);
  const dir = deps.dir;
  const bin = (target: string) => join(dir ?? "", `agentes-speech${target.includes("windows") ? ".exe" : ""}`);
  const models = join(dir ?? "", "models");
  const doneMark = join(dir ?? "", "installed.json");
  let status: LocalSpeechStatus = { state: "off" };
  let helper: ReturnType<typeof managedSpeech> | undefined;
  let generation = 0;
  let retired = Promise.resolve();
  let removing: Promise<void> | undefined;
  let aborter: AbortController | null = null;
  let working: Promise<void> | null = null;

  async function fit(): Promise<{ fit: LocalSpeechFit; memoryBytes: number; freeDiskBytes: number | null }> {
    const m = machine();
    const free = dir ? ((await diskSpace(dir))?.freeBytes ?? null) : null;
    const have = dir && existsSync(doneMark);
    const f: LocalSpeechFit =
      !dir || !m.target
        ? "platform"
        : m.memoryBytes < SPEECH_MEMORY_BYTES || m.cpus < 2
          ? "memory"
          : !have && free !== null && free < SPEECH_DISK_BYTES
            ? "disk"
            : "fits";
    return { fit: f, memoryBytes: m.memoryBytes, freeDiskBytes: free };
  }

  async function view(): Promise<LocalSpeechView> {
    return { ...(await fit()), needDiskBytes: SPEECH_DISK_BYTES, sizeBytes: totalBytes(), status };
  }

  /** One file into place, from where its `.part` stopped, checked against `sha256`; fetched again once if damaged. */
  async function fetchFile(url: string, to: string, sha256: string, onBytes: (n: number) => void, again = true) {
    if (existsSync(to) && (await sha256Of(to)) === sha256) return;
    const part = `${to}.part`;
    const had = await sizeOf(part);
    const res = await http(url, {
      headers: had > 0 ? { range: `bytes=${had}-` } : {},
      signal: aborter?.signal,
      redirect: "follow",
    }).catch((e: unknown) => {
      throw new DownloadError(e instanceof Error ? e.message : String(e));
    });
    // 416: the `.part` already holds the whole file (stopped before its check), so it is checked as it is.
    const whole = had > 0 && res.status === 416;
    if (!whole && (!res.ok || !res.body)) throw new DownloadError(`HTTP ${res.status} for ${url.split("/").pop()}`);
    if (!whole && res.body) {
      // A server that ignored the range sends it all again.
      const append = had > 0 && res.status === 206;
      if (!append) onBytes(-had);
      const file = await open(part, append ? "a" : "w");
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          await file.write(chunk);
          onBytes(chunk.byteLength);
        }
      } catch (e) {
        throw new DownloadError(e instanceof Error ? e.message : String(e));
      } finally {
        await file.close();
      }
    }
    if ((await sha256Of(part)) !== sha256) {
      const size = await sizeOf(part);
      await rm(part, { force: true });
      onBytes(-size);
      if (again) return fetchFile(url, to, sha256, onBytes, false);
      throw new DownloadError(`${url.split("/").pop()} arrived damaged twice`);
    }
    await rename(part, to);
  }

  async function helperSha(target: string): Promise<string> {
    const pinned = (deps.helperSha256 ?? HELPER_SHA256)[target];
    if (pinned) return pinned;
    const res = await http(`${RELEASE_URL}/manifest.json`, { redirect: "follow", signal: aborter?.signal }).catch(
      () => null,
    );
    const manifest = (res?.ok ? await res.json().catch(() => null) : null) as {
      helpers?: Record<string, { sha256?: string }>;
    } | null;
    const sha = manifest?.helpers?.[target]?.sha256;
    if (!sha) throw new DownloadError(`the release ${SPEECH_RELEASE} has no helper for ${target}`);
    return sha;
  }

  async function download(target: string) {
    if (!dir) return;
    aborter = new AbortController();
    const { signal } = aborter;
    await mkdir(models, { recursive: true });
    let done = 0;
    for (const m of files) {
      const to = join(models, m.path);
      done += existsSync(to) ? m.bytes : await sizeOf(`${to}.part`);
    }
    const total = totalBytes();
    const onBytes = (n: number) => {
      signal.throwIfAborted();
      done = Math.max(0, done + n);
      status = { state: "downloading", doneBytes: Math.min(done, total), totalBytes: total };
    };
    onBytes(0);
    const sha = await helperSha(target);
    const helper = bin(target);
    const name = `agentes-speech-${target}${target.includes("windows") ? ".exe" : ""}`;
    await fetchFile(`${RELEASE_URL}/${name}`, helper, sha, () => {});
    if (process.platform !== "win32") await chmod(helper, 0o755);
    for (const m of files) {
      const to = join(models, m.path);
      if (existsSync(to)) continue;
      await mkdir(dirname(to), { recursive: true });
      await fetchFile(`${RELEASE_URL}/${m.path.replace("/", "-")}`, to, m.sha256, onBytes);
    }
    signal.throwIfAborted();
    await writeFile(join(models, "NOTICE.txt"), NOTICE);
    await writeFile(doneMark, JSON.stringify({ release: SPEECH_RELEASE, at: new Date().toISOString() }));
  }

  function stop() {
    generation++;
    aborter?.abort();
    if (helper) retired = helper.stop();
    helper = undefined;
    status = { state: "off" };
  }

  async function run(version: number, target: string) {
    try {
      await retired;
      if (version !== generation) return;
      await download(target);
      if (version !== generation) return;
      helper = managedSpeech({
        bin: bin(target),
        models,
        cpus: machine().cpus,
        spawn: deps.spawn,
        fetch: deps.fetch,
        schedule: deps.schedule,
        log,
        failed(detail) {
          if (version !== generation) return;
          helper = undefined;
          status = { state: "failed", reason: "start", detail };
          log("speech helper setup failed", { detail });
        },
      });
      status = { state: "ready" };
    } catch (e) {
      if (version !== generation) return;
      const detail = e instanceof Error ? e.message : String(e);
      const full = /ENOSPC/.test(detail);
      status = { state: "failed", reason: full ? "disk" : e instanceof DownloadError ? "download" : "start", detail };
      log("speech helper setup failed", { detail });
    } finally {
      aborter = null;
    }
  }

  function enable(version: number) {
    const target = machine().target;
    if (!dir || !target || version !== generation || helper || working || removing) return;
    status = { state: "starting" };
    working = run(version, target).finally(() => {
      working = null;
    });
  }

  async function removeFiles() {
    stop();
    await Promise.all([working, retired]);
    // The folder itself may be a volume's mount point.
    const target = machine().target;
    if (dir) {
      await Promise.all(
        [models, doneMark, ...(target ? [bin(target)] : [])].map((p) => rm(p, { recursive: true, force: true })),
      );
    }
  }

  return {
    view,
    engine: () => helper?.engine ?? null,
    status: () => status,
    stop,
    async install() {
      if (removing) return view();
      const version = generation;
      if ((await fit()).fit === "fits") enable(version);
      return view();
    },
    async remove() {
      removing ??= removeFiles().finally(() => {
        removing = undefined;
      });
      await removing;
      return view();
    },
    async resume() {
      const version = generation;
      if (removing || !dir || !existsSync(doneMark)) return;
      const mark = await readFile(doneMark, "utf8").catch(() => "");
      if (mark.includes(SPEECH_RELEASE)) enable(version);
    },
  };
}
