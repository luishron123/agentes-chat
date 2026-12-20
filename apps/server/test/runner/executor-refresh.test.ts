import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { cachedCodexVersion, cachedExecutors, codexCandidates, setCliPick } from "../../runner/executors";
import { removeDirs, tempDir } from "./helpers";

const absent = { status: null, stdout: "", error: Object.assign(new Error("not installed"), { code: "ENOENT" }) };

test("a pick during startup supersedes the version and model list in flight, coalescing a burst of changes", async () => {
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let current = "codex-cli 0.172.0";
  const latest = "codex-cli 0.177.4";
  const reports: string[] = [];
  const probes: string[] = [];
  const cache = cachedExecutors({
    now: () => 1,
    run: (command) => (command === "codex" ? { status: 0, stdout: current } : absent),
    codexSignIn: async (_file, version) => {
      probes.push(version);
      if (probes.length === 1) {
        started.resolve();
        await gate.promise;
      }
      return { loggedIn: true, models: [{ id: version === latest ? "gpt-6.3-astra" : "gpt-6.2-astra" }] };
    },
    onChange: (list) => reports.push(list.codex?.version ?? "none"),
  });
  const first = cache.ready();
  await started.promise;
  current = latest;
  const requested = [cache.fresh("picked"), cache.fresh("picked"), cache.fresh("picked")];
  expect(probes).toHaveLength(1);
  gate.resolve();
  const all = await Promise.all([first, ...requested]);
  expect(probes).toEqual(["codex-cli 0.172.0", latest]);
  expect(reports).toEqual([latest]);
  for (const result of all) expect(result.codex).toMatchObject({ version: latest, models: [{ id: "gpt-6.3-astra" }] });
  expect(cache().codex?.version).toBe(latest);
});

test("a pending manual check shares a new binary probe when a copy changes during the worker access check", async () => {
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const reports: string[] = [];
  const probed: string[] = [];
  let version = "codex-cli 0.170.0";
  const cache = cachedExecutors({
    run: (command) => (command === "codex" ? { status: 0, stdout: version } : absent),
    reach: async (found) => {
      probed.push(found.codex?.version ?? "none");
      if (probed.length === 1) {
        started.resolve();
        await gate.promise;
      }
      return found;
    },
    onChange: (found) => reports.push(found.codex?.version ?? "none"),
  });
  const first = cache.ready();
  await started.promise;
  const manual = cache.fresh();
  version = "codex-cli 0.177.3";
  const picked = cache.fresh("picked");
  const again = cache.fresh();
  gate.resolve();
  for (const result of await Promise.all([first, manual, picked, again])) expect(result.codex?.version).toBe(version);
  expect(probed).toEqual(["codex-cli 0.170.0", version]);
  expect(reports).toEqual([version]);
});

test.skipIf(process.platform === "win32")(
  "a managed Codex rollback lists and runs the selected copy instead of a newer binary on PATH",
  async () => {
    const home = tempDir("runner-copy-");
    const pinned = path.join(home, "codex-previous");
    const installed = path.join(home, "codex");
    const run = (file: string) => ({ status: 0, stdout: file === pinned ? "codex-cli 0.177.3" : "codex-cli 0.177.4" });
    try {
      for (const file of [pinned, installed]) writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 });
      const bins = () => codexCandidates(home, "linux");
      const version = cachedCodexVersion(run, () => 1, bins);
      expect(await version()).toBe("codex-cli 0.177.4");
      setCliPick("codex", pinned);
      expect(await version()).toBe("codex-cli 0.177.3");
      expect(bins()).toEqual([pinned]);
      setCliPick("codex", undefined);
      expect(await version()).toBe("codex-cli 0.177.4");
    } finally {
      setCliPick("codex", undefined);
      removeDirs([home]);
    }
  },
);
