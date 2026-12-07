import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Access",
  parameters: { covers: { route: "/org/$orgId/settings/$section" } },
} satisfies Meta;
export default meta;

/** Settings › Access, as the workspace's owner sees it. */
export const Access: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/access`), tags: ["long-text"] };
