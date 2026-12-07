/**
 * Reports a run's pictures: to the private review service when PICTURES_URL and PICTURES_TOKEN are set (the pictures
 * it lacks, then the run), and on a pull request to GitHub as the commit status `Pictures` and one comment, edited in
 * place, when the author opted in (a `Pictures:` line in the description) or PICTURES_COMMENTS is `on`. Text only on
 * GitHub: no picture ever goes there.
 *
 *   bun scripts/catalog/report.ts --manifest <file> [--diff <file> --kit true|false] [--pictures <dir>]...
 *     [--coverage <file>] [--catalog <built catalog .tar.gz>] [--part blobs|run] [--suite web|phone]
 *
 * With `--diff` it reports a pull request (from GITHUB_EVENT_PATH); without, main's run with every picture and the
 * coverage. Changed pictures never fail it, nor does a service that is down: it keeps what it showed before. `--part`
 * does one half where the run is reported from several jobs: `blobs` sends the pictures the service lacks (and the
 * catalog, when given) and nothing else, and fails when one could not be sent; `run` all the rest, no picture.
 * `--suite phone` reports the phone app's pictures under their own status (`Phone pictures`) and comment.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Manifest } from "./capture";
import { type Diff, details, hint, storyCount } from "./compare";
import { parseIntent } from "./intent";
import { type Suite, suiteOf, WEB } from "./suites";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Env = Record<string, string | undefined>;

export type ServerState = "none" | "listed" | "unlisted" | "waiting" | "accepted" | "sent_back";
type PullRequest = {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  draft?: boolean;
  user: { login: string };
  head: { sha: string; repo: { full_name: string } | null };
  base: { repo: { full_name: string } };
};

const markerOf = (suite: Suite) => `<!-- ${suite.marker} -->`;
const detailsOf = (suite: Suite) => `<!-- ${suite.marker}-details -->`;
export const MARKER = markerOf(WEB);
/** What a later decision needs to rewrite the comment's first lines: the counts and the page. */
/** The status for a comparison; the pull request's run and the one from main's code both word it here, so they agree. */
export const statusOfDiff = (diff: Diff, state: Diff["state"] | ServerState = diff.state) =>
  statusOf(state, storyCount(diff.changed), storyCount(diff.unlisted), diff.not_compared, {
    added: storyCount(diff.added),
    broken: storyCount(diff.errors),
  });

export type CommentData = { commit: string; changed: number; unlisted: number; url: string | null; fork: boolean };

/**
 * The commit status for a state, worded as people read it in the pull request's checks. `why` says why a run was not
 * compared. `more`: the stories added and broken, which no state counts: an app that breaks every screen changes no
 * picture.
 */
export function statusOf(
  state: Diff["state"] | ServerState,
  changed: number | null,
  unlisted = 0,
  why = "",
  more: { added: number; broken: number } = { added: 0, broken: 0 },
): { state: "success" | "pending" | "failure" | "error"; description: string } {
  const n = changed === null ? "" : `${changed} changed. `;
  const extra = [
    ...(more.added ? [`${more.added} added`] : []),
    ...(more.broken ? [`${more.broken} broken`] : []),
  ].join(", ");
  const tail = extra ? ` (${extra})` : "";
  switch (state) {
    case "none":
      return { state: "success", description: `No picture changed${tail}` };
    case "listed":
      return { state: "success", description: `${changed} changed, all listed by the author${tail}` };
    case "unlisted":
      // Advisory: an unlisted change doesn't fail anything yet.
      return { state: "success", description: `${unlisted} changed that the author did not list${tail}` };
    case "needs_person":
      return { state: "success", description: `${changed} changed in the kit${tail}` };
    case "not_compared":
      return { state: "error", description: `Not compared with main: ${why}` };
    case "waiting":
      return { state: "pending", description: `${n}Waiting for a person.${tail}` };
    case "accepted":
      return { state: "success", description: `${n}Accepted by a maintainer.${tail}` };
    case "sent_back":
      return { state: "failure", description: `${n}Sent back with a note.${tail}` };
  }
}

/** The comment's first lines: what the status says, the page, and a sent-back note. */
export function commentHead(data: CommentData, description: string, note?: string, suite: Suite = WEB) {
  return [
    markerOf(suite),
    `<!-- ${suite.marker}-data ${JSON.stringify(data)} -->`,
    `**${suite.heading}:** ${description}`,
    ...(note ? ["", `Note: ${note}`] : []),
    ...(data.fork
      ? ["", "Pictures are not available for pull requests from forks: names only."]
      : data.url
        ? ["", `[See the pictures](${data.url})`]
        : []),
    detailsOf(suite),
  ].join("\n");
}

export function comment(diff: Diff, manifest: Manifest, data: CommentData, description: string, suite: Suite = WEB) {
  return [
    commentHead(data, description, undefined, suite),
    ...details(diff, manifest),
    ...(diff.changed.length && !diff.listed ? ["", hint(suite.example)] : []),
    "",
    `For commit ${data.commit.slice(0, 7)}.`,
  ].join("\n");
}

/** The data `commentHead` wrote, and the details after it. */
export function parseComment(body: string, suite: Suite = WEB) {
  const data = new RegExp(`<!-- ${suite.marker}-data (\\{.*\\}) -->`).exec(body)?.[1];
  const end = detailsOf(suite);
  const at = body.indexOf(end);
  return {
    data: data ? (JSON.parse(data) as CommentData) : null,
    rest: at < 0 ? "" : body.slice(at + end.length),
  };
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call(fetch: Fetch, url: string, init: RequestInit) {
  const r = await fetch(url, init);
  if (!r.ok)
    throw new HttpError(r.status, `${init.method ?? "GET"} ${url}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

export function github(fetch: Fetch, env: Env, suite: Suite = WEB) {
  const api = env.GITHUB_API_URL ?? "https://api.github.com";
  const headers = {
    authorization: `Bearer ${env.GITHUB_TOKEN}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "content-type": "application/json",
  };
  const req = (method: string, path: string, body?: unknown) =>
    call(fetch, `${api}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const findComment = async (repo: string, pr: number) => {
    for (let page = 1; ; page++) {
      const list = (await req("GET", `/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`)) as {
        id: number;
        body: string;
      }[];
      const found = list.find((c) => c.body.includes(markerOf(suite)));
      if (found || list.length < 100) return found ?? null;
    }
  };
  return {
    get: (path: string) => req("GET", path),
    pull: (repo: string, pr: number) => req("GET", `/repos/${repo}/pulls/${pr}`) as Promise<PullRequest>,
    status: (
      repo: string,
      sha: string,
      s: { state: string; description: string },
      url: string | null,
      context: string = suite.context,
    ) =>
      req("POST", `/repos/${repo}/statuses/${sha}`, {
        context,
        state: s.state,
        description: s.description,
        ...(url ? { target_url: url } : {}),
      }),
    findComment,
    /** Edits the comment, or writes it when `create`. */
    putComment: async (repo: string, pr: number, body: string, create: boolean) => {
      const found = await findComment(repo, pr);
      if (found) return req("PATCH", `/repos/${repo}/issues/comments/${found.id}`, { body });
      if (create) return req("POST", `/repos/${repo}/issues/${pr}/comments`, { body });
      return null;
    },
  };
}

type Wait = (ms: number) => Promise<unknown>;
/** How long before each retry of a call to the review site: four tries in all. */
export const WAITS = [1000, 3000, 9000];

/**
 * Tries again on no answer, 429 and 5xx. A try longer than `limit` ms is no answer, so a site that takes the connection
 * and never answers cannot outlast the job. No answer at the last try is an HttpError with status 0.
 */
function retrying(fetch: Fetch, wait: Wait, waits: number[], limit: number): Fetch {
  return async (url, init) => {
    for (let i = 0; ; i++) {
      const pause = waits[i];
      let r: Response;
      try {
        r = await fetch(url, { ...init, signal: AbortSignal.timeout(limit) });
      } catch (e) {
        if (pause === undefined) throw new HttpError(0, `${init?.method ?? "GET"} ${url}: no answer (${e})`);
        await wait(pause);
        continue;
      }
      if (pause === undefined || (r.status !== 429 && r.status < 500)) return r;
      const after = Number(r.headers.get("retry-after") ?? Number.NaN);
      await wait(after > 0 && after <= 30 ? after * 1000 : pause);
    }
  };
}

export function site(fetch: Fetch, env: Env, wait: Wait = sleep) {
  const base = (env.PICTURES_URL ?? "").replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${env.PICTURES_TOKEN}` };
  const again = retrying(fetch, wait, WAITS, 30_000);
  // The catalog is a whole site, which the review site unpacks and stores file by file.
  const slow = retrying(fetch, wait, WAITS, 120_000);
  // Every call but a pull request's run is safe to repeat: the site stores a repeated run twice.
  const once = retrying(fetch, wait, [], 30_000);
  const via = (path: string) => (path === "/api/ci/runs" ? once : path.startsWith("/api/ci/catalog/") ? slow : again);
  const json = (method: string, path: string, body?: unknown) =>
    call(via(path), `${base}${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const bytes = (path: string, body: Uint8Array, type: string) =>
    call(via(path), `${base}${path}`, {
      method: "PUT",
      headers: { ...headers, "content-type": type },
      body: body as BodyInit,
    });
  return { json, bytes };
}

/** Whether the pull request asked for its status and comment. */
export const optedIn = (env: Env, body: string | null) => env.PICTURES_COMMENTS === "on" || parseIntent(body) !== null;

const isFork = (pr: PullRequest) => pr.head.repo?.full_name !== pr.base.repo.full_name;

/** The hashes the service should hold: on a pull request what changed and was added, with its before; on main all. */
export function hashesToSend(manifest: Manifest, diff: Diff | null) {
  if (diff)
    return [...new Set([...diff.changed.flatMap((c) => [c.before, c.after]), ...diff.added.map((a) => a.after)])];
  return [
    ...new Set(manifest.stories.flatMap((s) => Object.values(s.shots).flatMap((x) => ("hash" in x ? [x.hash] : [])))),
  ];
}

const missingOf = async (service: ReturnType<typeof site>, hashes: string[]) =>
  ((await service.json("POST", "/api/ci/blobs/missing", { hashes })) as { missing: string[] }).missing;

/** How many of `hashes` the site lacks: a post that relies on one would show a hole on the site. One request. */
export const lacking = async (service: ReturnType<typeof site>, hashes: string[]) =>
  (await missingOf(service, hashes)).length;

/** A site that is down or failing: never a reason to fail a run. A refused token or request still is. */
export const siteDown = (e: unknown): e is HttpError =>
  e instanceof HttpError && (e.status === 0 || e.status === 429 || e.status >= 500);

const why = (e: unknown) => (e instanceof HttpError ? (e.status ? `HTTP ${e.status}` : "no answer") : String(e));

export const lackingLine = (n: number) =>
  `Pictures: the review site lacks ${n} of this run's pictures, so it keeps what it showed before until a later run has sent them.`;
export const downLine = (e: HttpError) =>
  `Pictures: the review site is not working (${why(e)}), so it keeps what it showed before; the next run reports again.`;

/** Pictures that failed all their tries on a site that is down, after which the rest are not tried. */
const GIVE_UP = 3;

/**
 * A picture that cannot be sent is counted in `failed` and the others still go, until GIVE_UP of them found the site
 * down: then the rest count as failed, so a site that refuses every picture costs seconds, not the job's time limit.
 */
async function sendBlobs(service: ReturnType<typeof site>, hashes: string[], dirs: string[]) {
  const queue = await missingOf(service, hashes);
  let sent = 0;
  let absent = 0;
  let failed = 0;
  let downs = 0;
  let reason = "";
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let hash = queue.shift(); hash; hash = queue.shift()) {
        const file = dirs.map((d) => join(d, `${hash}.png`)).find((f) => existsSync(f));
        if (!file) {
          absent++;
          continue;
        }
        try {
          await service.bytes(`/api/ci/blobs/${hash}`, readFileSync(file), "image/png");
          sent++;
        } catch (e) {
          failed++;
          reason ||= why(e);
          if (siteDown(e) && ++downs === GIVE_UP) failed += queue.splice(0).length;
        }
      }
    }),
  );
  return { sent, absent, failed, reason };
}

/** The site requires coverage on main's report; a suite with no catalog (the phone) covers nothing. */
const none = { covered: [], uncovered: [] };
const NO_COVERAGE = { kit: none, routes: none, overlays: none };

export type ReportInput = {
  manifest: Manifest;
  diff: Diff | null;
  kit: boolean;
  pictures: string[];
  coverage: unknown;
  catalog: Uint8Array | null;
  /** One half of the report; both when absent. */
  part?: "blobs" | "run";
  suite?: Suite;
};

export async function report(
  input: ReportInput,
  env: Env,
  fetch: Fetch,
  log: (line: string) => void,
  wait: Wait = sleep,
) {
  const suite = input.suite ?? WEB;
  /** The site tells suites apart by this field; the web's runs go without it, as before suites. */
  const named = suite.name === "web" ? {} : { suite: suite.name };
  const hasSite = !!(env.PICTURES_URL && env.PICTURES_TOKEN);
  const service = hasSite ? site(fetch, env, wait) : null;
  const say = (line: string) => {
    log(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
  };
  const down = (e: unknown) => {
    if (!siteDown(e)) throw e;
    say(downLine(e));
  };

  if (input.part === "blobs") {
    if (!service) return log("Pictures: PICTURES_URL is not set, so the pictures stay in CI.");
    const blobs = await sendBlobs(service, hashesToSend(input.manifest, input.diff), input.pictures);
    if (input.catalog)
      await service.bytes(`/api/ci/catalog/${input.manifest.commit}`, input.catalog, "application/gzip");
    const line = `Pictures: ${blobs.sent} new pictures sent${input.catalog ? " and the catalog" : ""}${blobs.failed ? `, ${blobs.failed} could not be sent (${blobs.reason})` : ""}${blobs.absent ? `, ${blobs.absent} not found here` : ""}.`;
    if (blobs.failed) throw new Error(line);
    return log(line);
  }
  /**
   * Sends the pictures when this part sends them, then whether the site lacks any the post relies on: a post with a
   * picture missing would show a hole on the site.
   */
  const held = async (service: ReturnType<typeof site>, hashes: string[]) => {
    const blobs = input.part === "run" ? null : await sendBlobs(service, hashes, input.pictures);
    const n = blobs ? blobs.failed + blobs.absent : await lacking(service, hashes);
    if (n) say(lackingLine(n));
    return { blobs, held: !n };
  };

  if (!input.diff) {
    if (!service) return log("Pictures: PICTURES_URL is not set, so main's pictures stay in CI.");
    try {
      const { blobs, held: ok } = await held(service, hashesToSend(input.manifest, null));
      if (!ok) return;
      // The catalog first: once main is posted, the site no longer keeps what it showed before.
      if (input.catalog)
        await service.bytes(`/api/ci/catalog/${input.manifest.commit}`, input.catalog, "application/gzip");
      await service.json("POST", "/api/ci/main", {
        ...named,
        commit: input.manifest.commit,
        manifest: input.manifest,
        coverage: input.coverage ?? NO_COVERAGE,
      });
      return log(
        `Pictures: main at ${input.manifest.commit.slice(0, 7)} sent${blobs ? `, ${blobs.sent} new pictures` : ""}${input.catalog ? " and the catalog" : ""}.`,
      );
    } catch (e) {
      return down(e);
    }
  }

  const diff = input.diff;
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : null;
  const pr = event?.pull_request as PullRequest | undefined;
  if (!pr) return log("Pictures: not a pull request event, nothing to report.");
  const repo = pr.base.repo.full_name;
  const fork = isFork(pr);

  let state: Diff["state"] | ServerState = diff.state;
  let url: string | null = null;
  // A run that compared nothing is not one to review.
  if (service && diff.state !== "not_compared") {
    try {
      const { blobs, held: ok } = await held(service, hashesToSend(input.manifest, diff));
      if (ok) {
        const answer = (await service.json("POST", "/api/ci/runs", {
          ...named,
          repo,
          pr: { number: pr.number, title: pr.title, author: pr.user.login, url: pr.html_url, draft: !!pr.draft },
          commit: pr.head.sha,
          kit: input.kit,
          manifest: input.manifest,
          diff,
        })) as { state: ServerState; url: string; waiting: boolean };
        state = answer.state;
        url = answer.url;
        log(`Pictures: ${state}, ${url}${blobs ? ` (${blobs.sent} pictures sent)` : ""}`);
      }
    } catch (e) {
      down(e);
    }
  }

  if (!env.GITHUB_TOKEN || !optedIn(env, pr.body)) {
    return log("Pictures: no status or comment on this pull request (its author didn't opt in); see the job summary.");
  }
  const changed = storyCount(diff.changed);
  const status = statusOfDiff(diff, state);
  const data: CommentData = {
    commit: pr.head.sha,
    changed,
    unlisted: storyCount(diff.unlisted),
    url: fork ? null : url,
    fork,
  };
  const gh = github(fetch, env, suite);
  try {
    await gh.status(repo, pr.head.sha, status, fork ? null : url);
    await gh.putComment(
      repo,
      pr.number,
      comment(diff, input.manifest, data, status.description, suite),
      state !== "none" || diff.added.length > 0 || diff.errors.length > 0,
    );
  } catch (e) {
    // A fork's token may only read: the job summary still has it all. A rate limit is a 403 too, and fails the job.
    if (e instanceof HttpError && e.status === 403 && (fork || !/rate limit/i.test(e.message)))
      return log("Pictures: GitHub refused the status and comment (403).");
    throw e;
  }
  log(`Pictures: status "${status.description}" (${status.state}) on ${pr.head.sha.slice(0, 7)}`);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string" },
      diff: { type: "string" },
      kit: { type: "string" },
      pictures: { type: "string", multiple: true },
      coverage: { type: "string" },
      catalog: { type: "string" },
      part: { type: "string" },
      suite: { type: "string" },
    },
  });
  if (values.part !== undefined && values.part !== "blobs" && values.part !== "run") {
    throw new Error(`--part ${values.part}: write blobs or run`);
  }
  if (!values.manifest) {
    throw new Error(
      "Usage: report.ts --manifest <file> [--diff <file> --kit true|false] [--pictures <dir>]... [--coverage <file>] [--catalog <tar.gz>] [--part blobs|run]",
    );
  }
  const json = (file?: string) => (file ? JSON.parse(readFileSync(file, "utf8")) : null);
  await report(
    {
      manifest: json(values.manifest),
      diff: json(values.diff),
      kit: values.kit === "true",
      pictures: values.pictures ?? [],
      coverage: json(values.coverage),
      catalog: values.catalog ? readFileSync(values.catalog) : null,
      part: values.part,
      suite: suiteOf(values.suite),
    },
    process.env,
    fetch,
    console.log,
  );
}
