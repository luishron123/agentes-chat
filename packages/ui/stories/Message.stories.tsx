import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { Avatar } from "../src/components/Avatar";
import { Mention } from "../src/components/Mention";
import { DayDivider, Message, type MessageLook, MessageLookContext, MessageText } from "../src/components/Message";
import { Icon } from "../src/icons/Icon";

const walter = <Avatar name="Walter" />;
const ada = <Avatar kind="agent" name="Ada" appearance={{ color: "violet", eyes: "happy" }} />;

const look = (style: MessageLook["style"], extra: Partial<MessageLook> = {}): MessageLook => ({
  style,
  tone: "light",
  mine: "#5b6ee1",
  names: true,
  ...extra,
});

const inLook = (value: MessageLook) => (Story: () => ReactNode) => (
  <MessageLookContext.Provider value={value}>
    <Story />
  </MessageLookContext.Provider>
);

const meta = {
  title: "Kit/Chat/Message",
  component: Message,
  subcomponents: { MessageText, DayDivider, MessageLookContext },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 560 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    avatar: walter,
    author: "Walter",
    time: "9:41 AM",
    meta: "Tuesday, October 14 at 9:41 AM",
    children: <MessageText>Can someone look at the Acme renewal numbers before lunch?</MessageText>,
  },
} satisfies Meta<typeof Message>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const FromAgent: Story = {
  name: "From an agent",
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    children: (
      <MessageText>
        On it, <Mention>@Walter</Mention>. I will post the numbers here in a few minutes.
      </MessageText>
    ),
  },
};
export const Grouped: Story = {
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} grouped avatar={undefined} time="9:42 AM" gutterTime="9:42">
        <MessageText>Also the Acme Labs ones, if you have a minute.</MessageText>
      </Message>
    </>
  ),
};
export const Own: Story = {
  args: { own: true, children: <MessageText>I will send them over after the call.</MessageText> },
};
export const OwnRun: Story = {
  name: "Own run",
  render: (args) => (
    <>
      <Message {...args} own run="start" time="9:44 AM">
        <MessageText>First thing.</MessageText>
      </Message>
      <Message {...args} own grouped run="mid" time="9:44 AM">
        <MessageText>Second thing.</MessageText>
      </Message>
      <Message
        {...args}
        own
        grouped
        run="end"
        time="9:45 AM"
        aside={
          // What the app puts here: the receipt's mark, never words.
          <span className="ac-receipt__check" role="img" aria-label="Read">
            <Icon name="checks" size={14} />
          </span>
        }
      >
        <MessageText>And the last one.</MessageText>
      </Message>
    </>
  ),
};
export const Sending: Story = {
  args: {
    own: true,
    status: { icon: "clock", label: "Sending…" },
    children: <MessageText>Sending this one.</MessageText>,
  },
};
export const WithQuote: Story = {
  name: "With quote",
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    quote: "Walter: Can someone look at the Acme renewal numbers…",
    children: <MessageText>Renewal is at 94%, up from 91% last quarter.</MessageText>,
  },
};
export const Streaming: Story = {
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    streaming: true,
    children: <MessageText>Looking at the numbers and</MessageText>,
  },
};
export const Waiting: Story = {
  args: { agent: true, avatar: ada, author: "Ada", waiting: true, children: <MessageText>{""}</MessageText> },
};
export const WithNoteAndMark: Story = {
  name: "With note, mark and aside",
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    note: { label: "joined the conversation", tip: "Nobody asked Ada, but the topic is hers." },
    mark: (
      <span role="img" aria-label="From email">
        ✉
      </span>
    ),
    aside: "Read by Walter",
    foot: "Edited",
  },
};
export const StatusOnHead: Story = {
  name: "Status on the header line",
  args: { agent: true, avatar: ada, author: "Ada", status: { icon: "clock", label: "Searching the drive…" } },
};
export const Stacked: Story = {
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    stacked: true,
    children: (
      <>
        <MessageText>I need your approval to merge this change.</MessageText>
        <div style={{ border: "1px solid var(--line)", padding: 12, borderRadius: 8 }}>Approval card goes here</div>
      </>
    ),
  },
};
export const Entering: Story = { args: { entering: true } };
export const LongText: Story = {
  name: "Long text",
  args: {
    author: "Walter with an exceedingly long display name that has to go somewhere",
    time: "Yesterday at 11:58 PM",
    children: (
      <MessageText>
        An unbreakable string: https://example.com/a/very/long/address/that/does/not/break/at/all/anywhere/in/the/line.
        And then a long paragraph that keeps going so the row has to wrap over several lines before it is done, which is
        what a real message from a real person often does when they have a lot to say about the renewal.
      </MessageText>
    ),
  },
};

export const LookLeft: Story = {
  name: "Look: left",
  decorators: [inLook(look("left"))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} own time="9:45 AM">
        <MessageText>Mine, drawn like anyone's.</MessageText>
      </Message>
    </>
  ),
};
export const LookBubbles: Story = {
  name: "Look: bubbles",
  decorators: [inLook(look("bubbles"))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} agent avatar={ada} author="Ada" nameColor={["#5b3fd0", "#b9a8ff"]}>
        <MessageText>Renewal is at 94%.</MessageText>
      </Message>
      <Message {...args} own time="9:45 AM">
        <MessageText>Thanks, Ada.</MessageText>
      </Message>
    </>
  ),
};
export const LookBubblesStrong: Story = {
  name: "Look: bubbles, strong tone, no names or faces",
  decorators: [inLook(look("bubbles", { tone: "strong", names: false, faces: false }))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} own time="9:45 AM">
        <MessageText>Thanks, Ada.</MessageText>
      </Message>
    </>
  ),
};
export const LookCompact: Story = {
  name: "Look: compact",
  decorators: [inLook(look("compact"))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} agent avatar={ada} author="Ada" time="9:42 AM">
        <MessageText>Renewal is at 94%.</MessageText>
      </Message>
    </>
  ),
};
export const Divider: Story = {
  name: "Day divider",
  render: (args) => (
    <>
      <DayDivider day="2026-10-13T00:00:00Z">Yesterday</DayDivider>
      <Message {...args} />
      <DayDivider day="2026-10-14T00:00:00Z">Today</DayDivider>
      <Message {...args} time="9:46 AM" />
    </>
  ),
};
