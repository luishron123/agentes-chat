import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { coverage, newlyUncovered, unknownCovers } from "./coverage";

const roots: string[] = [];
function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "catalog-coverage-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const KIT_INDEX = `export {
  Button,
  type ButtonProps,
  ButtonGroup as Group,
} from "./components/Button";
export { Dialog, DialogBody, DialogFooter, useUnsavedInDialog } from "./components/Dialog";
export { formatBytes, DEFAULT_ACCENT, Tone } from "./format";
export { type Accent, accentSky } from "@agenteschat/tokens/accent";
export { Menu } from "./components/Menu";
`;

const ROUTES = `export interface FileRoutesByFullPath {
  '/': typeof IndexRoute
  '/settings': typeof SettingsRoute
  '/$org/c/$channel': typeof ChannelRoute
}
export interface FileRoutesByTo {
  '/elsewhere': typeof X
}`;

const base = {
  "packages/ui/src/index.ts": KIT_INDEX,
  "packages/ui/src/components/Button.tsx": "",
  "packages/ui/src/components/Dialog.tsx": "",
  "packages/ui/src/components/Menu/index.tsx": "",
  "packages/ui/src/format.ts": "",
  "apps/web/src/routeTree.gen.ts": ROUTES,
  "apps/web/src/components/Rename.tsx": `import { Button, Dialog } from "@agenteschat/ui";\nexport const R = () => <Dialog open />;`,
  "apps/web/src/components/Rename.test.tsx": `import { Dialog } from "@agenteschat/ui";\n<Dialog />`,
  "apps/web/src/components/Row.tsx": `import { Menu } from "@agenteschat/ui";\nexport const R = () => <Menu>\n</Menu>;`,
  "apps/web/src/components/Local.tsx": `const Menu = () => null;\nexport const L = () => <Menu />;`,
  "apps/web/src/components/Members.tsx": `export const M = () => <MembersSheet open={true} />;`,
  "apps/web/src/components/Plain.tsx": `import { Button } from "@agenteschat/ui";\n<Button />`,
};

describe("coverage", () => {
  test("with no stories everything is uncovered", () => {
    expect(coverage(tree(base))).toEqual({
      kit: { covered: [], uncovered: ["Button", "Dialog", "DialogBody", "DialogFooter", "Group", "Menu"] },
      routes: { covered: [], uncovered: ["/", "/$org/c/$channel", "/settings"] },
      overlays: {
        covered: [],
        uncovered: [
          "apps/web/src/components/Members.tsx",
          "apps/web/src/components/Rename.tsx",
          "apps/web/src/components/Row.tsx",
        ],
      },
      webInDesktop: { covered: [], uncovered: [] },
    });
  });

  test("component, subcomponents and covers in the stories' metas", () => {
    const root = tree({
      ...base,
      "packages/ui/stories/Dialog.stories.tsx": `const meta = {
  title: "Kit/Overlays/Dialog",
  component: Dialog,
  subcomponents: { DialogBody, DialogFooter: DialogFooter },
} satisfies Meta<typeof Dialog>;`,
      "apps/web/stories/settings/Settings.stories.tsx": `const meta = {
  title: "Web/Settings/Settings",
  parameters: { layout: "fullscreen", covers: { route: "/settings", files: ["components/Rename.tsx", "apps/web/src/components/Members.tsx"] } },
};`,
    });
    const c = coverage(root);
    expect(c.kit.covered).toEqual(["Dialog", "DialogBody", "DialogFooter"]);
    expect(c.routes).toEqual({ covered: ["/settings"], uncovered: ["/", "/$org/c/$channel"] });
    expect(c.overlays.uncovered).toEqual(["apps/web/src/components/Row.tsx"]);

    const before = coverage(tree(base));
    expect(newlyUncovered(c, before)).toEqual([]);
    const grown = { ...c, routes: { ...c.routes, uncovered: [...c.routes.uncovered, "/new"] } };
    expect(newlyUncovered(grown, c)).toEqual(["routes: /new"]);
  });
});

test("a story's covers naming a route or a file that does not exist", () => {
  const root = tree({
    ...base,
    "apps/web/stories/Rename.stories.tsx": `const meta = {
  parameters: { covers: { route: "/settings/", files: ["components/Rename.tsx", "components/Gone.tsx"] } },
};`,
  });
  expect(unknownCovers(root)).toEqual(["route: /settings/", "file: apps/web/src/components/Gone.tsx"]);
  expect(unknownCovers(tree(base))).toEqual([]);
});

test("the web app's looks in the desktop app: covered by name, a name that does not exist refused", () => {
  const root = tree({
    ...base,
    "apps/web/src/lib/desktop.ts": "export const inDesktopApp = () => Boolean(window.__agentesDesktop);\n",
    "apps/web/src/components/Bar.tsx": "export function Bar() {\n  return inDesktopApp() && <header />;\n}\n",
    "apps/web/src/desktop.css": 'html[data-desktop="mac"] .bar { padding: 0; }\n',
    "apps/web/stories/desktop/Bar.stories.tsx": `const meta = {
  parameters: { covers: { desktop: ["components/Bar.tsx#Bar", "components/Gone.tsx#Gone"] } },
};`,
  });
  expect(coverage(root).webInDesktop).toEqual({
    covered: ["components/Bar.tsx#Bar"],
    uncovered: ["css/html[data-desktop=mac] .bar"],
  });
  expect(unknownCovers(root)).toEqual(["desktop: components/Gone.tsx#Gone"]);
  const before = { ...coverage(root), webInDesktop: undefined } as unknown as Parameters<typeof newlyUncovered>[1];
  expect(newlyUncovered(coverage(root), before)).toEqual([]);
});
