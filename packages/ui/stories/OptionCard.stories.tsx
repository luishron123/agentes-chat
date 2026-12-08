import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { OptionCard } from "../src/components/Surfaces";

const meta = {
  title: "Kit/Forms/OptionCard",
  component: OptionCard,
  args: {
    pressed: false,
    onClick: fn(),
    children: (
      <>
        <strong>Support agent</strong>
        <span>Answers customer questions from the Acme help center.</span>
      </>
    ),
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof OptionCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Pressed: Story = { args: { pressed: true } };
export const Agent: Story = { args: { agent: true } };
export const AgentPressed: Story = { name: "Agent, pressed", args: { agent: true, pressed: true } };
export const Stacked: Story = { args: { stacked: true } };
export const Disabled: Story = { args: { disabled: true } };
export const LongText: Story = {
  name: "Long text",
  args: {
    children: (
      <>
        <strong>An agent role with an exceedingly long title that has to wrap somewhere</strong>
        <span>
          A description with an unbreakable string: https://example.com/a/very/long/address/that/does/not/break/at/all
        </span>
      </>
    ),
  },
};
