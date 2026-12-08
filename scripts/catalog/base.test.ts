import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { earlier, type GhResult, type Io, type MainRun, PATIENCE, pickBase, resolve, Unanswered } from "./base";
import { suiteOf } from "./suites";

const run = (headSha: string, status = "completed", conclusion: string | null = "success"): MainRun => ({
  databaseId: headSha.charCodeAt(0),
  headSha,
  status,
  conclusion,
});
// main: a, then b, then c (newest). The lists are newest first, as `gh run list` gives them.
const ancestorsOf =
  (...shas: string[]) =>
  (sha: string) =>
    shas.includes(sha);

test("a pull request on b compares with b's run, not with c's that main got later", () => {
  expect(pickBase([run("c"), run("b"), run("a")], ancestorsOf("a", "b"))).toMatchObject({ headSha: "b" });
});

test("while the run of the commit it sits on is still picturing, it waits instead of taking the one before", () => {
  expect(pickBase([run("b", "in_progress", null), run("a")], ancestorsOf("a", "b"))).toBe("wait");
});

test("a failed run is passed over for the last one that worked", () => {
  expect(pickBase([run("b", "completed", "failure"), run("a")], ancestorsOf("a", "b"))).toMatchObject({ headSha: "a" });
});

test("a commit that touched no picture has no run of its own: the nearest ancestor's is taken", () => {
  expect(pickBase([run("a")], ancestorsOf("a", "b"))).toMatchObject({ headSha: "a" });
});

test("no ancestor with a run that worked gives none", () => {
  expect(pickBase([run("c"), run("b", "completed", "cancelled")], ancestorsOf("a", "b"))).toBeNull();
});

test("the run that asks is never its own base, even when it pictures an ancestor", () => {
  const self = run("b", "in_progress", null);
  expect(pickBase([self, run("a")], ancestorsOf("a", "b"), self.databaseId)).toMatchObject({ headSha: "a" });
});

test("a newer run still going on a commit the target doesn't descend from is no reason to wait", () => {
  expect(pickBase([run("c", "in_progress", null), run("b"), run("a")], ancestorsOf("a", "b"))).toMatchObject({
    headSha: "b",
  });
});

test("the runs before the base that worked, of commits the target descends from, newest first, at most as many as asked", () => {
  const runs = ["g", "f", "e", "d", "c", "b", "a"].map((sha) =>
    run(sha, "completed", sha === "d" ? "failure" : "success"),
  );
  const all = ancestorsOf("a", "b", "c", "d", "e", "f");
  expect(earlier(runs, all, runs[1] as MainRun).map((r) => r.headSha)).toEqual(["e", "c", "b", "a"]);
  expect(earlier(runs, all, runs[1] as MainRun, 3).map((r) => r.headSha)).toEqual(["e", "c", "b"]);
  expect(earlier(runs, ancestorsOf("a", "b"), runs[4] as MainRun).map((r) => r.headSha)).toEqual(["b", "a"]);
  expect(earlier(runs, all, runs[6] as MainRun)).toEqual([]);
});

const dir = mkdtempSync(join(tmpdir(), "catalog-base-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A `picture-manifest` artifact's zip, as GitHub serves it. */
function zipOf(name: string) {
  const from = join(dir, `zip-${name}`);
  mkdirSync(from, { recursive: true });
  writeFileSync(join(from, "manifest.json"), JSON.stringify({ run: name }));
  writeFileSync(join(from, "coverage.json"), "{}");
  const zip = join(dir, `${name}.zip`);
  expect(spawnSync("zip", ["-q", zip, "manifest.json", "coverage.json"], { cwd: from }).status).toBe(0);
  return readFileSync(zip);
}

const LIMITED = "gh: API rate limit exceeded for installation ID 1. (HTTP 403)";
const SECONDARY_LIMIT = "gh: You have exceeded a secondary rate limit. Please wait a few minutes. (HTTP 403)";
const ok = (out: string | Buffer): GhResult => ({ status: 0, stdout: Buffer.from(out), stderr: "" });
const failed = (stderr: string): GhResult => ({ status: 1, stdout: Buffer.alloc(0), stderr });

/**
 * A stand-in for `gh` over a main whose commits are `history` (oldest first), with a Catalog run for each commit in
 * `runs` (newest first, as GitHub lists them). `fail` answers first when it returns something: a limit, a 502.
 */
function world(opts: {
  history: string[];
  target: string;
  runs: MainRun[];
  gone?: number[];
  reset?: number;
  fail?: (args: string[], asked: string[]) => GhResult | undefined;
}) {
  const asked: string[] = [];
  const slept: number[] = [];
  const lines: string[] = [];
  let clock = Date.UTC(2026, 11, 6, 21, 0);
  const runs = opts.runs.map((r) => ({ ...r }));
  const at = (sha: string) => opts.history.indexOf(sha);
  const gh = (args: string[]): GhResult => {
    const path = args[1] ?? "";
    if (path === "rate_limit") return ok(`${opts.reset ? 0 : 4000} ${opts.reset ?? 0}`);
    asked.push(path);
    const failure = opts.fail?.(args, asked);
    if (failure) return failure;
    if (/\/workflows\/\w+\.yml\/runs\?/.test(path)) return ok(JSON.stringify(runs));
    const compare = /compare\/(\w+)\.\.\.(\w+)\?per_page=100&page=(\d+)/.exec(path);
    if (compare) {
      const [, from = "", to = "", page = "1"] = compare;
      if (at(from) < 0 || at(to) < 0) return failed("gh: Not Found (HTTP 404)");
      const ahead = opts.history.slice(at(from) + 1, at(to) + 1);
      const status = at(from) === at(to) ? "identical" : at(from) < at(to) ? "ahead" : "behind";
      const commits = ahead.slice((Number(page) - 1) * 100, Number(page) * 100);
      return ok(JSON.stringify({ status, ahead_by: ahead.length, commits }));
    }
    const artifacts = /actions\/runs\/(\d+)\/artifacts/.exec(path);
    if (artifacts) return ok(opts.gone?.includes(Number(artifacts[1])) ? "" : `9${artifacts[1]}`);
    const zip = /actions\/artifacts\/9(\d+)\/zip/.exec(path);
    if (zip) return ok(zipOf(zip[1] as string));
    const run = /actions\/runs\/(\d+)$/.exec(path);
    if (run) {
      const r = runs.find((x) => x.databaseId === Number(run[1]));
      if (r) Object.assign(r, { status: "completed", conclusion: "success" });
      return ok(JSON.stringify({ status: r?.status, conclusion: r?.conclusion }));
    }
    return failed(`gh: no route ${path} (HTTP 404)`);
  };
  const io: Io = {
    gh,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    now: () => clock,
    log: (line) => lines.push(line),
  };
  return { io, asked, slept, lines, runs };
}

/** Main's commits c00 … c39, oldest first; a run for each, newest first. */
const history = Array.from({ length: 40 }, (_, i) => `c${String(i).padStart(2, "0")}`);
const mainRuns = history
  .map((headSha, i) => ({ databaseId: 1000 + i, headSha, status: "completed", conclusion: "success" }))
  .reverse();
const options = (name: string, over: Partial<Parameters<typeof resolve>[0]> = {}) => {
  const out = join(dir, name);
  return { repo: "acme/app", target: "c37", out, wait: 600, ...over };
};

describe("resolving main's runs", () => {
  test("one compare answers for every run it needs: the base, ten earlier ones, and two newer ones skipped", async () => {
    const w = world({ history, target: "c37", runs: mainRuns });
    const o = options("plain");
    expect(await resolve(o, w.io)).toEqual([1037, 1036, 1035, 1034, 1033, 1032, 1031, 1030, 1029, 1028, 1027]);
    expect(w.asked.filter((p) => p.includes("/compare/"))).toEqual([
      "repos/acme/app/compare/c24...c37?per_page=100&page=1",
    ]);
    expect(JSON.parse(readFileSync(join(o.out, "manifest.json"), "utf8"))).toEqual({ run: "1037" });
    expect(existsSync(join(o.out, "seen", "1027", "manifest.json"))).toBe(true);
    // The list, one compare, and two calls for each of eleven lists.
    expect(w.lines.at(-1)).toBe("Asked GitHub's API 24 times.");
  });

  test("a cached list is taken from the cache, and the cache keeps only the runs used", async () => {
    const cache = join(dir, "cache");
    mkdirSync(join(cache, "1037"), { recursive: true });
    writeFileSync(join(cache, "1037", "manifest.json"), '{"run":"cached"}');
    mkdirSync(join(cache, "5"), { recursive: true });
    const first = world({ history, target: "c37", runs: mainRuns });
    const o = options("cached", { cache });
    await resolve(o, first.io);
    expect(first.asked.some((p) => p.includes("/runs/1037/"))).toBe(false);
    expect(JSON.parse(readFileSync(join(o.out, "manifest.json"), "utf8"))).toEqual({ run: "cached" });
    expect(existsSync(join(cache, "5"))).toBe(false);
    const again = world({ history, target: "c37", runs: mainRuns });
    await resolve(options("cached-again", { cache }), again.io);
    expect(again.lines.at(-1)).toBe("Asked GitHub's API 2 times.");
  });

  test("a limit that resets in two minutes is waited for, then GitHub's answer is used", async () => {
    const w = world({
      history,
      target: "c37",
      runs: mainRuns,
      reset: Date.UTC(2026, 11, 6, 21, 2) / 1000,
      fail: (_, asked) => (asked.length === 1 ? failed(LIMITED) : undefined),
    });
    expect((await resolve(options("limited-once"), w.io))[0]).toBe(1037);
    expect(w.slept).toEqual([125_000]);
    expect(w.lines[0]).toBe("GitHub did not answer (HTTP 403, a limit): asking again in 125 s.");
  });

  test("a limit used up for longer than it waits: one sentence that says until when", async () => {
    const w = world({
      history,
      target: "c37",
      runs: mainRuns,
      reset: Date.UTC(2026, 11, 6, 21, 40) / 1000,
      fail: () => failed(LIMITED),
    });
    const error = await resolve(options("limited"), w.io).catch((e) => e);
    expect(error).toBeInstanceOf(Unanswered);
    expect(error.message).toBe(
      "Could not ask GitHub for main's pictures: its hourly limit for this repository's workflows is used up until 21:40 UTC. Re-run this job after that.",
    );
    expect(w.slept).toEqual([]);
  });

  test("a 502 is asked again after a pause; a 502 to the end is no answer", async () => {
    const twice = world({
      history,
      target: "c37",
      runs: mainRuns,
      fail: (_, asked) => (asked.length <= 2 ? failed("gh: Bad Gateway (HTTP 502)") : undefined),
    });
    expect((await resolve(options("502-twice"), twice.io))[0]).toBe(1037);
    expect(twice.slept).toEqual([10_000, 30_000]);

    const always = world({ history, target: "c37", runs: mainRuns, fail: () => failed("gh: Bad Gateway (HTTP 502)") });
    const error = await resolve(options("502"), always.io).catch((e) => e);
    expect(error.message).toBe(
      "Could not ask GitHub for main's pictures: it did not answer (HTTP 502). Re-run this job.",
    );
    expect(always.slept).toEqual([10_000, 30_000, 90_000]);
  });

  test("a secondary limit (no reset time) is asked again after a minute, not read as GitHub's answer", async () => {
    const w = world({
      history,
      target: "c37",
      runs: mainRuns,
      fail: (_, asked) => (asked.length === 1 ? failed(SECONDARY_LIMIT) : undefined),
    });
    expect((await resolve(options("secondary-once"), w.io))[0]).toBe(1037);
    expect(w.slept).toEqual([60_000]);
  });

  test("a secondary limit to the end: one sentence, after waiting no longer than the patience in all", async () => {
    const w = world({
      history,
      target: "c37",
      runs: mainRuns,
      // Answers in the end, so that a wait with no cap ends too, and fails this test instead of hanging it.
      fail: (_, asked) => (asked.length <= 30 ? failed(SECONDARY_LIMIT) : undefined),
    });
    const error = await resolve(options("secondary"), w.io).catch((e) => e);
    expect(error).toBeInstanceOf(Unanswered);
    expect(error.message).toBe(
      "Could not ask GitHub for main's pictures: it kept refusing calls that came too fast. Re-run this job in a few minutes.",
    );
    expect(w.slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(PATIENCE);
  });

  test("a 403 that is no limit is no answer, and is not asked again", async () => {
    const w = world({
      history,
      target: "c37",
      runs: mainRuns,
      fail: () => failed("gh: Resource not accessible by integration (HTTP 403)"),
    });
    const error = await resolve(options("forbidden"), w.io).catch((e) => e);
    expect(error).toBeInstanceOf(Unanswered);
    expect(error.message).toBe(
      "Could not ask GitHub for main's pictures: it refused (gh: Resource not accessible by integration (HTTP 403)). Re-run this job.",
    );
    expect(w.asked).toHaveLength(1);
    expect(w.slept).toEqual([]);
  });

  test("a commit GitHub doesn't know (404) is no ancestor: its run is passed over", async () => {
    const lost = (databaseId: number, headSha: string) => ({
      databaseId,
      headSha,
      status: "completed",
      conclusion: "success",
    });
    const runs = [lost(2001, "x1"), ...mainRuns.slice(2, 4), lost(2000, "x0")];
    const w = world({ history, target: "c37", runs });
    expect(await resolve(options("lost"), w.io)).toEqual([1037, 1036]);
    expect(w.asked).toContain("repos/acme/app/compare/x1...c37?per_page=100&page=1");
  });

  test("a cached folder without its list is downloaded again", async () => {
    const cache = join(dir, "cache-without-list");
    mkdirSync(join(cache, "1037"), { recursive: true });
    const w = world({ history, target: "c37", runs: mainRuns });
    const o = options("cache-empty", { cache });
    await resolve(o, w.io);
    expect(w.asked).toContain("repos/acme/app/actions/runs/1037/artifacts?name=picture-manifest");
    expect(JSON.parse(readFileSync(join(o.out, "manifest.json"), "utf8"))).toEqual({ run: "1037" });
    expect(existsSync(join(cache, "1037", "manifest.json"))).toBe(true);
  });

  test("the phone suite asks for its own workflow's runs and its own manifest", async () => {
    const w = world({ history, target: "c37", runs: mainRuns });
    const o = options("phone", { suite: suiteOf("phone") });
    expect((await resolve(o, w.io))[0]).toBe(1037);
    expect(w.asked[0]).toStartWith("repos/acme/app/actions/workflows/phone.yml/runs?");
    expect(w.asked).toContain("repos/acme/app/actions/runs/1037/artifacts?name=phone-picture-manifest");
    expect(w.asked.some((p) => p.includes("catalog.yml") || p.endsWith("name=picture-manifest"))).toBe(false);
  });

  test("GitHub answered that main has no run: none, and no other call", async () => {
    const w = world({ history, target: "c37", runs: [] });
    expect(await resolve(options("no-runs"), w.io)).toEqual([]);
    expect(w.lines).toContain("No pictures from main to compare with yet: every picture counts as added.");
    expect(w.asked).toHaveLength(1);
  });

  test("an earlier run whose list is gone is skipped and said; a list that can't be fetched fails the whole", async () => {
    const gone = world({ history, target: "c37", runs: mainRuns, gone: [1030] });
    const runs = await resolve(options("gone"), gone.io);
    expect(runs).not.toContain(1030);
    expect(runs).toHaveLength(10);
    expect(gone.lines).toContain("Looks main drew before, from 9 earlier runs; 1 more no longer have their list");

    const broken = world({
      history,
      target: "c37",
      runs: mainRuns,
      fail: (args) => (args[1]?.endsWith("/artifacts/91030/zip") ? failed("gh: Server Error (HTTP 500)") : undefined),
    });
    const error = await resolve(options("broken"), broken.io).catch((e) => e);
    expect(error).toBeInstanceOf(Unanswered);
    expect(error.message).toContain("it did not answer (HTTP 500)");
  });

  test("main's run still picturing is waited for, one call a minute", async () => {
    const runs = mainRuns.map((r) => (r.headSha === "c37" ? { ...r, status: "in_progress", conclusion: null } : r));
    const w = world({ history, target: "c37", runs });
    expect((await resolve(options("waiting"), w.io))[0]).toBe(1037);
    expect(w.slept).toEqual([60_000]);
    expect(w.asked.filter((p) => p.endsWith("/runs/1037"))).toHaveLength(1);
  });
});

/** base.ts as the workflow runs it, with `gh` a shell script. */
function command(name: string, gh: string) {
  const bin = join(dir, `bin-${name}`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${gh}`);
  chmodSync(join(bin, "gh"), 0o755);
  const out = join(dir, `command-${name}`);
  const run = spawnSync("bun", [join(import.meta.dir, "base.ts"), "--target", "a".repeat(40), "--out", out], {
    cwd: dir,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "acme/app", GITHUB_RUN_ID: "" },
    encoding: "utf8",
  });
  return { run, out };
}

test("the command: GitHub's limit to the end is one sentence and exit 1, with no runs.txt", () => {
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const { run, out } = command(
    "limited",
    `if [ "$2" = rate_limit ]; then echo "0 ${reset}"; exit 0; fi\necho "${LIMITED}" >&2\nexit 1\n`,
  );
  expect(run.status).toBe(1);
  const until = new Date(reset * 1000).toISOString().slice(11, 16);
  expect(run.stdout.trim().split("\n").at(-1)).toBe(
    `Could not ask GitHub for main's pictures: its hourly limit for this repository's workflows is used up until ${until} UTC. Re-run this job after that.`,
  );
  expect(existsSync(join(out, "runs.txt"))).toBe(false);
});

test("the command: any other failure also ends on a sentence of its own, not on the count of calls", () => {
  const { run, out } = command("crash", "echo 'not json'\n");
  expect(run.status).toBe(1);
  expect(run.stdout.trim().split("\n").at(-1)).toMatch(/^Could not find main's pictures: .+\. Re-run this job\.$/);
  expect(existsSync(join(out, "runs.txt"))).toBe(false);
});
