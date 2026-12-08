import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agreement,
  CATALOG,
  type CatalogRun,
  checkedManifest,
  kitOf,
  mergeParent,
  type Pull,
  pullsOfRun,
  readManifest,
  runsForEdit,
  targetOf,
  touchesKit,
} from "./from-main";

const dir = mkdtempSync(join(tmpdir(), "catalog-from-main-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HEAD = "a".repeat(40);
const run: CatalogRun = {
  id: 1,
  event: "pull_request",
  path: CATALOG,
  head_sha: HEAD,
  head_branch: "feat/rounder",
  head_repository: { full_name: "walter/app", owner: { login: "walter" } },
};
const pull = (number: number, over: Partial<Pull> = {}): Pull => ({
  number,
  state: "open",
  body: null,
  head: { sha: HEAD, repo: { full_name: "walter/app" } },
  base: { ref: "main", repo: { full_name: "acme/app" } },
  ...over,
});

describe("which pull requests a run belongs to", () => {
  test("open, same head commit, from the run's repository, into this one's main", () => {
    const pulls = [
      pull(1),
      pull(2, { state: "closed" }),
      pull(3, { head: { sha: "b".repeat(40), repo: { full_name: "walter/app" } } }),
      pull(4, { head: { sha: HEAD, repo: { full_name: "joao/app" } } }),
      pull(5, { base: { ref: "main", repo: { full_name: "other/app" } } }),
      pull(6, { head: { sha: HEAD, repo: null } }),
      pull(7),
      pull(8, { base: { ref: "release", repo: { full_name: "acme/app" } } }),
    ];
    expect(pullsOfRun(run, pulls, "acme/app", "main").map((p) => p.number)).toEqual([1, 7]);
  });

  test("a run whose repository is gone belongs to none", () => {
    expect(pullsOfRun({ ...run, head_repository: null }, [pull(1)], "acme/app", "main")).toEqual([]);
  });

  test("a run of another workflow named Catalog belongs to none", () => {
    expect(pullsOfRun({ ...run, path: ".github/workflows/x.yml" }, [pull(1)], "acme/app", "main")).toEqual([]);
  });
});

describe("the runs an edit recomputes from", () => {
  test("catalog.yml's, of this head commit, from this pull request's repository, in their order", () => {
    const runs = [
      { ...run, id: 1, head_repository: { full_name: "joao/app", owner: { login: "joao" } } },
      { ...run, id: 2, path: ".github/workflows/x.yml" },
      { ...run, id: 3, head_sha: "b".repeat(40) },
      { ...run, id: 4 },
      { ...run, id: 5, head_repository: null },
      { ...run, id: 6 },
    ];
    expect(runsForEdit(runs, pull(1)).map((r) => r.id)).toEqual([4, 6]);
    expect(runsForEdit(runs, pull(1, { head: { sha: HEAD, repo: null } }))).toEqual([]);
  });
});

/** A fake API: answers the paths it knows, throws for any other, and remembers what was asked. */
function api(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const get = async (path: string) => {
    asked.push(path);
    if (!(path in answers)) throw new Error(`404 ${path}`);
    return answers[path];
  };
  return { get, asked };
}

describe("the kit flag", () => {
  test.each([
    [["apps/web/src/App.tsx"], false],
    [["packages/ui/stories/Button.stories.tsx", "packages/ui/package.json"], false],
    [["apps/web/a.ts", "packages/ui/src/Button.tsx"], true],
    [["packages/tokens/colors.json"], true],
    [["xpackages/ui/src/a.ts"], false],
    [[], false],
  ])("%p", (paths, want) => {
    expect(touchesKit(paths)).toBe(want);
  });
});

describe("the kit flag from the pull request's files", () => {
  const files = (n: number, at = "apps/web/src") =>
    Array.from({ length: n }, (_, i) => ({ filename: `${at}/${i}.ts` }));
  const page = (n: number) => `/repos/acme/app/pulls/7/files?per_page=100&page=${n}`;

  test("a full page asks for the next, where a rename out of the kit is found", async () => {
    const { get, asked } = api({
      [page(1)]: files(100),
      [page(2)]: [{ filename: "apps/web/src/Moved.tsx", previous_filename: "packages/ui/src/Moved.tsx" }],
    });
    expect(await kitOf(get, "acme/app", 7)).toBe(true);
    expect(asked).toEqual([page(1), page(2)]);
  });

  test("a short page is the last", async () => {
    const { get, asked } = api({ [page(1)]: files(3) });
    expect(await kitOf(get, "acme/app", 7)).toBe(false);
    expect(asked).toEqual([page(1)]);
  });

  test("more files than the API lists counts as touching the kit", async () => {
    const { get, asked } = api(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [page(i + 1), files(100)])));
    expect(await kitOf(get, "acme/app", 7)).toBe(true);
    expect(asked).toHaveLength(30);
  });
});

describe("the commit main's pictures are compared with", () => {
  const parents = (...shas: string[]) => ({ parents: shas.map((sha) => ({ sha })) });
  test("the first parent of the test merge of this head", () => {
    expect(mergeParent(parents("m".repeat(40), HEAD), HEAD)).toBe("m".repeat(40));
  });
  test.each([
    ["no commit", null],
    ["not a merge", parents(HEAD)],
    ["a merge of another head", parents("m".repeat(40), "b".repeat(40))],
    ["three parents", parents("m".repeat(40), HEAD, "c".repeat(40))],
  ])("none for %s", (_, commit) => {
    expect(mergeParent(commit, HEAD)).toBeNull();
  });

  const MERGE = "e".repeat(40);
  const PARENT = "m".repeat(40);
  const START = "s".repeat(40);
  const atStart = {
    [`/repos/acme/app/compare/main...${HEAD}`]: { status: "diverged", merge_base_commit: { sha: START } },
  };

  test("the test merge's first parent when main is at it or past it", async () => {
    for (const status of ["ahead", "identical"]) {
      const { get } = api({
        [`/repos/acme/app/commits/${MERGE}`]: parents(PARENT, HEAD),
        [`/repos/acme/app/compare/${PARENT}...main`]: { status },
        ...atStart,
      });
      expect(await targetOf(get, "acme/app", MERGE, pull(1))).toBe(PARENT);
    }
  });

  test("the merge base when the test merge's parent is not on main", async () => {
    const { get } = api({
      [`/repos/acme/app/commits/${MERGE}`]: parents(PARENT, HEAD),
      [`/repos/acme/app/compare/${PARENT}...main`]: { status: "behind" },
      ...atStart,
    });
    expect(await targetOf(get, "acme/app", MERGE, pull(1))).toBe(START);
  });

  test("the merge base when the manifest names no test merge of this head, or a commit GitHub doesn't know", async () => {
    const { get } = api({ [`/repos/acme/app/commits/${MERGE}`]: parents(HEAD), ...atStart });
    expect(await targetOf(get, "acme/app", MERGE, pull(1))).toBe(START);
    expect(await targetOf(get, "acme/app", "0".repeat(40), pull(1))).toBe(START);
  });
});

describe("agreement with the status the pull request's run wrote", () => {
  const mine = { state: "success", description: "2 changed that the author did not list" };
  test("agrees", () => {
    expect(agreement(mine, { ...mine })).toBe('Agrees with the status "Pictures".');
  });
  test("disagrees, and prints both", () => {
    const said = agreement(mine, { state: "success", description: "No picture changed" });
    expect(said).toContain('"No picture changed" (success)');
    expect(said).toContain('"2 changed that the author did not list" (success)');
  });
  test("no status to compare with", () => {
    expect(agreement(mine, null)).toContain("not on this commit");
  });
});

const hash = "f".repeat(64);
const good = {
  version: 1,
  commit: "c".repeat(40),
  environment: { chrome: "Chrome/158", os: "linux-x64", fonts: "f1" },
  modes: [{ id: "light-1280", theme: "light", width: 1280, scale: 1, locale: "en" }],
  stories: [
    {
      id: "kit-button--primary",
      title: "Kit/Actions/Button",
      name: "Primary",
      file: "./Button.stories.tsx",
      tags: ["long-text"],
      shots: {
        "light-1280": { hash, width: 10, height: 20 },
        "dark-1280": { hash, width: 10, height: 20, flat: true },
        "light-390": { unstable: true },
        "de-390": { unstable: true, flat: true },
        "dark-390": { error: "Boom\n\tat story" },
      },
    },
  ],
};

describe("the manifest's shape", () => {
  test("a good one reads back as it is", () => {
    expect(checkedManifest(structuredClone(good))).toEqual(good as never);
  });

  test("fields compare.ts does not know are dropped", () => {
    const m = structuredClone(good) as Record<string, unknown> & typeof good;
    m.extra = "x";
    (m.stories[0] as Record<string, unknown>).run = "rm -rf /";
    (m.stories[0]?.shots["light-1280"] as Record<string, unknown>).note = "x";
    expect(checkedManifest(m)).toEqual(good as never);
  });

  const [story] = good.stories;
  const withStory = (over: Record<string, unknown>) => ({ ...good, stories: [{ ...story, ...over }] });
  const withShot = (over: Record<string, unknown>) =>
    withStory({ shots: { "light-1280": { hash, width: 10, height: 20, ...over } } });
  test.each([
    ["not an object", []],
    ["another version", { ...good, version: 2 }],
    ["a commit that is no sha", { ...good, commit: "HEAD" }],
    ["a hash that is no sha-256", withShot({ hash: "aa" })],
    ["a size that is no integer", withShot({ width: 1.5 })],
    ["a theme of its own", { ...good, modes: [{ ...good.modes[0], theme: "sepia" }] }],
    ["a title too long", withStory({ title: "x".repeat(501) })],
    ["a title of two lines", withStory({ title: "X\n::error::forged" })],
    ["a name with a carriage return", withStory({ name: "X\rAgrees" })],
    ["a mode with a line break", withStory({ shots: { "m\n## Pictures": { hash, width: 1, height: 1 } } })],
    ["an error with a carriage return", withStory({ shots: { m: { error: "boom\r## Pictures" } } })],
    ["an environment with a line break", { ...good, environment: { ...good.environment, os: "linux\nx" } }],
    ["tags that are no list", withStory({ tags: "a" })],
    ["too many stories", { ...good, stories: Array(50_001).fill(story) }],
    ["a shot that is nothing", withStory({ shots: { "de-390": 3 } })],
  ])("throws for %s", (_, manifest) => {
    expect(() => checkedManifest(manifest)).toThrow("The run's manifest");
  });
});

describe("reading the manifest from the artifact's zip", () => {
  const zipOf = (name: string, files: Record<string, string>) => {
    const from = join(dir, `${name}-files`);
    mkdirSync(from);
    for (const [file, body] of Object.entries(files)) writeFileSync(join(from, file), body);
    const zip = join(dir, `${name}.zip`);
    expect(spawnSync("zip", ["-q", zip, ...Object.keys(files)], { cwd: from }).status).toBe(0);
    return zip;
  };
  test("only manifest.json, within the limit", () => {
    expect(readManifest(zipOf("good", { "manifest.json": '{"a":1}', "summary.md": "x" }))).toEqual({ a: 1 });
  });
  test("refuses an entry over the limit", () => {
    expect(() => readManifest(zipOf("big", { "manifest.json": `"${"x".repeat(100)}"` }), 50)).toThrow("more than 50");
  });
  test("refuses a zip with no manifest", () => {
    expect(() => readManifest(zipOf("none", { "diff.json": "{}" }))).toThrow("not in the zip");
  });
});
