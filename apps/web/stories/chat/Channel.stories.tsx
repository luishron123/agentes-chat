import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ENG_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Chat/Channel",
  parameters: { covers: { route: "/org/$orgId/c/$channelId", files: ["pages/ChannelPage.tsx"] } },
} satisfies Meta;
export default meta;

/** #eng as Walter sees it: João asks Ada, Ada answers and asks to merge the fix. */
export const Messages: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  play: async () => {
    const [answer] = await within(document.body).findAllByText(/^Found it:/);
    await expect(answer).toBeVisible();
  },
});
