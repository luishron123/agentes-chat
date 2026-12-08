import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/AI accounts/Connectors",
  parameters: {
    covers: {
      route: "/org/$orgId/connectors",
      files: [
        "components/ConnectorStore.tsx",
        "components/ConnectorCatalog.tsx",
        "components/Connectors.tsx",
        "components/ConnectFlow.tsx",
        "components/ConnectedRow.tsx",
        "components/ReconnectPill.tsx",
        "pages/settings-sections.ts",
      ],
    },
  },
} satisfies Meta;
export default meta;

const STORE = `/org/${ORG_ID}/connectors`;
const SETTINGS = `/org/${ORG_ID}/settings/connectors`;

/** The seeded GitHub connection's own page in Settings. */
const GITHUB = `${SETTINGS}?service=on:conn-gh`;

/** The store: featured services, the categories, what is already connected. */
export const Store: StoryObj = screen(STORE, {});

/** A connected service's page: its account, who uses it, what agents can do with it. */
export const ServicePage: StoryObj = screen(GITHUB, {});

/** A connected service as the store shows it. */
export const StoreServiceConnected: StoryObj = screen(`${STORE}?service=github`, {});

/** A service not connected yet: its page offers the connect button. */
export const ServicePageNotConnected: StoryObj = screen(`${STORE}?service=sentry`, {});

/** A connection whose sign-in ended: it asks to be reconnected. */
export const NeedsReconnect: StoryObj = screen(GITHUB, {
  state: (s: FakeState) => {
    const github = s.connections[0];
    if (github) github.status = "needs_reconnect";
    return s;
  },
});

/** A connection with a name that does not fit. */
export const LongName: StoryObj = {
  ...screen(SETTINGS, {
    state: (s) => {
      const github = s.connections[0];
      if (github)
        github.label = "Engineering repositories for the whole company, including every archived and forked project";
      return s;
    },
  }),
  tags: ["long-text"],
};

/** Settings, Connectors, with nothing connected. */
export const SettingsEmpty: StoryObj = screen(SETTINGS, {
  state: (s) => {
    s.connections = [];
    s.scopes = {};
    return s;
  },
});

const openMenu = async () => {
  const page = within(document.body);
  await userEvent.click(await page.findByRole("button", { name: "More for GitHub" }, { timeout: 5000 }));
  return page.findByRole("menu", {}, { timeout: 5000 });
};

/** A connection's menu, open. */
export const ConnectionMenu: StoryObj = screen(GITHUB, {
  play: async () => {
    await openMenu();
  },
});

/** Renaming a connection. */
export const Rename: StoryObj = screen(GITHUB, {
  play: async () => {
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Rename" }));
    await expect(await within(document.body).findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Disconnecting a connection asks first. */
export const Disconnect: StoryObj = screen(GITHUB, {
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: "Disconnect GitHub" }, { timeout: 5000 }));
    await expect(await page.findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Connecting a service from its page: the connect flow. */
export const Connect: StoryObj = screen(`${STORE}?service=sentry`, {
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: "Connect Sentry" }, { timeout: 5000 }));
    await page.findAllByRole("dialog", {}, { timeout: 5000 });
  },
});
