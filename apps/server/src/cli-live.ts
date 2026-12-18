import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "@agenteschat/config";
import type { AgentesModule } from "@agenteschat/modules";
import { CLI_PINS, type CliPin, type CliPins, type PinPlatform } from "@agenteschat/providers/cli-pins";
import { LIVE_CLIS, type LiveCli, stablePin, verifiedPin } from "@agenteschat/providers/cli-releases";
import { cliVersionAtLeast } from "@agenteschat/providers/plans";

interface Options {
  file: string;
  locks?: string;
  active: () => Set<PinPlatform>;
  publish: (pins: CliPins) => void;
  warn: (message: string) => void;
  fetchPin?: typeof stablePin;
}
type Cache = Partial<Record<LiveCli, CliPin[]>>;

/** A failed vendor leaves the last known build intact. Keep previous pins for explicit rollbacks. */
export class LivePins {
  private cache: Cache = {};
  private readonly locks: Map<string, string>;
  private running?: Promise<void>;
  private closed = false;
  constructor(private readonly opts: Options) {
    this.locks = new Map(opts.locks?.split(",").map((pair) => pair.split("=") as [string, string]));
  }
  async load() {
    try {
      const raw = JSON.parse(await readFile(this.opts.file, "utf8"));
      for (const cli of LIVE_CLIS) {
        if (!Array.isArray(raw?.[cli])) continue;
        for (const v of raw[cli].slice(0, 5)) {
          try {
            const pin = verifiedPin(cli, v);
            this.cache[cli] = [...(this.cache[cli] ?? []), pin];
          } catch {
            this.opts.warn(`Invalid cached ${cli} pin`);
          }
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.opts.warn("Cannot read CLI pin cache");
    }
    this.publish();
  }
  private select(cli: LiveCli) {
    const lock = this.locks.get(cli),
      base = CLI_PINS[cli];
    const pins = this.cache[cli] ?? [];
    if (lock)
      return { ...(lock === base.version ? base : (pins.find((p) => p.version === lock) ?? base)), exact: true };
    return pins.find((p) => p.version !== base.version && cliVersionAtLeast(p.version, base.version)) ?? base;
  }
  private publish() {
    if (this.closed) return;
    const pins = { ...CLI_PINS };
    for (const cli of LIVE_CLIS) pins[cli] = this.select(cli);
    this.opts.publish(pins);
  }
  stop() {
    this.closed = true;
  }
  refresh() {
    this.running ??= this.update().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private async update() {
    const active = this.opts.active();
    const next = { ...this.cache };
    for (const cli of LIVE_CLIS) {
      if (this.closed) return;
      if (this.locks.has(cli) || (cli === "grok" && !active.size)) continue;
      const previous = this.select(cli);
      try {
        const pin = verifiedPin(cli, await (this.opts.fetchPin ?? stablePin)(cli, active, previous));
        if (!cliVersionAtLeast(pin.version, previous.version)) continue;
        if (previous.version === pin.version) {
          // Identical version numbers never replace already verified bytes.
          if (cli !== "grok") continue;
          pin.builds = { ...pin.builds, ...previous.builds };
          if (Object.keys(pin.builds).length === Object.keys(previous.builds).length) continue;
        }
        next[cli] = [pin, ...(this.cache[cli] ?? []).filter((p) => p.version !== pin.version)].slice(0, 5);
      } catch {
        this.opts.warn(`Could not verify the stable ${cli} release. Keeping the last pin.`);
      }
    }
    if (this.closed || JSON.stringify(this.cache) === JSON.stringify(next)) return;
    const file = this.opts.file,
      tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      if (this.closed) return;
      await rename(tmp, file);
      this.cache = next;
      this.publish();
    } catch {
      this.opts.warn("Cannot persist CLI pin cache. Keeping the last pins.");
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
}

export async function startLivePins(
  config: Config,
  hub: {
    activeCliPlatforms: () => Set<PinPlatform>;
    publishCliPins: (pins: CliPins) => void;
    onCliPlatform: (cb: () => void) => void;
  },
  warn: Options["warn"],
) {
  const live = new LivePins({
    file: join(config.CLI_LIVE_DIR ?? join(homedir(), ".agentes-chat"), "cli-pins-live.json"),
    locks: config.CLI_VERSION_LOCKS,
    active: hub.activeCliPlatforms,
    publish: hub.publishCliPins,
    warn,
  });
  await live.load();
  let known = new Set<PinPlatform>();
  let checking = false,
    stopped = false;
  const check = () => {
    if (checking || stopped) return;
    checking = true;
    known = hub.activeCliPlatforms();
    void live
      .refresh()
      .finally(() => {
        checking = false;
        if (!stopped && [...hub.activeCliPlatforms()].some((p) => !known.has(p))) schedule();
      })
      .catch(() => warn("CLI release check failed"));
  };
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(check, 2000);
    timer.unref?.();
  };
  hub.onCliPlatform(() => {
    if ([...hub.activeCliPlatforms()].some((p) => !known.has(p))) schedule();
  });
  schedule();
  const interval = setInterval(check, config.CLI_LIVE_INTERVAL_MS);
  interval.unref?.();
  return () => {
    stopped = true;
    live.stop();
    clearTimeout(timer);
    clearInterval(interval);
    hub.onCliPlatform(() => {});
  };
}

/** Load pinned versions before a socket can connect and stop refreshing before draining active work. */
export function livePinsModule(hub: Parameters<typeof startLivePins>[1], warn: Options["warn"]): AgentesModule {
  let stop: (() => void) | undefined;
  return {
    name: "cli-live",
    async onStart({ config }) {
      if (stop || config.SERVER_ROLE === "worker" || config.NODE_ENV === "test" || config.CLI_LIVE_UPDATE !== "1")
        return;
      stop = await startLivePins(config, hub, warn);
    },
    onStop() {
      stop?.();
      stop = undefined;
    },
  };
}
