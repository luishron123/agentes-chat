import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { CommandPalette, type PaletteItem } from "../src/components/CommandPalette";

const item = (key: string, group: string, label: string, rest: Partial<PaletteItem> = {}): PaletteItem => ({
  key,
  group,
  label,
  onSelect: fn(),
  ...rest,
});

const ITEMS: PaletteItem[] = [
  item("general", "Go to", "general", { sub: "channel", trail: "12 min" }),
  item("launch", "Go to", "launch-plan", { sub: "channel" }),
  item("ada", "Go to", "Ada", { sub: "agent · Product" }),
  item("atlas", "Go to", "Atlas", { sub: "agent · Research", keywords: "analysis" }),
  item("settings", "Go to", "Settings", { sub: "workspace", keywords: "preferences" }),
  item("tz", "Go to", "Time zone", { sub: "settings · Ada", searchOnly: true }),
  item("ask-ada", "Ask an agent", "Ask Ada", { sub: "agent" }),
];

const meta = {
  title: "Kit/Overlays/CommandPalette",
  component: CommandPalette,
  parameters: { layout: "fullscreen" },
  args: {
    open: true,
    onOpenChange: fn(),
    items: ITEMS,
    label: "Command palette",
    placeholder: "Go anywhere or ask an agent",
    listLabel: "Results",
    emptyText: (q: string) => `Nothing matches "${q}"`,
  },
} satisfies Meta<typeof CommandPalette>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const Typed: Story = {
  play: async () => {
    await userEvent.type(await within(document.body).findByRole("combobox"), "ada");
    await expect(await within(document.body).findByRole("option", { name: /Ask Ada/ })).toBeVisible();
  },
};
export const SearchOnlyItem: Story = {
  name: "Search-only item",
  play: async () => {
    await userEvent.type(await within(document.body).findByRole("combobox"), "time");
    await expect(await within(document.body).findByRole("option", { name: /Time zone/ })).toBeVisible();
  },
};
export const FromTheQuery: Story = {
  name: "Built from the query",
  args: { extra: (q: string) => (q.trim() ? [item("ask", "Ask an agent", `Ask Ada: ${q}`)] : []) },
  play: async () => {
    await userEvent.type(await within(document.body).findByRole("combobox"), "summarize");
    await expect(await within(document.body).findByRole("option", { name: /Ask Ada: summarize/ })).toBeVisible();
  },
};
export const NothingFound: Story = {
  name: "Nothing found",
  play: async () => {
    await userEvent.type(await within(document.body).findByRole("combobox"), "zzzz");
    await expect(await within(document.body).findByText(/Nothing matches/)).toBeVisible();
  },
};
export const NoItems: Story = { name: "No items", args: { items: [] } };
export const Closed: Story = { args: { open: false }, tags: ["renders-nothing"] };
export const LongLabels: Story = {
  name: "Long labels",
  args: {
    items: [
      item("long", "Go to", "a-channel-with-a-very-long-name-that-never-stops-and-has-no-spaces-at-all-in-it-2026", {
        sub: "channel in the Acme workspace with a long description",
        trail: "12 min ago",
      }),
      ...ITEMS,
    ],
  },
};
