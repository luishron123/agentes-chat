import type { Meta, StoryObj } from "@storybook/react-vite";
import { Avatar, AvatarStack } from "../src/components/Avatar";
import { encodeRecipe, PORTRAIT_MARK, randomPerson } from "../src/person/engine.js";

// A drawn portrait travels as a photo address with its recipe after the mark; seeded, so the face never changes.
const portrait = (seed: string) => `https://example.com/p.png${PORTRAIT_MARK}${encodeRecipe(randomPerson(seed))}`;

const row = { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" } as const;

const meta = {
  title: "Kit/Identity/Avatar",
  component: Avatar,
  subcomponents: { AvatarStack },
  parameters: { layout: "centered" },
  args: { name: "Walter" },
} satisfies Meta<typeof Avatar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Initials: Story = {};
export const Portrait: Story = { args: { imageUrl: portrait("Walter") } };
export const Agent: Story = { args: { kind: "agent", name: "Ada" } };
export const AgentLooks: Story = {
  name: "Agent looks",
  render: () => (
    <div style={row}>
      <Avatar kind="agent" name="Ada" appearance={{ color: "sky", eyes: "round", accessory: "none" }} />
      <Avatar kind="agent" name="Atlas" appearance={{ color: "violet", eyes: "dots", accessory: "hat" }} />
      <Avatar kind="agent" name="Lodi" appearance={{ color: "amber", eyes: "happy" }} />
      <Avatar kind="agent" name="Ada" appearance={{ color: "#2f9e6b", eyes: "wide" }} />
    </div>
  ),
};
export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      {(["person", "agent"] as const).map((kind) => (
        <div key={kind} style={row}>
          {(["xs", "sm", "md", "lg", "xl"] as const).map((size) => (
            <Avatar key={size} kind={kind} size={size} name={kind === "agent" ? "Ada" : "João"} />
          ))}
        </div>
      ))}
    </div>
  ),
};
export const AgentStates: Story = {
  name: "Agent states",
  render: () => (
    <div style={row}>
      {(["idle", "thinking", "writing", "waiting", "sleeping"] as const).map((state) => (
        <Avatar key={state} kind="agent" size="lg" name="Ada" state={state} />
      ))}
    </div>
  ),
};
export const Presence: Story = {
  render: () => (
    <div style={row}>
      {(["online", "away", "busy", "offline", "hidden"] as const).map((presence) => (
        <Avatar key={presence} name="Walter" presence={presence} presenceLabel={presence} />
      ))}
      <Avatar kind="agent" name="Ada" presence="working" />
      <Avatar kind="agent" name="Atlas" presence="waiting" />
    </div>
  ),
};
export const Badge: Story = { args: { badge: "12" } };
export const Stack: Story = {
  render: () => (
    <AvatarStack>
      <Avatar size="sm" name="Walter" imageUrl={portrait("Walter")} />
      <Avatar size="sm" name="João" />
      <Avatar size="sm" kind="agent" name="Ada" />
    </AvatarStack>
  ),
};
export const LongName: Story = { name: "Long name", args: { name: "Maximiliano Bartholomew Featherstonehaugh" } };
