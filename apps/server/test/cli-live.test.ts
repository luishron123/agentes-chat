import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_PINS, type CliPins, ownCopyServes, type PinPlatform } from "@agenteschat/providers/cli-pins";
import { LIVE_CLIS, type LiveCli, verifiedPin } from "@agenteschat/providers/cli-releases";
import { LivePins } from "../src/cli-live";

function candidate(cli: LiveCli, version = "9.0.0") {
  const base = CLI_PINS[cli];
  const pin = structuredClone(base);
  pin.version = version;
  for (const b of Object.values(pin.builds)) b.url = b.url.replace(base.version, version);
  return pin;
}
test("the five vendor layouts reject preview versions, redirects to other origins, wrong digests and programs", () => {
  for (const cli of LIVE_CLIS) {
    expect(verifiedPin(cli, CLI_PINS[cli])).toEqual(CLI_PINS[cli]);
    for (const version of ["3.0.0-rc.1", "0.1.02", "1.0.0+local", "x"])
      expect(() => verifiedPin(cli, candidate(cli, version))).toThrow();
    for (const url of ["http://example.com", "https://example.com"]) {
      const pin = candidate(cli);
      for (const build of Object.values(pin.builds)) build.url = url;
      expect(() => verifiedPin(cli, pin)).toThrow();
    }
    const invalid = candidate(cli);
    for (const build of Object.values(invalid.builds)) build.hash.value = "bad";
    expect(() => verifiedPin(cli, invalid)).toThrow();
    const changed = candidate(cli);
    for (const build of Object.values(changed.builds)) build.executable = "another";
    expect(() => verifiedPin(cli, changed)).toThrow();
  }
});
test("single flight, active Grok platforms, last good release, disk recovery and exact rollback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-live-"));
  try {
    const file = join(dir, "cli-pins-live.json");
    let pins: CliPins = CLI_PINS;
    const platforms = new Set<PinPlatform>();
    const calls: string[] = [];
    const opts = {
      file,
      active: () => platforms,
      publish: (p: CliPins) => {
        pins = p;
      },
      warn: () => {},
      fetchPin: async (cli: LiveCli, active: ReadonlySet<PinPlatform>) => {
        calls.push(cli);
        const pin = candidate(cli);
        if (cli === "claude") return candidate(cli, "1.0.0");
        if (cli === "codex") throw new Error("offline");
        if (cli === "grok")
          for (const p of Object.keys(pin.builds) as PinPlatform[]) if (!active.has(p)) delete pin.builds[p];
        return pin;
      },
    };
    const live = new LivePins(opts);
    await Promise.all([live.refresh(), live.refresh()]);
    expect(calls).toEqual(["claude", "codex", "opencode", "antigravity"]);
    expect(pins.claude).toEqual(CLI_PINS.claude);
    expect(pins.codex).toEqual(CLI_PINS.codex);
    expect(pins.antigravity.version).toBe("9.0.0");
    platforms.add("linux-arm64");
    await live.refresh();
    expect(Object.keys(pins.grok.builds)).toEqual(["linux-arm64"]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = new LivePins({ ...opts, locks: "grok=base,opencode=9.0.0" });
    await again.load();
    expect(pins.grok.version).toBe(CLI_PINS.grok.version);
    expect(ownCopyServes(pins.grok, "10.0.0")).toBe(false);
    expect(pins.opencode.version).toBe("9.0.0");
    writeFileSync(file, '{"partial"');
    await new LivePins(opts).load();
    expect(pins).toEqual(CLI_PINS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
