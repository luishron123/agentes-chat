/**
 * What exists in code with no story: the kit's components, the web app's routes, the web app's files that open a
 * dialog, a menu, a popover or a sheet, and where the web app looks different inside the desktop app
 * (`desktop-looks.ts`).
 *
 *   bun scripts/catalog/coverage.ts --out <file> [--base <file>] [--enforce]
 *
 * Kit stories cover what their meta names in `component` and `subcomponents`; screen stories what their meta names in
 * `parameters.covers: { route?: string; files?: string[]; desktop?: string[] }` (paths from the repository's root or
 * from apps/web/src; `desktop` names what `desktopLooks` lists).
 * With `--base` it prints what is uncovered here and wasn't there, and with `--enforce` fails on it. It fails when a
 * story's `covers` names a route or a file that does not exist.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { desktopCovers, desktopLooks } from "./desktop-looks";

export type Coverage = Record<
  "kit" | "routes" | "overlays" | "webInDesktop",
  { covered: string[]; uncovered: string[] }
>;

const KIT = "packages/ui/src";
const WEB = "apps/web/src";
const STORIES = ["packages/ui/stories", "apps/web/stories"];
const OVERLAYS = ["Dialog", "DetailsDialog", "Menu", "MoreMenu", "Popover"];

const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const scan = (root: string, dir: string, pattern: string) =>
  existsSync(join(root, dir))
    ? [...new Bun.Glob(pattern).scanSync(join(root, dir))].map((f) => `${dir}/${f}`).sort()
    : [];

/** The React components the kit exports: capitalized names re-exported from its `.tsx` modules. */
export function kitComponents(root: string) {
  const index = read(root, `${KIT}/index.ts`);
  const found = new Set<string>();
  for (const [, list, from] of index.matchAll(/export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    if (!from?.startsWith(".")) continue;
    const base = join(KIT, from);
    if (!existsSync(join(root, `${base}.tsx`)) && !existsSync(join(root, base, "index.tsx"))) continue;
    for (const part of (list ?? "").split(",")) {
      const name =
        part
          .trim()
          .split(/\s+as\s+/)
          .at(-1) ?? "";
      if (/^[A-Z](?=\w*[a-z])\w*$/.test(name)) found.add(name);
    }
  }
  return [...found].sort();
}

export function routes(root: string) {
  const tree = read(root, `${WEB}/routeTree.gen.ts`);
  const block = /interface FileRoutesByFullPath\s*\{([^}]*)\}/.exec(tree)?.[1] ?? "";
  return [...block.matchAll(/^\s*['"]([^'"]+)['"]\s*:/gm)].map((m) => m[1] as string).sort();
}

/** The web app's files that render the kit's dialogs, menus or popovers, or a sheet. */
export function overlayFiles(root: string) {
  return scan(root, WEB, "**/*.tsx")
    .filter((f) => !/\.test\.tsx$/.test(f))
    .filter((f) => {
      const source = read(root, f);
      if (/<[A-Z]\w*Sheet[\s/>]/.test(source)) return true;
      const fromKit = /import\s*\{([^}]*)\}\s*from\s*["']@agenteschat\/ui["']/.exec(source)?.[1] ?? "";
      return OVERLAYS.some(
        (name) => new RegExp(`\\b${name}\\b`).test(fromKit) && new RegExp(`<${name}[\\s/>]`).test(source),
      );
    });
}

/** What the stories' metas name. */
export function covered(root: string) {
  const components = new Set<string>();
  const routes = new Set<string>();
  const files = new Set<string>();
  const desktop = new Set<string>();
  for (const dir of STORIES) {
    for (const file of scan(root, dir, "**/*.stories.tsx")) {
      const source = read(root, file);
      for (const [, name] of source.matchAll(/\bcomponent:\s*(\w+)/g)) components.add(name as string);
      for (const [, list] of source.matchAll(/\bsubcomponents:\s*\{([^}]*)\}/g)) {
        for (const part of (list ?? "").split(",")) {
          const name = part.split(":")[0]?.trim();
          if (name) components.add(name);
        }
      }
      for (const [, covers] of source.matchAll(/\bcovers:\s*\{([^}]*)\}/g)) {
        for (const name of desktopCovers(covers ?? "")) desktop.add(name);
        const route = /\broute:\s*["']([^"']+)["']/.exec(covers ?? "")?.[1];
        if (route) routes.add(route);
        const list = /\bfiles:\s*\[([^\]]*)\]/.exec(covers ?? "")?.[1] ?? "";
        for (const [, path] of list.matchAll(/["']([^"']+)["']/g)) {
          files.add(path?.startsWith("apps/") ? path : `${WEB}/${path?.replace(/^\.?\//, "")}`);
        }
      }
    }
  }
  return { components, routes, files, desktop };
}

const split = (all: string[], have: Set<string>) => ({
  covered: all.filter((x) => have.has(x)),
  uncovered: all.filter((x) => !have.has(x)),
});

export function coverage(root: string): Coverage {
  const have = covered(root);
  return {
    kit: split(kitComponents(root), have.components),
    routes: split(routes(root), have.routes),
    overlays: split(overlayFiles(root), have.files),
    webInDesktop: split(desktopLooks(root).seen, have.desktop),
  };
}

/**
 * What the stories' `covers` name that does not exist: a route not in the route tree, a file not in the repository, a
 * desktop look `desktopLooks` doesn't list.
 */
export function unknownCovers(root: string) {
  const have = covered(root);
  const known = new Set(routes(root));
  const looks = desktopLooks(root);
  const desktop = new Set([...looks.seen, ...looks.unseen]);
  return [
    ...[...have.routes].filter((r) => !known.has(r)).map((r) => `route: ${r}`),
    ...[...have.files].filter((f) => !existsSync(join(root, f))).map((f) => `file: ${f}`),
    ...[...have.desktop].filter((d) => !desktop.has(d)).map((d) => `desktop: ${d}`),
  ];
}

/** What is uncovered now and wasn't before: new code with no story. */
export function newlyUncovered(now: Coverage, base: Coverage) {
  return (["kit", "routes", "overlays", "webInDesktop"] as const).flatMap((k) => {
    // A base from before a group existed has nothing to compare it with.
    if (!base[k]) return [];
    const before = new Set(base[k].uncovered);
    return now[k].uncovered.filter((x) => !before.has(x)).map((x) => `${k}: ${x}`);
  });
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { out: { type: "string" }, base: { type: "string" }, enforce: { type: "boolean" } },
  });
  if (!values.out) throw new Error("Usage: coverage.ts --out <file> [--base <file>] [--enforce]");
  const now = coverage(join(import.meta.dir, "../.."));
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(now, null, 2)}\n`);
  const count = (k: keyof Coverage) => `${now[k].covered.length} of ${now[k].covered.length + now[k].uncovered.length}`;
  console.log(
    `Stories cover kit components ${count("kit")}, routes ${count("routes")}, overlay files ${count("overlays")}, web app looks in the desktop app ${count("webInDesktop")}`,
  );
  for (const look of now.webInDesktop.uncovered) console.log(`  a desktop look with no story: ${look}`);
  const unknown = unknownCovers(join(import.meta.dir, "../.."));
  for (const line of unknown) console.log(`  a story covers what does not exist, ${line}`);
  if (unknown.length) process.exitCode = 1;
  if (values.base) {
    const fresh = newlyUncovered(now, JSON.parse(readFileSync(values.base, "utf8")));
    for (const line of fresh) console.log(`  new with no story: ${line}`);
    if (fresh.length && values.enforce) process.exitCode = 1;
  }
}
