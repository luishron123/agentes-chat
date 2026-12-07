import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Reaction, Reactions, type WorkStep, WorkSummary } from "../src/components/Work";

const steps: WorkStep[] = [
  { key: "1", label: "Read the inbox", time: "2 s" },
  { key: "n", label: "Ada found three unanswered emails.", note: true },
  { key: "2", label: "Wrote a draft to Walter", time: "5 s", detail: <pre style={{ margin: 0 }}>Hi Walter, ...</pre> },
  { key: "3", label: "Sent the email", failed: true, time: "1 s" },
  { key: "4", label: "Trying again", pending: true },
];

const meta = {
  title: "Kit/Chat/WorkSummary",
  component: WorkSummary,
  subcomponents: { Reaction, Reactions },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 520 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    summary: (
      <>
        <strong>4 steps</strong> · Gmail, Drive · 12 s
      </>
    ),
    steps,
    onToggle: fn(),
  },
} satisfies Meta<typeof WorkSummary>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { defaultOpen: true } };
export const AllDone: Story = {
  name: "All done",
  args: { defaultOpen: true, steps: steps.slice(0, 3).filter((s) => !s.failed) },
};
export const LongText: Story = {
  name: "Long text",
  args: {
    defaultOpen: true,
    summary: (
      <strong>
        128 steps in Gmail, Drive, Calendar, GitHub, Linear and every other connector Atlas could reach · 1 h 2 min
      </strong>
    ),
    steps: [
      {
        key: "x",
        label: "Read a message with an extremely long subject line that never ends and keeps going past the edge",
        time: "12 min",
        detail: <code>averyveryverylongunbrokencommandoutputwithnospaces</code>,
      },
    ],
  },
};
export const ReactionPills: Story = {
  name: "Reactions",
  render: () => (
    <Reactions label="Reactions">
      <Reaction label="Useful, 2" count={2} pressed>
        👍
      </Reaction>
      <Reaction label="Thanks, 1.284" count="1.284">
        🙏
      </Reaction>
      <Reaction label="Done" onClick={fn()}>
        ✅
      </Reaction>
      <Reaction label="Locked, 3" count={3} disabled>
        🔒
      </Reaction>
    </Reactions>
  ),
};
