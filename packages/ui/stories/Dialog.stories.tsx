import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Button } from "../src/components/Button";
import { Dialog, DialogBody, DialogFooter, DialogSearchList, DialogSections } from "../src/components/Dialog";
import { Field, Input } from "../src/components/Field";

const footer = (
  <DialogFooter>
    <Button>Cancel</Button>
    <Button variant="primary">Save</Button>
  </DialogFooter>
);

const meta = {
  title: "Kit/Overlays/Dialog",
  component: Dialog,
  subcomponents: { DialogBody, DialogFooter, DialogSearchList, DialogSections },
  parameters: { layout: "fullscreen" },
  args: {
    open: true,
    onOpenChange: fn(),
    title: "Monthly budget",
    description: "Ada stops and tells you when the month's budget runs out.",
    children: (
      <>
        <DialogBody>
          <Field label="Limit (US$)">
            <Input defaultValue="40" />
          </Field>
        </DialogBody>
        {footer}
      </>
    ),
  },
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const Small: Story = { args: { size: "sm" } };
export const Medium: Story = { args: { size: "md" } };
export const Large: Story = { args: { size: "lg" } };
export const Full: Story = { args: { size: "full" } };
export const FooterNote: Story = {
  name: "Footer with a note",
  args: {
    children: (
      <DialogFooter note="Saved as a draft">
        <Button variant="primary">Publish</Button>
      </DialogFooter>
    ),
  },
};
export const LongTitle: Story = {
  name: "Long title",
  args: {
    title: "Connect the shared mailbox of the Acme support team to Atlas, Ada and Lodi at the same time",
  },
};
export const LongBody: Story = {
  name: "Long body",
  args: {
    children: (
      <>
        <DialogBody>
          {Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: Walter and João read this first.`).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </DialogBody>
        {footer}
      </>
    ),
  },
};
export const BusyFooter: Story = {
  name: "Footer busy",
  args: {
    children: (
      <>
        <DialogBody>
          <Field label="Database address">
            <Input defaultValue="db.example.com" />
          </Field>
        </DialogBody>
        <DialogFooter note="Not tested yet" busyNote="Testing the connection...">
          <Button>Cancel</Button>
          <Button variant="primary" loading>
            Connect
          </Button>
        </DialogFooter>
      </>
    ),
  },
};
export const WithSubtitleAndLeading: Story = {
  name: "Subtitle and actions",
  args: {
    subtitle: "3 of 5 steps done",
    actions: <Button size="sm">Help</Button>,
    size: "sm",
  },
};
export const Bare: Story = { args: { bare: true } };
export const Unsaved: Story = {
  args: { unsaved: true },
  play: async () => {
    await userEvent.keyboard("{Escape}");
    await expect(await within(document.body).findByRole("alert")).toBeVisible();
  },
};

const people = ["Walter", "João", "Ada", "Atlas", "Lodi"];

export const SearchList: Story = {
  name: "Search list",
  args: {
    title: "Add people",
    children: (
      <DialogSearchList
        query=""
        onQueryChange={fn()}
        searchLabel="Search people"
        searchPlaceholder="Search people"
        emptyText="Nobody matches."
        isEmpty={false}
        listLabel="People"
      >
        {people.map((name) => (
          <p key={name} style={{ margin: 0, padding: "8px 16px" }}>
            {name}
          </p>
        ))}
      </DialogSearchList>
    ),
  },
};
export const SearchListEmpty: Story = {
  name: "Search list empty",
  args: {
    title: "Add people",
    children: (
      <DialogSearchList
        query="Zed"
        onQueryChange={fn()}
        searchLabel="Search people"
        emptyText="Nobody matches “Zed”."
        isEmpty
      >
        {null}
      </DialogSearchList>
    ),
  },
};
export const SearchListNoSearch: Story = {
  name: "Search list without search",
  args: {
    title: "Pick a role",
    children: (
      <DialogSearchList
        query=""
        onQueryChange={fn()}
        searchLabel="Search roles"
        emptyText="No roles."
        isEmpty={false}
        search={false}
      >
        {["Owner", "Admin", "Member"].map((role) => (
          <p key={role} style={{ margin: 0, padding: "8px 16px" }}>
            {role}
          </p>
        ))}
      </DialogSearchList>
    ),
  },
};
export const Sections: Story = {
  args: {
    size: "lg",
    title: "Settings",
    children: (
      <DialogSections
        label="Settings"
        value="general"
        onValueChange={fn()}
        sections={[
          { value: "general", label: "General" },
          { value: "members", label: "Members" },
          { value: "billing", label: "Billing and a very long section name that keeps going" },
        ]}
      >
        <Field label="Workspace name">
          <Input defaultValue="Acme" />
        </Field>
      </DialogSections>
    ),
  },
};
