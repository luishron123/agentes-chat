import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { meWithRole } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Routines",
  parameters: { covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx"] } },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/routines`;
const page = () => within(document.body);

/** Scheduled, event-driven and paused routines in one list. */
export const List: StoryObj = screen(path);

/** A member whose roles give no extra rights: no New routine. */
export const MemberWithoutExtraRights: StoryObj = screen(path, {
  state: (s) => {
    meWithRole(s, []);
    return s;
  },
});

export const NewRoutineDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New routine" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A row opened: its details, with the Runs tab beside them. */
export const RoutineDetails: StoryObj = screen(path, {
  play: async () => {
    const row = await page().findByText("Weekly summary", {}, { timeout: 5000 });
    await userEvent.click(row);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const Exceptions: StoryObj = screen(path, {
  play: async () => {
    await userEvent.click(await page().findByRole("radio", { name: /Exceptions/ }, { timeout: 5000 }));
  },
});
