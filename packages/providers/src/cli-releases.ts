import { createHash } from "node:crypto";
import { CLI_PINS, type CliPin, type PinPlatform, parseCliPins } from "./cli-pins";
import { cliVersionAtLeast } from "./plans";

export const LIVE_CLIS = ["claude", "codex", "opencode", "antigravity", "grok"] as const;
export type LiveCli = (typeof LIVE_CLIS)[number];
export const stableVersion = (v: unknown): v is string =>
  typeof v === "string" && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(v);

/** Constrain cached data as tightly as a new release. No new programs, arguments, origins or archive layouts. */
export function verifiedPin(cli: LiveCli, raw: unknown): CliPin {
  const pin = parseCliPins({ [cli]: raw })?.[cli];
  const base = CLI_PINS[cli];
  if (!pin || pin.exact || !stableVersion(pin.version)) throw new Error("Invalid release");
  for (const [key, expected] of Object.entries(base.builds)) {
    const build = pin.builds[key as PinPlatform];
    if (!build && cli === "grok") continue;
    if (
      !build ||
      build.executable !== expected.executable ||
      build.archive !== expected.archive ||
      build.hash.algorithm !== expected.hash.algorithm ||
      build.strip ||
      build.launch ||
      build.from
    )
      throw new Error("Invalid build");
    const url = expected.url.replace(base.version, pin.version);
    const normalize = (v: string) => (cli === "antigravity" ? v.replace(/-\d{12,20}\//, "-/") : v);
    if (normalize(build.url) !== normalize(url)) throw new Error("Unexpected vendor URL");
  }
  if (Object.keys(pin.builds).some((key) => !Object.hasOwn(base.builds, key))) throw new Error("Unexpected platform");
  return pin;
}

const GITHUB = "https://api.github.com/repos";

async function bounded(res: Response) {
  if (!res.body) throw new Error("Missing manifest");
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    n += chunk.length;
    if (n > 4 * 1024 * 1024) throw new Error("Manifest too large");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function text(url: string): Promise<string> {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await bounded(res)).trim();
}

async function json<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000), ...init });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return JSON.parse(await bounded(res)) as T;
}

/** A build downloaded and hashed here (sha256), streamed: nothing is kept. */
async function sha256Of(url: string, platform: PinPlatform): Promise<string> {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const hash = createHash("sha256");
  let size = 0;
  const header = Buffer.alloc(4);
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if (size < 4) header.set(chunk.subarray(0, 4 - size), size);
    size += chunk.length;
    if (size > 512 * 1024 * 1024) throw new Error("Build too large");
    hash.update(chunk);
  }
  // The vendor provides no digest. Reject error pages or incomplete downloads with a successful HTTP status.
  const magic = header.toString("hex");
  const format = platform.startsWith("linux")
    ? magic === "7f454c46"
    : platform.startsWith("win32")
      ? magic.startsWith("4d5a")
      : ["cffaedfe", "cafebabe", "cafebabf"].includes(magic);
  const length = res.headers.get("content-length");
  if (!format || size < 1024 || (length && !res.headers.get("content-encoding") && Number(length) !== size))
    throw new Error("Invalid Grok executable");
  return hash.digest("hex");
}

const sha256 = (value: string) => ({ algorithm: "sha256" as const, value });

/** A GitHub release's assets with their sha256 (`digest: "sha256:…"`). */
export async function release(
  repo: string,
  headers: Record<string, string> = {},
): Promise<{ tag: string; assets: Map<string, { url: string; sha256: string }> }> {
  const r = await json<{
    draft?: boolean;
    prerelease?: boolean;
    tag_name: string;
    assets: { name: string; browser_download_url: string; digest?: string | null }[];
  }>(`${GITHUB}/${repo}/releases/latest`, { headers });
  if (r.draft || r.prerelease) throw new Error("Not a stable release");
  const assets = new Map<string, { url: string; sha256: string }>();
  for (const a of r.assets) {
    const d = /^sha256:([0-9a-f]{64})$/.exec(a.digest ?? "");
    if (d?.[1]) assets.set(a.name, { url: a.browser_download_url, sha256: d[1] });
  }
  return { tag: r.tag_name, assets };
}

async function claude(): Promise<CliPin> {
  const base = "https://downloads.claude.ai/claude-code-releases";
  const version = await text(`${base}/stable`);
  if (!stableVersion(version)) throw new Error("Invalid Claude version");
  const manifest = await json<{ platforms: Record<string, { checksum: string }> }>(`${base}/${version}/manifest.json`);
  const builds: CliPin["builds"] = {};
  for (const platform of Object.keys(CLI_PINS.claude.builds) as PinPlatform[]) {
    const checksum = manifest.platforms[platform]?.checksum;
    if (!checksum) continue;
    const exe = platform.startsWith("win32") ? "claude.exe" : "claude";
    builds[platform] = {
      url: `${base}/${version}/${platform}/${exe}`,
      hash: sha256(checksum),
      archive: "file",
      executable: exe,
    };
  }
  return { version, builds };
}

/** Codex's packages per system (its Linux ones are musl builds, which run on any libc). */
const CODEX_TARGETS: Record<string, PinPlatform[]> = {
  "aarch64-apple-darwin": ["darwin-arm64"],
  "x86_64-apple-darwin": ["darwin-x64"],
  "x86_64-unknown-linux-musl": ["linux-x64", "linux-x64-musl"],
  "aarch64-unknown-linux-musl": ["linux-arm64", "linux-arm64-musl"],
  "x86_64-pc-windows-msvc": ["win32-x64"],
  "aarch64-pc-windows-msvc": ["win32-arm64"],
};

async function codex(headers?: Record<string, string>): Promise<CliPin> {
  const r = await release("openai/codex", headers);
  const version = r.tag.replace(/^rust-v/, "");
  const builds: CliPin["builds"] = {};
  for (const [target, platforms] of Object.entries(CODEX_TARGETS)) {
    const asset = r.assets.get(`codex-package-${target}.tar.gz`);
    if (!asset) continue;
    const exe = target.includes("windows") ? "bin/codex.exe" : "bin/codex";
    for (const p of platforms) {
      builds[p] = { url: asset.url, hash: sha256(asset.sha256), archive: "tar.gz", executable: exe };
    }
  }
  return { version, builds };
}

const OPENCODE_ASSETS: Record<PinPlatform, string> = {
  "darwin-arm64": "opencode-darwin-arm64.zip",
  "darwin-x64": "opencode-darwin-x64.zip",
  "linux-x64": "opencode-linux-x64.tar.gz",
  "linux-arm64": "opencode-linux-arm64.tar.gz",
  "linux-x64-musl": "opencode-linux-x64-musl.tar.gz",
  "linux-arm64-musl": "opencode-linux-arm64-musl.tar.gz",
  "win32-x64": "opencode-windows-x64.zip",
  "win32-arm64": "opencode-windows-arm64.zip",
};

async function opencode(headers?: Record<string, string>): Promise<CliPin> {
  const r = await release("anomalyco/opencode", headers);
  const builds: CliPin["builds"] = {};
  for (const [platform, name] of Object.entries(OPENCODE_ASSETS) as [PinPlatform, string][]) {
    const asset = r.assets.get(name);
    if (!asset) continue;
    builds[platform] = {
      url: asset.url,
      hash: sha256(asset.sha256),
      archive: name.endsWith(".zip") ? "zip" : "tar.gz",
      executable: platform.startsWith("win32") ? "opencode.exe" : "opencode",
    };
  }
  return { version: r.tag.replace(/^v/, ""), builds };
}

/** The Antigravity CLI: the manifest per platform its installers read (`install.sh`, `install.ps1`), with its sha512. */
const AGY_MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
async function antigravity(): Promise<CliPin> {
  const systems: [PinPlatform, string][] = [
    ["darwin-arm64", "darwin_arm64"],
    ["darwin-x64", "darwin_amd64"],
    ["linux-x64", "linux_amd64"],
    ["linux-arm64", "linux_arm64"],
    ["linux-x64-musl", "linux_amd64_musl"],
    ["linux-arm64-musl", "linux_arm64_musl"],
    ["win32-x64", "windows_amd64"],
    ["win32-arm64", "windows_arm64"],
  ];
  const builds: CliPin["builds"] = {};
  let version = "";
  for (const [platform, name] of systems) {
    const m = await json<{ version: string; url: string; sha512: string }>(`${AGY_MANIFESTS}/${name}.json`);
    if (version && m.version !== version) throw new Error(`antigravity: ${name} is at ${m.version}, others ${version}`);
    version = m.version;
    if (!m.url.startsWith("https://") || !/^[0-9a-f]{128}$/i.test(m.sha512)) throw new Error(`antigravity: ${name}`);
    const exe = platform.startsWith("win32");
    builds[platform] = {
      url: m.url,
      hash: { algorithm: "sha512", value: m.sha512.toLowerCase() },
      archive: exe ? "file" : "tar.gz",
      executable: exe ? "agy.exe" : "antigravity",
    };
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`antigravity: unexpected version "${version}"`);
  return { version, builds };
}

async function grok(active: ReadonlySet<PinPlatform>, previous: CliPin): Promise<CliPin> {
  const version = (await text("https://x.ai/cli/stable")).split("\n")[0]?.trim() ?? "";
  if (!stableVersion(version)) throw new Error(`grok: unexpected version "${version}"`);
  if (!cliVersionAtLeast(version, previous.version)) return previous;
  const builds: CliPin["builds"] = {};
  const systems: [PinPlatform, string, string][] = [
    ["darwin-arm64", "macos-aarch64", "grok"],
    ["darwin-x64", "macos-x86_64", "grok"],
    ["linux-x64", "linux-x86_64", "grok"],
    ["linux-arm64", "linux-aarch64", "grok"],
    ["win32-x64", "windows-x86_64.exe", "grok.exe"],
    ["win32-arm64", "windows-aarch64.exe", "grok.exe"],
  ];
  for (const [platform, name, exe] of systems) {
    if (!active.has(platform)) continue;
    if (previous.version === version && previous.builds[platform]) {
      builds[platform] = previous.builds[platform];
      continue;
    }
    const url = `https://x.ai/cli/grok-${version}-${name}`;
    builds[platform] = { url, hash: sha256(await sha256Of(url, platform)), archive: "file", executable: exe };
  }
  return { version, builds };
}

export async function stablePin(
  cli: LiveCli,
  active: ReadonlySet<PinPlatform>,
  previous = CLI_PINS[cli],
  headers?: Record<string, string>,
): Promise<CliPin> {
  const next = await {
    claude,
    antigravity,
    grok: () => grok(active, previous),
    codex: () => codex(headers),
    opencode: () => opencode(headers),
  }[cli]();
  const pin = verifiedPin(cli, next);
  return cliVersionAtLeast(pin.version, previous.version) ? pin : previous;
}
