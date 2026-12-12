#!/usr/bin/env bun
/**
 * Rewrites the coding CLIs' pins (`packages/providers/src/cli-pins.ts`, ADR 0228 §6) from each vendor's latest stable
 * release: the version, and each system's build with its hash. The vendor's own hash where it publishes one (Claude
 * Code's manifest, Codex's, OpenCode's and MinGit's release assets, the Antigravity CLI's manifests per platform, the
 * ones its installers read, the Devin CLI's manifest); otherwise the build is downloaded and hashed here (Cursor's, Grok Build's). Prints what
 * changed; with nothing new it leaves the file as it is. The `cli-pins` workflow runs it daily and opens a pull
 * request with the change, never merged by itself.
 *
 *   bun scripts/cli-pins.ts            rewrite the file
 *   bun scripts/cli-pins.ts --check    say what is new, change nothing (exit 1 when something is)
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CLI_PINS,
  type CliBuild,
  type CliPin,
  PIN_PLATFORMS,
  type PinCli,
  type PinPlatform,
} from "../packages/providers/src/cli-pins";

import { release, stablePin } from "../packages/providers/src/cli-releases";

const FILE = path.join(import.meta.dir, "../packages/providers/src/cli-pins.ts");
const headers = (): Record<string, string> =>
  process.env.GITHUB_TOKEN
    ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" }
    : { accept: "application/vnd.github+json" };

async function text(url: string): Promise<string> {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.text()).trim();
}

async function json<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000), ...init });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** A build downloaded and hashed here (sha256), streamed: nothing is kept. */
async function sha256Of(url: string): Promise<string> {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const hash = createHash("sha256");
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) hash.update(chunk);
  return hash.digest("hex");
}

const sha256 = (value: string) => ({ algorithm: "sha256" as const, value });

async function cursor(): Promise<CliPin> {
  const script = await text("https://cursor.com/install");
  const version = /downloads\.cursor\.com\/lab\/([\w.-]+)\//.exec(script)?.[1];
  if (!version) throw new Error("cursor: no version in its installer");
  if (version === CLI_PINS.cursor.version) return CLI_PINS.cursor;
  const builds: CliPin["builds"] = {};
  const systems: [PinPlatform, string][] = [
    ["darwin-arm64", "darwin/arm64"],
    ["darwin-x64", "darwin/x64"],
    ["linux-x64", "linux/x64"],
    ["linux-arm64", "linux/arm64"],
  ];
  for (const [platform, where] of systems) {
    const url = `https://downloads.cursor.com/lab/${version}/${where}/agent-cli-package.tar.gz`;
    builds[platform] = {
      url,
      hash: sha256(await sha256Of(url)),
      archive: "tar.gz",
      strip: 1,
      executable: "cursor-agent",
    };
  }
  // Windows: its PowerShell installer's package (cursor.com/install?win32=true), Node and the CLI's `index.js`.
  for (const [platform, cpu] of [
    ["win32-x64", "x64"],
    ["win32-arm64", "arm64"],
  ] as [PinPlatform, string][]) {
    const url = `https://downloads.cursor.com/lab/${version}/windows/${cpu}/agent-cli-package.zip`;
    builds[platform] = {
      url,
      hash: sha256(await sha256Of(url)),
      archive: "zip",
      strip: 1,
      executable: "node.exe",
      launch: ["index.js"],
    };
  }
  return { version, builds };
}

/**
 * The Devin CLI: the manifest its installer reads (`cli.devin.ai/install.sh`), each platform's bundle with its sha256.
 * No Windows build is pinned (ADR 0253).
 */
async function devin(): Promise<CliPin> {
  const m = await json<{ version: string; platforms: Record<string, { url: string; sha256: string }> }>(
    "https://static.devin.ai/cli/current/manifest.json",
  );
  if (!/^\d+\.\d+\.\d+$/.test(m.version)) throw new Error(`devin: unexpected version "${m.version}"`);
  const systems: [PinPlatform, string][] = [
    ["darwin-arm64", "aarch64-apple-darwin"],
    ["darwin-x64", "x86_64-apple-darwin"],
    ["linux-x64", "x86_64-unknown-linux"],
    ["linux-arm64", "aarch64-unknown-linux"],
    ["linux-x64-musl", "x86_64-unknown-linux-musl"],
    ["linux-arm64-musl", "aarch64-unknown-linux-musl"],
  ];
  const builds: CliPin["builds"] = {};
  for (const [platform, target] of systems) {
    const b = m.platforms[target];
    if (!b?.url.startsWith("https://") || !/^[0-9a-f]{64}$/i.test(b.sha256)) throw new Error(`devin: ${target}`);
    builds[platform] = { url: b.url, hash: sha256(b.sha256.toLowerCase()), archive: "tar.gz", executable: "bin/devin" };
  }
  return { version: m.version, builds };
}

/** Git for Windows' portable build (MinGit), Claude Code's shell on Windows: its release assets' sha256. */
async function git(): Promise<CliPin> {
  const r = await release("git-for-windows/git", headers());
  const version = /^v(\d+\.\d+\.\d+)\.windows\.\d+$/.exec(r.tag)?.[1];
  if (!version) throw new Error(`git: unexpected tag "${r.tag}"`);
  const builds: CliPin["builds"] = {};
  for (const [platform, name] of [
    ["win32-x64", `MinGit-${version}-64-bit.zip`],
    ["win32-arm64", `MinGit-${version}-arm64.zip`],
  ] as [PinPlatform, string][]) {
    const asset = r.assets.get(name);
    if (!asset) throw new Error(`git: no ${name}`);
    // MinGit ships GNU bash as `usr/bin/sh.exe` only.
    builds[platform] = {
      url: asset.url,
      hash: sha256(asset.sha256),
      archive: "zip",
      executable: "usr/bin/bash.exe",
      from: "usr/bin/sh.exe",
    };
  }
  return { version, builds };
}

/** One CLI's entry as the file writes it. */
function render(cli: PinCli, pin: CliPin): string {
  const build = (p: string, b: CliBuild) =>
    [
      `      ${JSON.stringify(p)}: {`,
      `        url: ${JSON.stringify(b.url)},`,
      `        hash: ${b.hash.algorithm}(${JSON.stringify(b.hash.value)}),`,
      `        archive: ${JSON.stringify(b.archive)},`,
      ...(b.strip ? [`        strip: ${b.strip},`] : []),
      `        executable: ${JSON.stringify(b.executable)},`,
      ...(b.launch?.length ? [`        launch: ${JSON.stringify(b.launch)},`] : []),
      ...(b.from ? [`        from: ${JSON.stringify(b.from)},`] : []),
      "      },",
    ].join("\n");
  const builds = Object.entries(pin.builds)
    .map(([p, b]) => build(p, b as CliBuild))
    .join("\n");
  return `  ${cli}: {\n    version: ${JSON.stringify(pin.version)},\n    builds: {\n${builds}\n    },\n  },`;
}

const FETCHERS: Record<PinCli, () => Promise<CliPin>> = {
  claude: () => stablePin("claude", new Set(PIN_PLATFORMS), CLI_PINS.claude, headers()),
  codex: () => stablePin("codex", new Set(PIN_PLATFORMS), CLI_PINS.codex, headers()),
  cursor,
  opencode: () => stablePin("opencode", new Set(PIN_PLATFORMS), CLI_PINS.opencode, headers()),
  grok: () => stablePin("grok", new Set(PIN_PLATFORMS), CLI_PINS.grok, headers()),
  antigravity: () => stablePin("antigravity", new Set(PIN_PLATFORMS), CLI_PINS.antigravity, headers()),
  devin,
  git,
};

const check = process.argv.includes("--check");
let source = readFileSync(FILE, "utf8");
const changed: string[] = [];
for (const [cli, fetchPin] of Object.entries(FETCHERS) as [PinCli, () => Promise<CliPin>][]) {
  let next: CliPin;
  try {
    next = await fetchPin();
  } catch (err) {
    console.error(`${cli}: kept ${CLI_PINS[cli].version} (${err instanceof Error ? err.message : String(err)})`);
    continue;
  }
  if (JSON.stringify(next) === JSON.stringify(CLI_PINS[cli])) continue;
  changed.push(`${cli} ${CLI_PINS[cli].version} → ${next.version}`);
  // Each entry starts at `  <cli>: {` and ends at the first `  },` at its own depth.
  const start = source.indexOf(`\n  ${cli}: {\n`);
  const end = source.indexOf("\n  },", start + 1);
  if (start < 0 || end < 0) throw new Error(`${cli}: its entry isn't where it should be`);
  source = `${source.slice(0, start + 1)}${render(cli, next)}${source.slice(end + "\n  },".length)}`;
}
// The address constants above the list stay as they were; the entries carry their own.
if (changed.length) {
  console.log(changed.join("\n"));
  if (check) process.exit(1);
  writeFileSync(FILE, source);
} else console.log("every pin is current");
