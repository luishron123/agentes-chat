import type { ApiClient, CalendarEventInput } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Calendar",
  parameters: {
    covers: {
      route: "/org/$orgId/calendar",
      files: [
        "pages/CalendarPage.tsx",
        "components/calendar/EventDialog.tsx",
        "components/calendar/EventChip.tsx",
        "components/calendar/MonthView.tsx",
        "components/calendar/SeriesPrompt.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/calendar`;
const page = () => within(document.body);

/** The week: events, and the due dates of tasks. */
export const Week: StoryObj = screen(path);

/** A day with nothing on it. */
export const QuietDay: StoryObj = screen(`${path}?day=2027-03-03`);

/** The side panel opened: an agent's event proposal above the month, on its day (a phone shows one day). */
export const PanelWithProposal: StoryObj = screen(`${path}?day=2026-10-15`, {
  play: async () => {
    const [toggle] = await page().findAllByRole("button", { name: "Show panel" }, { timeout: 5000 });
    await userEvent.click(toggle as HTMLElement);
    await expect(await page().findByLabelText("Event proposal", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const NewEventDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New event" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Monday's standup opened (`?day=` puts a phone's day view on Monday). */
export const EventDialog: StoryObj = screen(`${path}?day=2026-10-12`, {
  play: async () => {
    const [event] = await page().findAllByText("Product standup", {}, { timeout: 5000 });
    await userEvent.click(event as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

const event = (
  title: string,
  start: string,
  end: string,
  over: Partial<CalendarEventInput> = {},
): CalendarEventInput => ({
  title,
  start,
  end,
  recurrence: "none",
  participants: [],
  ...over,
});
const add = (api: ApiClient, events: CalendarEventInput[]) =>
  Promise.all(events.map((e) => api.calendar.create(ORG_ID, e)));

/** The month, and a busy Tuesday's "+N more" opened: every event of that day in one list. */
export const MonthDayOverflow: StoryObj = screen(`${path}?day=2026-10-20`, {
  prepare: (api) =>
    add(api, [
      event("Hiring sync", "2026-10-20T12:00:00Z", "2026-10-20T12:30:00Z"),
      event("Customer call with a very long name that wraps", "2026-10-20T14:00:00Z", "2026-10-20T15:00:00Z"),
      event("Budget review", "2026-10-20T16:00:00Z", "2026-10-20T17:00:00Z"),
      event("Release planning", "2026-10-20T18:00:00Z", "2026-10-20T19:00:00Z"),
      event("Team dinner", "2026-10-20T21:00:00Z", "2026-10-20T23:00:00Z"),
    ]),
  play: async () => {
    const [month] = await page().findAllByRole("radio", { name: "Month" }, { timeout: 5000 });
    await userEvent.click(month as HTMLElement);
    const [more] = await page().findAllByRole("button", { name: /^\+\d+ more$/ }, { timeout: 5000 });
    await userEvent.click(more as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A weekly event's Delete asks which of its days go: this one, this and the following, or all. */
export const DeleteRecurringEvent: StoryObj = screen(`${path}?day=2026-10-13`, {
  prepare: (api) =>
    add(api, [
      event("Weekly sync", "2026-10-06T13:00:00Z", "2026-10-06T13:30:00Z", {
        recurrence: "weekly",
        rule: { freq: "weekly", byWeekday: ["TU"], times: ["10:00"], timezone: "America/Sao_Paulo" },
      }),
    ]),
  play: async () => {
    const [chip] = await page().findAllByText("Weekly sync", {}, { timeout: 5000 });
    await userEvent.click(chip as HTMLElement);
    await userEvent.click(await page().findByRole("button", { name: "Delete" }, { timeout: 5000 }));
    await expect(
      await page().findByRole("dialog", { name: "Delete recurring event" }, { timeout: 5000 }),
    ).toBeVisible();
  },
});
