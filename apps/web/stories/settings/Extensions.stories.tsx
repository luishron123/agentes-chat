import type { Meta, StoryObj } from "@storybook/react-vite";
import { ENG_ID, ORG_ID, screen } from "../app";
import { dialogOpen, openMenu, press, pressRow } from "../plays";

const meta = {
  title: "Web/Settings/Extensions",
  parameters: {
    covers: {
      route: "/org/$orgId/extensions",
      files: [
        "pages/ExtensionsPage.tsx",
        "components/extensions/PluginDialog.tsx",
        "components/extensions/BrowserProxyControl.tsx",
        "components/extensions/BrowserProxyDialog.tsx",
        "components/extensions/ShortcutPicker.tsx",
        "components/extensions/useDraftShortcuts.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;
const path = `/org/${ORG_ID}/extensions`;
export const Plugins: StoryObj = { ...screen(path), tags: ["long-text"] };
export const Modules: StoryObj = screen(path, {
  play: async () => {
    await press("Modules", "tab");
  },
});
export const Options: StoryObj = screen(path, {
  play: async () => {
    await openMenu("Options for Reply shortcuts");
  },
});
export const Remove: StoryObj = screen(path, {
  play: async () => {
    await openMenu("Options for Reply shortcuts");
    await press("Remove", "menuitem");
    await dialogOpen();
  },
});
export const Editor: StoryObj = screen(path, {
  play: async () => {
    await press("Add shortcuts");
    await dialogOpen();
  },
});

const withPack: NonNullable<NonNullable<Parameters<typeof screen>[1]>["prepare"]> = (api) =>
  api.orgs.editExtensions(ORG_ID, {
    expectedRevision: 0,
    command: {
      kind: "install",
      pack: {
        schemaVersion: 1,
        version: "1.0.0",
        id: "writing",
        name: "Writing",
        actions: [
          { id: "summary", label: "Summarize", text: "Summarize this text in two paragraphs." },
          { id: "review", label: "Proofread", text: "Highlight claims that need a source." },
        ],
      },
    },
  });

export const Installed: StoryObj = screen(path, { prepare: withPack });
export const TextShortcuts: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: withPack,
  play: async () => {
    await openMenu(/^Add$/);
    await press("Text shortcuts", "menuitem");
    await dialogOpen("Text shortcuts");
  },
});

const openProxies = async () => {
  await pressRow("Browser proxies");
  await dialogOpen("Browser proxies");
};
export const EmptyBrowserProxies: StoryObj = screen(path, { play: openProxies });
export const SavedBrowserProxies: StoryObj = screen(path, {
  prepare: async (api) => {
    const routes = api.browserProxies;
    if (!routes) throw new Error("No browser proxy fixture");
    const row = await routes.add(ORG_ID, { name: "Office", url: "https://proxy.example" });
    await routes.assign(ORG_ID, {
      kind: "profile",
      id: "team",
      machineId: "computer",
      revision: null,
      proxyId: row.id,
    });
  },
  play: openProxies,
});
export const AddBrowserProxy: StoryObj = screen(path, {
  play: async () => {
    await openProxies();
    await press("Add proxy");
    await dialogOpen("Add proxy");
  },
});
