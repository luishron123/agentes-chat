import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { EffortPixels } from "../src/components/EffortPixels";

const steps = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

const meta = {
  title: "Kit/Forms/EffortPixels",
  component: EffortPixels,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div style={{ width: 320 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    value: "medium",
    onValueChange: fn(),
    steps,
    label: "How hard Ada thinks",
    unset: "Not chosen",
    hint: (v: string | null) => (v ? `${v} effort` : "Nothing chosen"),
  },
} satisfies Meta<typeof EffortPixels>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Medium: Story = {};
export const Lowest: Story = { args: { value: "low" } };
export const Highest: Story = { args: { value: "max" } };
export const Unset: Story = { args: { value: null } };
export const Disabled: Story = { args: { disabled: true } };
export const TwoSteps: Story = {
  name: "Two steps",
  args: {
    value: "on",
    steps: [
      { value: "off", label: "Off" },
      { value: "on", label: "On" },
    ],
  },
};
export const Colors: Story = {
  render: (args) => (
    <div style={{ display: "grid", gap: 16 }}>
      {(["sky", "violet", "amber", "green", "rose"] as const).map((color) => (
        <EffortPixels key={color} {...args} color={color} label={`Effort, ${color}`} />
      ))}
    </div>
  ),
};
export const LongLabels: Story = {
  name: "Long labels",
  args: {
    label: "How hard Ada thinks about every request that Atlas and Lodi send her at the same time",
    hint: () => "A very long explanation of what this step means for cost, speed and the quality of every answer.",
    steps: steps.map((s) => ({ ...s, label: `${s.label} and a long step name` })),
  },
};
