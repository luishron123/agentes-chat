/**
 * A pull request's pictures result, worked out by main's code: run by `.github/workflows/catalog-report.yml`, which
 * GitHub only ever runs from the default branch, so a pull request can't change what it says. Everything that comes
 * from the pull request is data: the `picture-manifest` its Catalog run uploaded (only `manifest.json`, read from the
 * zip without extracting it, checked for size and shape and built again), its description and its changed files (read
 * through the API). Main's pictures come from base.ts, the comparison from compare.ts. The run's own `diff.json` and
 * `summary.md` are not read.
 *
 *   bun scripts/catalog/from-main.ts --out <dir> [--cache <dir>]
 *
 * After a Catalog run (`workflow_run`) it reports that run; after an edit of a pull request's description
 * (`pull_request_target`) it reports the last finished Catalog run of the pull request's head commit, with no new
 * pictures. It writes the commit status `Pictures (from main)` and the job summary, which also says whether the status
 * `Pictures` agrees. When GitHub did not give main's pictures, the status says the run was not compared, and is no
 * success. `--cache` is base.ts's: main's lists kept from earlier runs. Needs GITHUB_EVENT_NAME, GITHUB_EVENT_PATH,
 * GITHUB_TOKEN and GITHUB_REPOSITORY (and `gh` and `unzip`).
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Manifest, Shot } from "./capture";
import { compare, incomparable, summary } from "./compare";
import { editMatters, parseIntent } from "./intent";
import { github, statusOfDiff } from "./report";

export const CONTEXT = "Pictures (from main)";
/** The only workflow whose runs are reported: `workflow_run` matches workflows by name, which any pull request can take. */
export const CATALOG = ".github/workflows/catalog.yml";

type Status = { state: string; description: string };
export type Get = (path: string) => Promise<unknown>;
export type Pull = {
  number: number;
  state: string;
  body: string | null;
  head: { sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
};
export type CatalogRun = {
  id: number;
  event: string;
  path: string;
  head_sha: string;
  head_branch: string;
  head_repository: { full_name: string; owner: { login: string } } | null;
};

/**
 * The open pull requests a run of catalog.yml pictured: their head is the run's commit, from the run's repository, into
 * this one's default branch (`main`), which is what Catalog compares with. Found by branch, because for a fork's run
 * GitHub lists no pull request on the run.
 */
export const pullsOfRun = (run: CatalogRun, pulls: Pull[], repo: string, main: string) =>
  run.path !== CATALOG || !run.head_repository
    ? []
    : pulls.filter(
        (p) =>
          p.state === "open" &&
          p.head.sha === run.head_sha &&
          p.head.repo?.full_name === run.head_repository?.full_name &&
          p.base.repo.full_name === repo &&
          p.base.ref === main,
      );

/** The runs an edit may recompute from, newest first: catalog.yml's, of this pull request's head and repository. */
export const runsForEdit = (runs: CatalogRun[], pr: Pull) =>
  runs.filter(
    (r) =>
      r.path === CATALOG &&
      r.head_sha === pr.head.sha &&
      !!pr.head.repo &&
      r.head_repository?.full_name === pr.head.repo.full_name,
  );

/** Whether a pull request touches the shared components, from its changed paths (a rename's old path included). */
export const touchesKit = (paths: string[]) => paths.some((p) => /^packages\/(ui\/src|tokens)\//.test(p));

/**
 * The kit flag from the pull request's changed files, a rename's old path included. The API lists at most 3,000
 * files: a pull request with more counts as touching the kit, so that a person looks.
 */
export async function kitOf(get: Get, repo: string, pr: number) {
  const paths: string[] = [];
  for (let page = 1; page <= 30; page++) {
    const files = (await get(`/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`)) as {
      filename: string;
      previous_filename?: string;
    }[];
    paths.push(...files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]));
    if (files.length < 100) return touchesKit(paths);
  }
  return true;
}

/**
 * The commit the run's pictures sit on, when the manifest's commit is GitHub's test merge of this head (its second
 * parent) into another commit (its first parent): what main's pictures are compared with. Null for anything else.
 */
export function mergeParent(commit: { parents: { sha: string }[] } | null, head: string) {
  const [first, second, ...more] = commit?.parents ?? [];
  return first && second?.sha === head && !more.length ? first.sha : null;
}

/**
 * The commit main's pictures are taken from: the test merge's first parent when it is on the base branch, else the
 * merge base of the base branch and the head.
 */
export async function targetOf(get: Get, repo: string, commit: string, pr: Pull) {
  const merge = (await get(`/repos/${repo}/commits/${commit}`).catch(() => null)) as {
    parents: { sha: string }[];
  } | null;
  const parent = mergeParent(merge, pr.head.sha);
  const compared = (from: string, to: string) =>
    get(`/repos/${repo}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}`) as Promise<{
      status: string;
      merge_base_commit: { sha: string };
    }>;
  // `ahead` or `identical`: the base branch is at or past the parent, so the parent is on it.
  if (parent && ["ahead", "identical"].includes((await compared(parent, pr.base.ref)).status)) return parent;
  return (await compared(pr.base.ref, pr.head.sha)).merge_base_commit.sha;
}

/** What the status `Pictures`, written by the pull request's own run, says against main's code. */
export function agreement(mine: Status, theirs: Status | null) {
  if (!theirs) return 'The status "Pictures" is not on this commit, so there is nothing to compare with.';
  if (theirs.state === mine.state && theirs.description === mine.description)
    return 'Agrees with the status "Pictures".';
  return `Disagrees with the status "Pictures": that says "${theirs.description}" (${theirs.state}), main's code says "${mine.description}" (${mine.state}).`;
}

/** The largest `manifest.json` read: a run of every story is about 1.2 MB. */
export const MAX_BYTES = 32 * 1024 * 1024;

/**
 * The artifact's `manifest.json`, read as JSON from its zip: `unzip -p` streams that one entry and extracts nothing to
 * disk, and is stopped past `max` bytes. Throws when the zip has no such entry or it is larger.
 */
export function readManifest(zip: string, max = MAX_BYTES): unknown {
  const entry = spawnSync("unzip", ["-p", zip, "manifest.json"], { maxBuffer: max });
  if (entry.error || entry.status !== 0) {
    throw new Error(`The run's manifest: manifest.json is not in the zip, or is more than ${max} bytes`);
  }
  return JSON.parse(entry.stdout.toString("utf8"));
}

const fail = (what: string, want: string): never => {
  throw new Error(`The run's manifest: ${what} is not ${want}`);
};
const object = (v: unknown, what: string) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(what, "an object");
const list = (v: unknown, what: string, max: number) =>
  Array.isArray(v) && v.length <= max ? v : fail(what, `a list of at most ${max}`);
/**
 * A text of at most `max` characters with no control character: these are printed in the job summary and the log, where
 * a line break would let a title write a line of its own. An error may have lines (only its first is printed).
 */
const text = (v: unknown, what: string, max = 500, lines = false) =>
  typeof v === "string" && v.length <= max && !/\p{Cc}/u.test(lines ? v.replace(/[\n\t]/g, "") : v)
    ? v
    : fail(what, `a text of at most ${max} characters and no control character`);
const matching = (v: unknown, what: string, pattern: RegExp) =>
  typeof v === "string" && pattern.test(v) ? v : fail(what, `${pattern}`);
const size = (v: unknown, what: string) =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000 ? (v as number) : fail(what, "a size");

function shot(v: unknown, what: string): Shot {
  const o = object(v, what);
  if (o.unstable === true) return { unstable: true, ...(o.flat === true ? { flat: true as const } : {}) };
  if ("error" in o) return { error: text(o.error, `${what}.error`, 5000, true) };
  return {
    hash: matching(o.hash, `${what}.hash`, /^[0-9a-f]{64}$/),
    width: size(o.width, `${what}.width`),
    height: size(o.height, `${what}.height`),
    ...(o.flat === true ? { flat: true as const } : {}),
  };
}

/** The manifest as compare.ts reads it, built again from checked fields only; throws at the first one out of shape. */
export function checkedManifest(value: unknown): Manifest {
  const m = object(value, "the manifest");
  if (m.version !== 1) fail("version", "1");
  const env = object(m.environment, "environment");
  return {
    version: 1,
    commit: matching(m.commit, "commit", /^[0-9a-f]{40}$/),
    environment: {
      chrome: text(env.chrome, "environment.chrome"),
      os: text(env.os, "environment.os"),
      fonts: text(env.fonts, "environment.fonts"),
    },
    modes: list(m.modes, "modes", 50).map((v, i) => {
      const o = object(v, `modes[${i}]`);
      return {
        id: text(o.id, `modes[${i}].id`, 100),
        theme: o.theme === "light" || o.theme === "dark" ? o.theme : fail(`modes[${i}].theme`, "light or dark"),
        width: size(o.width, `modes[${i}].width`),
        scale:
          typeof o.scale === "number" && o.scale > 0 && o.scale <= 10 ? o.scale : fail(`modes[${i}].scale`, "a scale"),
        locale: text(o.locale, `modes[${i}].locale`, 50),
      };
    }),
    stories: list(m.stories, "stories", 50_000).map((v, i) => {
      const o = object(v, `stories[${i}]`);
      const shots = Object.entries(object(o.shots, `stories[${i}].shots`));
      if (shots.length > 50) fail(`stories[${i}].shots`, "at most 50 modes");
      return {
        id: text(o.id, `stories[${i}].id`),
        title: text(o.title, `stories[${i}].title`),
        name: text(o.name, `stories[${i}].name`),
        file: text(o.file, `stories[${i}].file`),
        tags: list(o.tags, `stories[${i}].tags`, 100).map((t, j) => text(t, `stories[${i}].tags[${j}]`, 100)),
        shots: Object.fromEntries(
          shots.map(([mode, s]) => [text(mode, `stories[${i}] mode`, 100), shot(s, `stories[${i}].shots.${mode}`)]),
        ),
      };
    }),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, cache: { type: "string" } } });
  const { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: path, GITHUB_REPOSITORY: repo } = process.env;
  if (!values.out || !path || !repo || !process.env.GITHUB_TOKEN) {
    throw new Error("Usage: from-main.ts --out <dir>, with GITHUB_EVENT_PATH, GITHUB_REPOSITORY and GITHUB_TOKEN set");
  }
  // Nothing printed below is a workflow command, whatever a pull request wrote in its manifest.
  console.log(`::stop-commands::${randomUUID()}`);
  const out = values.out;
  mkdirSync(out, { recursive: true });
  const event = JSON.parse(readFileSync(path, "utf8"));
  const main = event.repository.default_branch as string;
  const gh = github(fetch, process.env);
  const say = (line: string) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  const manifestOf = async (id: number) => {
    const { artifacts } = (await gh.get(`/repos/${repo}/actions/runs/${id}/artifacts?name=picture-manifest`)) as {
      artifacts: { id: number; expired: boolean }[];
    };
    return artifacts.find((a) => !a.expired)?.id;
  };

  let pulls: Pull[];
  let runId: number | undefined;
  let artifact: number | undefined;
  if (name === "workflow_run") {
    const run = event.workflow_run as CatalogRun;
    if (run.event !== "pull_request" || run.path !== CATALOG || !run.head_repository) {
      say(`Run ${run.id} is not a run of ${CATALOG} for a pull request: nothing to report.`);
      process.exit(0);
    }
    const head = encodeURIComponent(`${run.head_repository.owner.login}:${run.head_branch}`);
    pulls = pullsOfRun(
      run,
      (await gh.get(`/repos/${repo}/pulls?state=open&head=${head}&per_page=100`)) as Pull[],
      repo,
      main,
    );
    runId = run.id;
    artifact = await manifestOf(run.id);
  } else if (name === "pull_request_target") {
    const pr = event.pull_request as Pull;
    if (pr.state !== "open" || pr.base.ref !== main || !editMatters(event)) {
      say(
        `#${pr.number}: closed, not into ${main}, or the edit changes neither its base nor its \`Pictures:\` line. Nothing to redo.`,
      );
      process.exit(0);
    }
    pulls = [pr];
    const { workflow_runs } = (await gh.get(
      `/repos/${repo}/actions/workflows/catalog.yml/runs?head_sha=${pr.head.sha}&event=pull_request&status=completed&per_page=20`,
    )) as { workflow_runs: CatalogRun[] };
    for (const r of runsForEdit(workflow_runs, pr)) {
      artifact = await manifestOf(r.id);
      if (artifact !== undefined) {
        runId = r.id;
        break;
      }
    }
  } else {
    throw new Error(`from-main.ts runs on workflow_run or pull_request_target, not ${name}`);
  }
  if (!pulls.length) {
    say(`No open pull request into ${main} has this run's commit as its head: nothing to report.`);
    process.exit(0);
  }
  if (artifact === undefined) {
    say(
      name === "workflow_run"
        ? "This Catalog run has no pictures' list (it compared nothing, as after an edit that changed nothing, or it failed first): nothing to report."
        : "No finished Catalog run of this commit still has its pictures' list: nothing to report.",
    );
    process.exit(0);
  }

  // The zip is the pull request's to write: it is kept whole only up to the limit, and never extracted.
  const zip = join(out, `run-${runId}.zip`);
  const got = spawnSync("gh", ["api", `/repos/${repo}/actions/artifacts/${artifact}/zip`], { maxBuffer: MAX_BYTES });
  if (got.error || got.status !== 0) {
    throw new Error(
      `Catalog run ${runId}'s pictures' list could not be downloaded: ${got.error?.message ?? got.stderr}`,
    );
  }
  writeFileSync(zip, got.stdout);
  const runUrl = `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  let head: Manifest;
  try {
    head = checkedManifest(readManifest(zip));
  } catch (e) {
    const status = { state: "error", description: "The run's list of pictures is out of shape" };
    for (const pr of pulls) await gh.status(repo, pr.head.sha, status, runUrl, CONTEXT);
    throw e;
  }

  let failed = false;
  for (const pr of pulls) {
    try {
      const kit = await kitOf(gh.get, repo, pr.number);
      const target = await targetOf(gh.get, repo, head.commit, pr);
      const baseDir = join(out, `base-${target}`);
      if (!existsSync(baseDir)) {
        // Main's run still picturing is not waited for: the Catalog run already waited for it, and this job's
        // timeout leaves room only for GitHub's limit.
        const args = [join(import.meta.dir, "base.ts"), "--target", target, "--out", baseDir, "--wait", "0"];
        if (values.cache) args.push("--cache", values.cache);
        const got = spawnSync("bun", args, { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
        process.stdout.write(got.stdout ?? "");
        if (got.status !== 0) {
          rmSync(baseDir, { recursive: true, force: true });
          const why = (got.stdout ?? "").trim().split("\n").at(-1) || "base.ts failed";
          // Said before the status is posted: when GitHub's limit is the cause, that post usually fails too.
          say(`#${pr.number}: ${why}`);
          const short = `Not compared with main: ${why.replace(/^Could not [^:]*: /, "")}`;
          const status = { state: "error", description: short.length > 140 ? `${short.slice(0, 139)}…` : short };
          await gh.status(repo, pr.head.sha, status, runUrl, CONTEXT);
          throw new Error(why);
        }
      }
      const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;
      const base = existsSync(join(baseDir, "manifest.json")) ? read(join(baseDir, "manifest.json")) : null;
      const seenDir = join(baseDir, "seen");
      const seen = existsSync(seenDir)
        ? readdirSync(seenDir)
            .map((d) => join(seenDir, d, "manifest.json"))
            .filter(existsSync)
            .map(read)
        : [];
      const mainRuns = existsSync(join(baseDir, "runs.txt"))
        ? readFileSync(join(baseDir, "runs.txt"), "utf8").trim()
        : "none";

      const diff = compare(head, base, parseIntent(pr.body), kit, undefined, seen, true);
      const status = statusOfDiff(diff);
      await gh.status(repo, pr.head.sha, status, runUrl, CONTEXT);
      let against: string;
      if (name === "pull_request_target") {
        against =
          'The status "Pictures" is not compared after an edit: the pull request\'s own run may still be redoing it.';
      } else {
        const statuses = (await gh.get(`/repos/${repo}/commits/${pr.head.sha}/statuses?per_page=100`)) as (Status & {
          context: string;
        })[];
        against = agreement(status, statuses.find((s) => s.context === "Pictures") ?? null);
      }
      writeFileSync(join(out, `diff-${pr.number}.json`), `${JSON.stringify(diff, null, 2)}\n`);
      say(
        [
          `# Pull request #${pr.number}, Catalog run ${runId}`,
          "",
          `${CONTEXT}: ${status.description} (${status.state}). ${against}`,
          "",
          `Main's pictures: commit \`${target.slice(0, 7)}\`, main's runs ${mainRuns} (the first is compared with, the others are looks main drew before).`,
          "",
          summary(diff, head, incomparable(head, base), { base, seen }).replace(
            /^## Pictures/,
            "## Pictures (from main)",
          ),
        ].join("\n"),
      );
    } catch (e) {
      failed = true;
      say(`#${pr.number}: not reported: ${(e as Error).message}`);
    }
  }
  if (failed) process.exitCode = 1;
}
