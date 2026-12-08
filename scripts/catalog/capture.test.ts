import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "../geometry/check";
import {
  capture,
  type Manifest,
  openTab,
  pngSize,
  type Shot,
  serve,
  storiesOf,
  storyUrl,
  takesOf,
  trimmed,
} from "./capture";
import { compare } from "./compare";
import { LONG_TEXT, MODES, modesFor } from "./modes";
import { contentBox, decode } from "./png";

const SITE = join(import.meta.dir, "fixture");
const HANG = "fixture-hang--forever";
/** Every fixture story but the one that hangs, which has a test of its own. */
const STEADY = storiesOf(JSON.parse(readFileSync(join(SITE, "index.json"), "utf8")))
  .map((s) => s.id)
  .filter((id) => id !== HANG);
/** The first test's capture of the steady stories, for the hang test to compare with. */
let steady: Manifest | undefined;

test("the stories of an index: no docs pages, narrowed by id or by title and name, or to exact ids", () => {
  const index = JSON.parse(readFileSync(join(SITE, "index.json"), "utf8"));
  expect(storiesOf(index).map((s) => s.id)).not.toContain("fixture-plain--docs");
  expect(storiesOf(index)).toHaveLength(15);
  expect(storiesOf(index, "Fixture/Motion/*").map((s) => s.id)).toEqual([
    "fixture-motion--animated",
    "fixture-motion--restless",
  ]);
  expect(storiesOf(index, "fixture-menu--*").map((s) => s.id)).toEqual(["fixture-menu--open"]);
  expect(
    storiesOf(index, undefined, ["fixture-menu--open", "fixture-plain--docs", "fixture-menu"]).map((s) => s.id),
  ).toEqual(["fixture-menu--open"]);
  expect(storiesOf(index, "Fixture/Motion/*", ["fixture-motion--animated", "fixture-menu--open"])).toHaveLength(1);
});

test("a story's page carries its theme, and its language when it isn't English", () => {
  expect(storyUrl("http://x", "kit-button--primary", MODES[1] as (typeof MODES)[number])).toBe(
    "http://x/iframe.html?id=kit-button--primary&viewMode=story&globals=theme:dark",
  );
  expect(storyUrl("http://x", "a--b", LONG_TEXT)).toEndWith("globals=theme:light;locale:de");
});

test("a window of its own size is pictured on a desktop only, one that ignores the theme in light only", () => {
  const ids = (tags: string[]) => modesFor(tags).map((m) => m.id);
  expect(ids([])).toEqual(["light-1280", "dark-1280", "light-390", "dark-390"]);
  expect(ids(["long-text"])).toEqual(["light-1280", "dark-1280", "light-390", "dark-390", "de-390"]);
  expect(ids(["fixed-size"])).toEqual(["light-1280", "dark-1280"]);
  expect(ids(["fixed-size", "long-text"])).toEqual(["light-1280", "dark-1280", "de-1280"]);
  expect(ids(["fixed-size", "one-theme", "long-text"])).toEqual(["light-1280", "de-1280"]);
  expect(ids(["one-theme"])).toEqual(["light-1280", "light-390"]);
  expect(modesFor(["fixed-size", "long-text"]).at(-1)).toMatchObject({ width: 1280, locale: "de", theme: "light" });
});

test("a PNG's size from its header", () => {
  const png = new Uint8Array(24);
  new DataView(png.buffer).setUint32(16, 390);
  new DataView(png.buffer).setUint32(20, 844);
  expect(pngSize(png)).toEqual({ width: 390, height: 844 });
});

test("a trimmed box: whole CSS px outward of what is drawn at scale 2, 24 px around, never past the first box", () => {
  const clip = { x: 0, y: 10, width: 390, height: 300 };
  expect(trimmed(clip, { x: 61, y: 61, width: 99, height: 40 }, 2)).toEqual({ x: 6, y: 16, width: 98, height: 69 });
  expect(trimmed(clip, { x: 4, y: 0, width: 760, height: 590 }, 2)).toBeNull();
  expect(trimmed(clip, "flat", 2)).toBeNull();
  expect(trimmed(clip, null, 2)).toBeNull();
});

test("a trimmed box saves 8 CSS px or more on some side, or the first box stays", () => {
  const clip = { x: 0, y: 0, width: 100, height: 100 };
  // At scale 1 with no margin: 7 px of page right of what is drawn, then 8.
  expect(trimmed(clip, { x: 0, y: 0, width: 93, height: 100 }, 1, 0)).toBeNull();
  expect(trimmed(clip, { x: 0, y: 0, width: 92, height: 100 }, 1, 0)).toEqual({ x: 0, y: 0, width: 92, height: 100 });
});

test("the catalog's scripts are kept by the browser, its page and index are read fresh", async () => {
  const server = serve(import.meta.dir);
  try {
    const header = async (path: string) =>
      (await fetch(`http://127.0.0.1:${server.port}${path}`)).headers.get("cache-control");
    expect(await header("/capture.ts")).toBe("public, max-age=31536000, immutable");
    expect(await header("/fixture/iframe.html")).toBe("no-store");
    expect(await header("/fixture/index.json")).toBe("no-store");
  } finally {
    server.stop(true);
  }
});

test("the fixture catalog: the same hashes twice, the broken and the restless recorded, portals and themes seen", async () => {
  const outs = [mkdtempSync(join(tmpdir(), "catalog-a-")), mkdtempSync(join(tmpdir(), "catalog-b-"))];
  try {
    const started = Date.now();
    const a = await capture({ site: SITE, out: outs[0] as string, ids: STEADY, browsers: 2 });
    const pictures = a.stories.reduce((n, s) => n + Object.keys(s.shots).length, 0);
    console.log(
      `${pictures} pictures in ${Date.now() - started} ms, ${Math.round((Date.now() - started) / pictures)} ms each`,
    );
    const b = await capture({ site: SITE, out: outs[1] as string, ids: STEADY, browsers: 2 });
    steady = a;
    // But for the story drawn from the page's clock, another look on every load. The one that prints the page's own
    // address is among the same: the catalog is served on the same port each time.
    const shots = (m: Manifest) =>
      Object.fromEntries(m.stories.filter((s) => s.id !== "fixture-phase--now").map((s) => [s.id, s.shots]));
    // A restless story is unstable each time, its two pictures in a row differing somewhere else each time.
    const alike = (m: Manifest) =>
      Object.fromEntries(
        Object.entries(shots(m)).map(([id, by]) => [
          id,
          Object.fromEntries(
            Object.entries(by).map(([mode, shot]) => [mode, "unstable" in shot ? { unstable: true } : shot]),
          ),
        ]),
      );
    expect(alike(b)).toEqual(alike(a));
    expect(shots(a)["fixture-where--host"]?.["light-1280"]).toHaveProperty("hash");

    const by = shots(a);
    const hash = (id: string, mode: string) => (by[id]?.[mode] as { hash: string } | undefined)?.hash;
    for (const id of [
      "fixture-plain--plain",
      "fixture-part--small",
      "fixture-empty--nothing",
      "fixture-shell--screen",
      "fixture-motion--animated",
      "fixture-canvas--random",
      "fixture-menu--open",
      "fixture-card--window",
      "fixture-card--alone",
      "fixture-field--focused",
    ]) {
      for (const mode of MODES) {
        expect(existsSync(join(outs[0] as string, "pictures", `${hash(id, mode.id)}.png`))).toBe(true);
      }
    }
    for (const mode of MODES) {
      expect(by["fixture-broken--throws"]?.[mode.id]).toEqual({ error: expect.stringContaining("Acme exploded") });
      // Both pictures in a row are kept, and where they differ.
      expect(by["fixture-motion--restless"]?.[mode.id]).toEqual({
        unstable: true,
        differs: {
          x: expect.any(Number),
          y: expect.any(Number),
          width: expect.any(Number),
          height: expect.any(Number),
          pixels: expect.any(Number),
        },
      });
      for (const take of takesOf(join(outs[0] as string, "pictures"), "fixture-motion--restless", mode.id)) {
        expect(existsSync(take)).toBe(true);
      }
    }
    expect(hash("fixture-plain--plain", "light-1280")).not.toBe(hash("fixture-plain--plain", "dark-1280"));
    expect(Object.keys(by["fixture-plain--plain"] ?? {})).toContain("de-390");
    expect(Object.keys(by["fixture-menu--open"] ?? {})).not.toContain("de-390");

    // The menu opens outside the root, down to 640 px and right to 320 px, and the picture reaches it, with its margin.
    const menu = by["fixture-menu--open"]?.["light-1280"] as Extract<Shot, { hash: string }>;
    expect(menu).toMatchObject({ height: 640 + 24, width: 320 + 24 });
    const plain = by["fixture-plain--plain"]?.["light-1280"] as Extract<Shot, { hash: string }>;
    expect(plain.height).toBeLessThan(400);

    type Taken = Extract<Shot, { hash: string }>;
    const part = by["fixture-part--small"]?.["light-1280"] as Taken;
    expect(part.width).toBeLessThan(1280);
    const drawn = contentBox(decode(readFileSync(join(outs[0] as string, "pictures", `${part.hash}.png`))));
    expect(drawn).toEqual({ x: 24, y: 24, width: part.width - 48, height: part.height - 48 });

    // Nothing drawn: flat, and kept whole, which also shows the phone's scale of 2.
    expect(by["fixture-empty--nothing"]?.["light-1280"]).toMatchObject({ width: 1280, flat: true });
    expect(by["fixture-empty--nothing"]?.["light-390"]).toMatchObject({ width: 390 * 2, flat: true });
    expect(by["fixture-plain--plain"]?.["light-1280"]).not.toHaveProperty("flat");

    // The shell's corners differ, and its pane's content below the window is not on the page.
    expect(by["fixture-shell--screen"]?.["light-1280"]).toMatchObject({ width: 1280, height: 800 });
    expect(by["fixture-shell--screen"]?.["light-390"]).toMatchObject({ width: 390 * 2, height: 844 * 2 });

    // The same card on one colour: a whole window when it says so, else trimmed to the card and its margin.
    expect(by["fixture-card--window"]?.["light-1280"]).toMatchObject({ width: 1280, height: 800 });
    expect(by["fixture-card--window"]?.["light-390"]).toMatchObject({ width: 390 * 2, height: 844 * 2 });
    expect(by["fixture-card--alone"]?.["light-1280"]).toMatchObject({ width: 200 + 48, height: 120 + 48 });

    // The page the focused field scrolled sideways is pictured from its left edge: the field's red start is in it.
    const field = by["fixture-field--focused"]?.["light-390"] as Taken;
    expect(field).not.toHaveProperty("flat");
    const image = decode(readFileSync(join(outs[0] as string, "pictures", `${field.hash}.png`)));
    const red = (x: number, y: number) => {
      const i = (y * image.width + x) * image.channels;
      return image.pixels[i] === 0xcc && image.pixels[i + 1] === 0x33 && image.pixels[i + 2] === 0x33;
    };
    expect(Array.from({ length: 100 }, (_, x) => red(x, image.height >> 1)).some(Boolean)).toBe(true);

    expect(a.environment.chrome).toMatch(/Chrome/);
    expect(a.modes.map((m) => m.id)).toEqual([...MODES.map((m) => m.id), "de-390"]);
  } finally {
    for (const out of outs) rmSync(out, { recursive: true, force: true });
  }
}, 240_000);

test("a story that hangs its page is broken in every mode, its Chrome is replaced when it stops answering too, and every story after it is pictured as in a steady run", async () => {
  // Its own temporary folder: the Chrome profiles in it tell this run's Chromes from any other on the machine.
  const tmp = mkdtempSync(join(tmpdir(), "catalog-hang-"));
  const chromes = () =>
    Bun.spawnSync(["ps", "-axww", "-o", "pid,command"])
      .stdout.toString()
      .split("\n")
      .filter((line) => line.includes(tmp));
  // A browser, not one of its renderers or helpers.
  const browserPids = () =>
    chromes()
      .filter((line) => line.includes("--remote-debugging-port") && !line.includes("--type="))
      .map((line) => Number.parseInt(line, 10));
  try {
    const want = steady ?? (await capture({ site: SITE, out: join(tmp, "steady"), ids: STEADY, browsers: 2 }));
    // The hang first in id order, so its four modes take the four browsers before anything else; the steady stories
    // after it, each in a tab that replaced a hung one.
    const after = STEADY.filter((id) => id > HANG && !["fixture-phase--now", "fixture-motion--restless"].includes(id));
    writeFileSync(join(tmp, "ids.txt"), [HANG, ...after].join("\n"));
    const started = Date.now();
    const run = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "capture.ts"),
        "--site",
        SITE,
        "--out",
        join(tmp, "out"),
        "--ids",
        join(tmp, "ids.txt"),
        "--browsers",
        "4",
      ],
      { env: { ...process.env, TMPDIR: tmp, CATALOG_SETTLE_MS: "2000" }, stdout: "pipe", stderr: "inherit" },
    );
    // While all four hang, one browser itself stops answering: closing its tab fails, and it is killed and replaced.
    const seen = new Set<number>();
    let stopped: number | undefined;
    let fourAt = 0;
    while (run.exitCode === null) {
      for (const pid of browserPids()) seen.add(pid);
      if (!fourAt && seen.size === 4) fourAt = Date.now();
      if (fourAt && !stopped && Date.now() - fourAt > 3_000) {
        stopped = [...seen][0] as number;
        process.kill(stopped, "SIGSTOP");
      }
      await Bun.sleep(200);
    }
    expect(await run.exited).toBe(0);
    const took = Date.now() - started;
    console.log(`${(await new Response(run.stdout).text()).trim()}; the whole run took ${took} ms`);
    // Two seconds to settle and 30 more for the page to answer: one limit, as the four modes hang side by side, and
    // a few seconds more for the browser that is replaced.
    expect(took).toBeLessThan(90_000);
    expect(stopped).toBeDefined();
    expect(seen.size).toBeGreaterThanOrEqual(5);

    const manifest = JSON.parse(readFileSync(join(tmp, "out", "manifest.json"), "utf8")) as Manifest;
    const hang = manifest.stories.find((s) => s.id === HANG);
    expect(Object.keys(hang?.shots ?? {})).toHaveLength(MODES.length);
    for (const shot of Object.values(hang?.shots ?? {})) {
      expect(shot).toEqual({ error: "The page stopped answering: no picture after 32 s" });
    }
    // At the size of each one's mode, the replaced browser's too.
    const shots = (m: Manifest) =>
      Object.fromEntries(m.stories.filter((s) => after.includes(s.id)).map((s) => [s.id, s.shots]));
    expect(Object.keys(shots(manifest))).toEqual(after);
    expect(shots(manifest)).toEqual(shots(want));

    // No Chrome of this run is left, the one killed for not answering included.
    let left: string[] = [];
    for (let i = 0; i < 50; i++) {
      left = chromes();
      if (!left.length) break;
      await Bun.sleep(100);
    }
    expect(left).toEqual([]);
  } finally {
    for (const line of chromes()) {
      try {
        process.kill(Number.parseInt(line, 10), "SIGKILL");
      } catch {
        // Gone already.
      }
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}, 180_000);

test("a story that looks different on every load seems changed, a slowed second take says unstable, and retakes don't change that", async () => {
  const outs = ["base-", "head-", "again-", "retaken-"].map((p) => mkdtempSync(join(tmpdir(), `catalog-${p}`)));
  const [baseOut, headOut, againOut, retakenOut] = outs as [string, string, string, string];
  try {
    const ids = ["fixture-phase--now", "fixture-part--small"];
    const base = await capture({ site: SITE, out: baseOut, ids, browsers: 2 });
    const head = await capture({ site: SITE, out: headOut, ids, browsers: 2 });
    const first = compare(head, base, null, true);
    expect(new Set(first.changed.map((x) => x.story))).toEqual(new Set(["fixture-phase--now"]));
    expect(first.unstable).toEqual([]);

    const again = await capture({
      site: SITE,
      out: againOut,
      ids,
      slow: 4,
      browsers: 2,
      first: join(headOut, "manifest.json"),
    });
    expect(again.stories.map((s) => s.id)).toEqual(["fixture-part--small", "fixture-phase--now"]);
    // A slower CPU leaves a steady picture as it was.
    expect(again.stories[0]?.shots).toEqual(head.stories.find((s) => s.id === "fixture-part--small")?.shots);
    // The take that differs from the first says where, and both are kept, the first take's first.
    const phase = head.stories.find((s) => s.id === "fixture-phase--now")?.shots ?? {};
    let kept = 0;
    for (const [mode, shot] of Object.entries(again.stories[1]?.shots ?? {})) {
      const before = phase[mode] as Extract<Shot, { hash: string }>;
      if (!("hash" in shot) || shot.hash === before.hash) continue;
      expect(shot.differs?.pixels).toBeGreaterThan(0);
      const [one, two] = takesOf(join(againOut, "pictures"), "fixture-phase--now", mode);
      expect(readFileSync(one)).toEqual(readFileSync(join(headOut, "pictures", `${before.hash}.png`)));
      expect(readFileSync(two)).toEqual(readFileSync(join(againOut, "pictures", `${shot.hash}.png`)));
      kept++;
    }
    expect(kept).toBeGreaterThan(0);
    const d = compare(head, base, null, true, again);
    expect(d.changed).toEqual([]);
    expect(d.unstable).toEqual(first.changed.map(({ story, mode }) => ({ story, mode })));
    expect(d.state).toBe("none");

    // A take that repeats the first is not taken again; one that never repeats is, as many times as asked, and is
    // kept with the first take's picture.
    const retaken = await capture({
      site: SITE,
      out: retakenOut,
      ids,
      browsers: 2,
      first: join(headOut, "manifest.json"),
      retakes: 2,
    });
    expect(retaken.stories[0]?.shots).toEqual(head.stories.find((s) => s.id === "fixture-part--small")?.shots);
    for (const [mode, shot] of Object.entries(retaken.stories[1]?.shots ?? {})) {
      const before = phase[mode] as Extract<Shot, { hash: string }>;
      expect(shot).toMatchObject({ retakes: 2, differs: { pixels: expect.any(Number) } });
      const [one, two] = takesOf(join(retakenOut, "pictures"), "fixture-phase--now", mode);
      expect(readFileSync(one)).toEqual(readFileSync(join(headOut, "pictures", `${before.hash}.png`)));
      expect(existsSync(two)).toBe(true);
    }
    const r = compare(head, base, null, true, retaken);
    expect(r.changed).toEqual([]);
    expect(r.unstable).toEqual(d.unstable);
  } finally {
    for (const out of outs) rmSync(out, { recursive: true, force: true });
  }
}, 180_000);

test("a slowed tab runs the same work several times slower", async () => {
  const profile = mkdtempSync(join(tmpdir(), "catalog-chrome-"));
  const browser = await launch(findChrome(), profile);
  try {
    const busy = `(() => {
      const start = performance.now();
      let x = 0;
      for (let i = 0; i < 2e7; i++) x = (x + i * 7) % 1009;
      return performance.now() - start + x * 0;
    })()`;
    const time = async (slow: number) => {
      const tab = await openTab(browser, slow);
      await tab.run(busy);
      return Math.min(await tab.run<number>(busy), await tab.run<number>(busy));
    };
    expect((await time(4)) / (await time(1))).toBeGreaterThan(2);
  } finally {
    browser.close();
    rmSync(profile, { recursive: true, force: true });
  }
}, 60_000);
