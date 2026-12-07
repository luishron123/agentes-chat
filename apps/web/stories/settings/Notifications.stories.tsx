import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Notifications",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/SurfaceLink.tsx"] } },
} satisfies Meta;
export default meta;

/** Settings › Notifications, as the workspace's owner sees it. */
export const Notifications: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/notifications`),
  tags: ["long-text"],
};

/** The outside chat app's link dialog, opened by the page's search parameter, on a server that bridges one. */
export const LinkDialog: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/notifications?link=1`, {
  state: { surface: { name: "Example Chat", links: [] } },
  play: async () => {
    await expect(await within(document.body).findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});
