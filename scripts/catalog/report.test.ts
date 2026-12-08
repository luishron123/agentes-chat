import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Manifest } from "./capture";
import type { Diff } from "./compare";
import { fakeFetch } from "./fake-fetch";
import { comment, hashesToSend, MARKER, parseComment, report, statusOf, statusOfDiff } from "./report";
import { suiteOf } from "./suites";

const dir = mkdtempSync(join(tmpdir(), "catalog-report-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const manifest: Manifest = {
  version: 1,
  commit: "merge0000",
  environment: { chrome: "HeadlessChrome/140", os: "linux-x64", fonts: "f" },
  modes: [{ id: "light-1280", theme: "light", width: 1280, scale: 1, locale: "en" }],
  stories: [
    {
      id: "kit-button--primary",
      title: "Kit/Actions/Button",
      name: "Primary",
      file: "./Button.stories.tsx",
      tags: [],
      shots: { "light-1280": { hash: "aa", width: 1, height: 1 }, "dark-1280": { hash: "bb", width: 1, height: 1 } },
    },
    {
      id: "kit-chip--new",
      title: "Kit/Chip",
      name: "New",
      file: "./Chip.stories.tsx",
      tags: [],
      shots: { "light-1280": { hash: "cc", width: 1, height: 1 }, "dark-1280": { unstable: true } },
    },
  ],
};
const diff: Diff = {
  base_commit: "main1111",
  changed: [{ story: "kit-button--primary", mode: "light-1280", before: "a0", after: "aa" }],
  added: [{ story: "kit-chip--new", mode: "light-1280", after: "cc" }],
  removed: [],
  unstable: [{ story: "kit-chip--new", mode: "dark-1280" }],
  errors: [],
  listed: null,
  unlisted: [{ story: "kit-button--primary", mode: "light-1280" }],
  state: "needs_person",
};

function event(body: string | null, headRepo = "acme/app") {
  const file = join(dir, `event-${Math.random()}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "Rounder buttons",
        body,
        html_url: "https://github.com/acme/app/pull/7",
        draft: false,
        user: { login: "walter" },
        head: { sha: "head2222abc", repo: { full_name: headRepo } },
        base: { repo: { full_name: "acme/app" } },
      },
    }),
  );
  return file;
}

const pictures = join(dir, "pictures");
mkdirSync(pictures, { recursive: true });
for (const h of ["aa", "bb", "cc"]) writeFileSync(join(pictures, `${h}.png`), `png ${h}`);
const input = { manifest, diff, kit: true, pictures: [pictures], coverage: null, catalog: null };
const SITE = { PICTURES_URL: "https://pictures.example.com/", PICTURES_TOKEN: "test-token-not-real" };
const GH = { GITHUB_TOKEN: "fake-github-token", GITHUB_REPOSITORY: "acme/app" };

describe("statuses, worded as the table says", () => {
  test.each([
    ["none", 0, 0, "success", "No picture changed"],
    ["listed", 4, 0, "success", "4 changed, all listed by the author"],
    ["unlisted", 5, 2, "success", "2 changed that the author did not list"],
    ["needs_person", 12, 0, "success", "12 changed in the kit"],
    ["waiting", 12, 0, "pending", "12 changed. Waiting for a person."],
    ["accepted", 12, 0, "success", "12 changed. Accepted by a maintainer."],
    ["sent_back", 12, 0, "failure", "12 changed. Sent back with a note."],
    ["accepted", null, 0, "success", "Accepted by a maintainer."],
    ["not_compared", 0, 0, "error", "Not compared with main: it has no pictures for this commit"],
  ] as const)("%s", (state, changed, unlisted, want, description) => {
    expect(statusOf(state, changed, unlisted, "it has no pictures for this commit")).toEqual({
      state: want,
      description,
    });
  });

  test("with stories added or broken, which change no picture", () => {
    expect(statusOf("none", 0, 0, "", { added: 0, broken: 33 }).description).toBe("No picture changed (33 broken)");
    expect(statusOf("listed", 2, 0, "", { added: 1, broken: 3 }).description).toBe(
      "2 changed, all listed by the author (1 added, 3 broken)",
    );
  });
});

describe("report", () => {
  test("nothing configured: one line, no call", async () => {
    const { fetch, calls } = fakeFetch({});
    const lines: string[] = [];
    await report(input, { GITHUB_EVENT_PATH: event(null) }, fetch, (l) => lines.push(l));
    await report({ ...input, diff: null }, {}, fetch, (l) => lines.push(l));
    expect(calls).toEqual([]);
    expect(lines).toHaveLength(2);
  });

  test("a pull request with the service: the missing pictures with their before, then the run", async () => {
    const { fetch, calls } = fakeFetch({
      // The before is main's picture, already on the site.
      "POST /api/ci/blobs/missing": (b) => ({ missing: (b as { hashes: string[] }).hashes.filter((h) => h !== "a0") }),
      "PUT /api/ci/blobs/\\w+": () => new Response("", { status: 201 }),
      "POST /api/ci/runs": () => ({ state: "waiting", url: "https://pictures.example.com/pr/7", waiting: true }),
    });
    const lines: string[] = [];
    await report(input, { ...SITE, GITHUB_EVENT_PATH: event("Rounder.") }, fetch, (l) => lines.push(l));
    expect(calls[0]?.body).toEqual({ hashes: ["a0", "aa", "cc"] });
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.url)).toEqual([
      "https://pictures.example.com/api/ci/blobs/aa",
      "https://pictures.example.com/api/ci/blobs/cc",
    ]);
    const run = calls.find((c) => c.url.endsWith("/api/ci/runs"));
    expect(run?.body).toMatchObject({
      repo: "acme/app",
      pr: { number: 7, author: "walter", draft: false },
      commit: "head2222abc",
      kit: true,
      diff: { state: "needs_person" },
    });
    expect(lines[0]).toBe("Pictures: waiting, https://pictures.example.com/pr/7 (2 pictures sent)");
    // Not opted in: GitHub hears nothing.
    expect(calls.some((c) => new URL(c.url).host === "api.github.com")).toBe(false);
  });

  test("opted in by a Pictures line: the status and one comment, with no picture in it", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /repos/acme/app/issues/7/comments": () => [{ id: 1, body: "Looks good" }],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    await report(input, { ...GH, GITHUB_EVENT_PATH: event("Pictures: none") }, fetch, () => {});
    const status = calls.find((c) => c.url.includes("/statuses/"));
    expect(status?.body).toEqual({
      context: "Pictures",
      state: "success",
      description: "1 changed in the kit (1 added)",
    });
    // The result from main's code words the same diff the same way, or the summary says they disagree.
    expect(statusOfDiff(diff)).toEqual({ state: "success", description: "1 changed in the kit (1 added)" });
    const posted = calls.find((c) => c.method === "POST" && c.url.endsWith("/comments"))?.body as { body: string };
    expect(posted.body).toStartWith(MARKER);
    expect(posted.body).toContain("**Pictures:** 1 changed in the kit (1 added)");
    expect(posted.body).toContain("- Kit/Actions/Button/Primary");
    expect(posted.body).toContain("Kit/Chip/New (dark-1280)");
    expect(posted.body).not.toMatch(/<img|\.png|!\[/);
  });

  test("the phone suite: its own status, its own comment beside the web's, and its name to the site", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: [] }),
      "POST /api/ci/runs": () => ({ state: "waiting", url: "https://pictures.example.com/pr/7", waiting: true }),
      "GET /repos/acme/app/issues/7/comments": () => [{ id: 42, body: `${MARKER}\nthe web's` }],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    const phone = { ...input, suite: suiteOf("phone") };
    await report(phone, { ...SITE, ...GH, GITHUB_EVENT_PATH: event("Pictures: none") }, fetch, () => {});
    expect(calls.find((c) => c.url.endsWith("/api/ci/runs"))?.body).toMatchObject({ suite: "phone" });
    expect(calls.find((c) => c.url.includes("/statuses/"))?.body).toMatchObject({ context: "Phone pictures" });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    const posted = calls.find((c) => c.method === "POST" && c.url.endsWith("/comments"))?.body as { body: string };
    expect(posted.body).toStartWith("<!-- phone-pictures -->");
    expect(posted.body).toContain("**Phone pictures:**");
    expect(parseComment(posted.body, suiteOf("phone")).data).toMatchObject({ changed: 1 });
    expect(parseComment(posted.body).data).toBeNull();
    await report(input, { ...SITE, GITHUB_EVENT_PATH: event(null) }, fetch, () => {});
    expect(calls.filter((c) => c.url.endsWith("/api/ci/runs")).at(-1)?.body).not.toHaveProperty("suite");
  });

  test("nothing changed but every shot broken: the status counts them and the comment is written", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    const broken: Diff = {
      ...diff,
      changed: [],
      added: [],
      unstable: [],
      unlisted: [],
      errors: manifest.stories.map((s) => ({ story: s.id, mode: "light-1280", message: "the app closed" })),
      state: "none",
    };
    await report(
      { ...input, diff: broken, suite: suiteOf("phone") },
      { ...GH, GITHUB_EVENT_PATH: event("Pictures: none") },
      fetch,
      () => {},
    );
    expect(calls.find((c) => c.url.includes("/statuses/"))?.body).toMatchObject({
      description: "No picture changed (2 broken)",
    });
    const posted = calls.find((c) => c.method === "POST" && c.url.endsWith("/comments"))?.body as { body: string };
    expect(posted.body).toContain("Broken:");
  });

  test("the comment is edited in place, and the page linked, when the service is set", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: [] }),
      "POST /api/ci/runs": () => ({ state: "accepted", url: "https://pictures.example.com/pr/7", waiting: false }),
      "GET /repos/acme/app/issues/7/comments": () => [{ id: 42, body: `${MARKER}\nold` }],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "PATCH /repos/acme/app/issues/comments/42": () => ({}),
    });
    await report(input, { ...SITE, ...GH, PICTURES_COMMENTS: "on", GITHUB_EVENT_PATH: event(null) }, fetch, () => {});
    expect(calls.find((c) => c.url.includes("/statuses/"))?.body).toMatchObject({
      state: "success",
      description: "1 changed. Accepted by a maintainer. (1 added)",
      target_url: "https://pictures.example.com/pr/7",
    });
    const patched = calls.find((c) => c.method === "PATCH")?.body as { body: string };
    expect(patched.body).toContain("[See the pictures](https://pictures.example.com/pr/7)");
    expect(parseComment(patched.body).data).toEqual({
      commit: "head2222abc",
      changed: 1,
      unlisted: 1,
      url: "https://pictures.example.com/pr/7",
      fork: false,
    });
  });

  test("a fork: names only, a line that pictures aren't available, and a read-only token is no failure", async () => {
    const { fetch } = fakeFetch({
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () => new Response("Resource not accessible", { status: 403 }),
    });
    const lines: string[] = [];
    await report(input, { ...GH, GITHUB_EVENT_PATH: event("Pictures: none", "joao/app") }, fetch, (l) => lines.push(l));
    expect(lines.at(-1)).toContain("403");
    const body = comment(
      diff,
      manifest,
      { commit: "head2222abc", changed: 1, unlisted: 1, url: null, fork: true },
      "1 changed in the kit",
    );
    expect(body).toContain("Pictures are not available for pull requests from forks");
    expect(body).not.toContain("See the pictures");
  });

  test("a rate limit on a pull request from this repository fails the job", async () => {
    const { fetch } = fakeFetch({
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () =>
        new Response("API rate limit exceeded for installation", { status: 403 }),
    });
    await expect(report(input, { ...GH, GITHUB_EVENT_PATH: event("Pictures: none") }, fetch, () => {})).rejects.toThrow(
      "rate limit",
    );
  });

  test("main: every picture, the manifest with the coverage, and the catalog", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: ["bb"] }),
      "PUT /api/ci/blobs/bb": () => new Response("", { status: 201 }),
      "POST /api/ci/main": () => ({}),
      "PUT /api/ci/catalog/merge0000": () => new Response("", { status: 201 }),
    });
    const lines: string[] = [];
    const catalog = new Uint8Array([31, 139]);
    await report({ ...input, diff: null, coverage: { kit: 1 }, catalog }, SITE, fetch, (l) => lines.push(l));
    expect(calls[0]?.body).toEqual({ hashes: ["aa", "bb", "cc"] });
    expect(calls.find((c) => c.url.endsWith("/api/ci/main"))?.body).toEqual({
      commit: "merge0000",
      manifest,
      coverage: { kit: 1 },
    });
    expect(calls.every((c) => c.url.startsWith("https://pictures.example.com/api/ci/"))).toBe(true);
    expect(lines).toEqual(["Pictures: main at merge00 sent, 1 new pictures and the catalog."]);
  });

  test("main's phone run: its pictures, and main's manifest under the suite's name", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: [] }),
      "POST /api/ci/main": () => ({}),
    });
    await report({ ...input, diff: null, suite: suiteOf("phone") }, SITE, fetch, () => {});
    expect(calls.find((c) => c.url.endsWith("/api/ci/main"))?.body).toEqual({
      suite: "phone",
      commit: "merge0000",
      manifest,
      coverage: {
        kit: { covered: [], uncovered: [] },
        routes: { covered: [], uncovered: [] },
        overlays: { covered: [], uncovered: [] },
      },
    });
    expect(calls.some((c) => c.url.includes("/api/ci/catalog/"))).toBe(false);
  });

  test("in two halves: the pictures (and main's catalog) alone, then the run with no picture", async () => {
    const stored = new Set(["a0"]);
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": (b) => ({
        missing: (b as { hashes: string[] }).hashes.filter((h) => !stored.has(h)),
      }),
      "PUT /api/ci/blobs/\\w+": (b) => {
        stored.add(new TextDecoder().decode(b as Uint8Array).slice("png ".length));
        return new Response("", { status: 201 });
      },
      "PUT /api/ci/catalog/merge0000": () => new Response("", { status: 201 }),
      "POST /api/ci/runs": () => ({ state: "waiting", url: "https://pictures.example.com/pr/7", waiting: true }),
      "POST /api/ci/main": () => ({}),
    });
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const env = { ...SITE, GITHUB_EVENT_PATH: event("Rounder.") };
    const catalog = new Uint8Array([31, 139]);

    await report({ ...input, part: "blobs" }, env, fetch, log);
    await report({ ...input, diff: null, catalog, part: "blobs" }, SITE, fetch, log);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /api/ci/blobs/missing",
      "PUT /api/ci/blobs/aa",
      "PUT /api/ci/blobs/cc",
      "POST /api/ci/blobs/missing",
      "PUT /api/ci/blobs/bb",
      "PUT /api/ci/catalog/merge0000",
    ]);
    expect(lines).toEqual(["Pictures: 2 new pictures sent.", "Pictures: 1 new pictures sent and the catalog."]);

    calls.length = 0;
    lines.length = 0;
    await report({ ...input, part: "run" }, env, fetch, log);
    await report({ ...input, diff: null, coverage: { kit: 1 }, part: "run" }, SITE, fetch, log);
    // One question each, so a post never names a picture the site lacks.
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /api/ci/blobs/missing",
      "POST /api/ci/runs",
      "POST /api/ci/blobs/missing",
      "POST /api/ci/main",
    ]);
    expect(lines).toEqual([
      "Pictures: waiting, https://pictures.example.com/pr/7",
      "Pictures: no status or comment on this pull request (its author didn't opt in); see the job summary.",
      "Pictures: main at merge00 sent.",
    ]);
  });

  test("a pull request not compared: no run for the site, an error status and a comment that say so", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: [] }),
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    const none: Diff = {
      ...diff,
      base_commit: null,
      changed: [],
      unlisted: [],
      state: "not_compared",
      not_compared: "it has no pictures for this commit",
    };
    await report(
      { ...input, diff: none },
      { ...SITE, ...GH, GITHUB_EVENT_PATH: event("Pictures: none") },
      fetch,
      () => {},
    );
    expect(calls.some((c) => c.url.endsWith("/api/ci/runs"))).toBe(false);
    expect(calls.find((c) => c.url.includes("/statuses/"))?.body).toEqual({
      context: "Pictures",
      state: "error",
      description: "Not compared with main: it has no pictures for this commit",
    });
    const posted = calls.find((c) => c.method === "POST" && c.url.endsWith("/comments"))?.body as { body: string };
    expect(posted.body).toContain("**Pictures:** Not compared with main: it has no pictures for this commit");
    expect(posted.body).not.toContain("No picture changed");
  });

  test("what a pull request sends: changed with its before, and added; main sends all", () => {
    expect(hashesToSend(manifest, diff)).toEqual(["a0", "aa", "cc"]);
    expect(hashesToSend(manifest, null)).toEqual(["aa", "bb", "cc"]);
  });
});

describe("a review site that fails", () => {
  const ok = () => new Response("", { status: 201 });
  const fail = (status: number, headers?: Record<string, string>) => () => new Response("", { status, headers });
  /** Answers each call to a route with the next answer, then the last one again. */
  const answers = (...list: (() => Response)[]) => {
    let n = 0;
    return () => (list[Math.min(n++, list.length - 1)] as () => Response)();
  };
  const everything = (b: unknown) => ({ missing: (b as { hashes: string[] }).hashes });
  const main = { ...input, diff: null, part: "blobs" as const };
  const puts = (calls: { method: string; url: string }[], hash: string) =>
    calls.filter((c) => c.method === "PUT" && c.url.endsWith(`/blobs/${hash}`)).length;
  function waits() {
    const waited: number[] = [];
    return { waited, wait: async (ms: number) => void waited.push(ms) };
  }

  test("a 500 then a 201: the picture is sent on the second try", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": everything,
      "PUT /api/ci/blobs/aa": answers(fail(500), ok),
      "PUT /api/ci/blobs/\\w+": ok,
    });
    const { waited, wait } = waits();
    const lines: string[] = [];
    await report(main, SITE, fetch, (l) => lines.push(l), wait);
    expect(puts(calls, "aa")).toBe(2);
    expect(waited).toEqual([1000]);
    expect(lines).toEqual(["Pictures: 3 new pictures sent."]);
  });

  test("four 500s: that picture is counted, the others are sent, and the part fails", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": everything,
      "PUT /api/ci/blobs/bb": fail(500),
      "PUT /api/ci/blobs/\\w+": ok,
    });
    const { waited, wait } = waits();
    await expect(report(main, SITE, fetch, () => {}, wait)).rejects.toThrow(
      "Pictures: 2 new pictures sent, 1 could not be sent (HTTP 500).",
    );
    expect(puts(calls, "bb")).toBe(4);
    expect([puts(calls, "aa"), puts(calls, "cc")]).toEqual([1, 1]);
    expect(waited).toEqual([1000, 3000, 9000]);
  });

  test("a 400 is not tried again", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": everything,
      "PUT /api/ci/blobs/aa": fail(400),
      "PUT /api/ci/blobs/\\w+": ok,
    });
    const { waited, wait } = waits();
    await expect(report(main, SITE, fetch, () => {}, wait)).rejects.toThrow("1 could not be sent (HTTP 400)");
    expect(puts(calls, "aa")).toBe(1);
    expect(waited).toEqual([]);
  });

  test("no answer, then an answer: sent", async () => {
    const { fetch, calls } = fakeFetch({ "POST /api/ci/blobs/missing": everything, "PUT /api/ci/blobs/\\w+": ok });
    let dropped = false;
    const flaky = async (url: string, init?: RequestInit) => {
      if (!dropped && url.endsWith("/blobs/cc")) {
        dropped = true;
        throw new TypeError("fetch failed");
      }
      return fetch(url, init);
    };
    const { waited, wait } = waits();
    const lines: string[] = [];
    await report(main, SITE, flaky, (l) => lines.push(l), wait);
    expect(puts(calls, "cc")).toBe(1);
    expect(waited).toEqual([1000]);
    expect(lines).toEqual(["Pictures: 3 new pictures sent."]);
  });

  test("a site that refuses every picture: the send gives up after three, the rest never tried", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `h${i}`);
    for (const h of many) writeFileSync(join(pictures, `${h}.png`), `png ${h}`);
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: many }),
      "PUT /api/ci/blobs/\\w+": fail(500),
    });
    const { wait } = waits();
    await expect(report(main, SITE, fetch, () => {}, wait)).rejects.toThrow(
      "Pictures: 0 new pictures sent, 30 could not be sent (HTTP 500).",
    );
    // Eight at a time: the first eight and the two taken before the third gave up, four tries each.
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(40);
  });

  test("Retry-After up to 30 seconds sets the wait", async () => {
    const { fetch } = fakeFetch({
      "POST /api/ci/blobs/missing": answers(
        fail(429, { "retry-after": "7" }),
        fail(503, { "retry-after": "0" }),
        fail(503, { "retry-after": "120" }),
        () => Response.json({ missing: [] }),
      ),
    });
    const { waited, wait } = waits();
    await report(main, SITE, fetch, () => {}, wait);
    expect(waited).toEqual([7000, 3000, 9000]);
  });

  test("main's run with a picture the site lacks: no post, a sentence in the log and the summary", async () => {
    const { fetch, calls } = fakeFetch({ "POST /api/ci/blobs/missing": () => ({ missing: ["bb"] }) });
    const summary = join(dir, `summary-${Math.random()}.md`);
    const lines: string[] = [];
    await report(
      { ...input, diff: null, coverage: { kit: 1 }, part: "run" },
      { ...SITE, GITHUB_STEP_SUMMARY: summary },
      fetch,
      (l) => lines.push(l),
    );
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/api/ci/blobs/missing"]);
    const sentence =
      "Pictures: the review site lacks 1 of this run's pictures, so it keeps what it showed before until a later run has sent them.";
    expect(lines).toEqual([sentence]);
    expect(readFileSync(summary, "utf8")).toContain(sentence);
  });

  test("a pull request's run with a picture the site lacks: no post, and the status and comment from this run", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: ["a0"] }),
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    const lines: string[] = [];
    await report(
      { ...input, part: "run" },
      { ...SITE, ...GH, GITHUB_EVENT_PATH: event("Pictures: none") },
      fetch,
      (l) => lines.push(l),
    );
    expect(calls.some((c) => c.url.endsWith("/api/ci/runs"))).toBe(false);
    expect(lines[0]).toContain("the review site lacks 1 of this run's pictures");
    expect(calls.find((c) => c.url.includes("/statuses/"))?.body).toEqual({
      context: "Pictures",
      state: "success",
      description: "1 changed in the kit (1 added)",
    });
    const posted = calls.find((c) => c.method === "POST" && c.url.endsWith("/comments"))?.body as { body: string };
    expect(posted.body).not.toContain("See the pictures");
  });

  test("the whole report on a pull request, a before this job does not have: no run posted, the status from here", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": everything,
      "PUT /api/ci/blobs/\\w+": ok,
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    const lines: string[] = [];
    await report(input, { ...SITE, ...GH, GITHUB_EVENT_PATH: event("Pictures: none") }, fetch, (l) => lines.push(l));
    expect(calls.some((c) => c.url.endsWith("/api/ci/runs"))).toBe(false);
    expect(lines[0]).toContain("the review site lacks 1 of this run's pictures");
    expect(calls.find((c) => c.url.includes("/statuses/"))?.body).toEqual({
      context: "Pictures",
      state: "success",
      description: "1 changed in the kit (1 added)",
    });
  });

  test("the whole report on main, a picture that fails all its tries: main is not posted", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": everything,
      "PUT /api/ci/blobs/bb": fail(503),
      "PUT /api/ci/blobs/\\w+": ok,
      "PUT /api/ci/catalog/merge0000": ok,
      "POST /api/ci/main": () => ({}),
    });
    const { wait } = waits();
    const lines: string[] = [];
    const catalog = new Uint8Array([31, 139]);
    await report({ ...input, diff: null, catalog }, SITE, fetch, (l) => lines.push(l), wait);
    expect(calls.some((c) => c.url.endsWith("/api/ci/main") || c.url.includes("/api/ci/catalog/"))).toBe(false);
    expect(lines).toEqual([
      "Pictures: the review site lacks 1 of this run's pictures, so it keeps what it showed before until a later run has sent them.",
    ]);
  });

  test("a site with no answer for the run: a sentence, no failure, and the status still written", async () => {
    const github = fakeFetch({
      "GET /repos/acme/app/issues/7/comments": () => [],
      "POST /repos/acme/app/statuses/head2222abc": () => ({}),
      "POST /repos/acme/app/issues/7/comments": () => ({}),
    });
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.startsWith("https://pictures.example.com/")) throw new TypeError("fetch failed");
      return github.fetch(url, init);
    };
    const { waited, wait } = waits();
    const lines: string[] = [];
    const env = { ...SITE, ...GH, GITHUB_EVENT_PATH: event("Pictures: none") };
    await report({ ...input, part: "run" }, env, fetch, (l) => lines.push(l), wait);
    expect(lines[0]).toBe(
      "Pictures: the review site is not working (no answer), so it keeps what it showed before; the next run reports again.",
    );
    expect(waited).toEqual([1000, 3000, 9000]);
    expect(github.calls.find((c) => c.url.includes("/statuses/"))?.body).toMatchObject({ state: "success" });
  });

  test("a pull request's run is posted once, even on a 503; main's manifest is tried again", async () => {
    const { fetch, calls } = fakeFetch({
      "POST /api/ci/blobs/missing": () => ({ missing: [] }),
      "POST /api/ci/runs": fail(503),
      "POST /api/ci/main": answers(fail(500), () => Response.json({})),
    });
    const { wait } = waits();
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    await report({ ...input, part: "run" }, { ...SITE, GITHUB_EVENT_PATH: event(null) }, fetch, log, wait);
    await report({ ...input, diff: null, part: "run" }, SITE, fetch, log, wait);
    expect(calls.filter((c) => c.url.endsWith("/api/ci/runs"))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith("/api/ci/main"))).toHaveLength(2);
    expect(lines[0]).toContain("the review site is not working (HTTP 503)");
    expect(lines.at(-1)).toBe("Pictures: main at merge00 sent.");
  });

  test("a refused token still fails the run", async () => {
    const { fetch } = fakeFetch({ "POST /api/ci/blobs/missing": fail(401) });
    await expect(report({ ...input, diff: null, part: "run" }, SITE, fetch, () => {})).rejects.toThrow("401");
  });
});
