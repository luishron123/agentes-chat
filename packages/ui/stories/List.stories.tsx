import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Chip } from "../src/components/Chip";
import { List, ListRow } from "../src/components/Surfaces";

const meta = {
  title: "Kit/Surfaces/List",
  component: List,
  subcomponents: { ListRow },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    children: (
      <>
        <ListRow lead={<Avatar name="Walter" size="sm" />} title="Walter" meta="Owner · active today" onClick={fn()} />
        <ListRow
          lead={<Avatar kind="agent" name="Ada" size="sm" />}
          title="Ada"
          meta="Support · Walter is responsible"
          trailing={<Chip>Working</Chip>}
          onClick={fn()}
        />
        <ListRow title="Monday summary" meta="Today · 21:00" onClick={fn()} />
        <ListRow title="Disabled row" disabled onClick={fn()} />
      </>
    ),
  },
} satisfies Meta<typeof List>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Empty: Story = { args: { children: undefined }, tags: ["renders-nothing"] };
export const LongText: Story = {
  name: "Long text",
  args: {
    children: (
      <ListRow
        lead={<Avatar name="Walter" size="sm" />}
        title="A row title that is very long and has to wrap onto another line, with an address https://example.com/a/long/path/with/no/breaks/at/all/anywhere"
        meta="A quiet second line that is also far too long to ever fit on a single line of this list"
        trailing={<Chip>Working</Chip>}
        onClick={fn()}
      />
    ),
  },
};
