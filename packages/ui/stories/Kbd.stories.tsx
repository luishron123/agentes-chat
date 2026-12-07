import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../src/components/Button";
import { Kbd } from "../src/components/Kbd";

const row = { display: "flex", gap: 6, alignItems: "center" } as const;

const meta = {
  title: "Kit/Content/Kbd",
  component: Kbd,
  parameters: { layout: "centered" },
  args: { children: "esc" },
} satisfies Meta<typeof Kbd>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Key: Story = {};
export const ModifierKey: Story = { name: "Modifier key", args: { children: "⌘" } };
export const Combination: Story = {
  render: () => (
    <span style={row}>
      <Kbd>⌘</Kbd>
      <Kbd>K</Kbd>
    </span>
  ),
};
export const BesideALabel: Story = {
  name: "Beside a label",
  render: () => (
    <Button>
      Send <Kbd>↵</Kbd>
    </Button>
  ),
};
export const LongKey: Story = { name: "Long key", args: { children: "PageDown" } };
