import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { island } from "@/lib/island";
import { ADA_ID, GENERAL_ID } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { ENG_ID, ORG_ID, screen } from "../app";
import { edited } from "./shell";

const meta = {
  title: "Web/Shell/Notices",
  parameters: {
    covers: {
      route: "/org/$orgId",
      files: [
        "routes/org.$orgId.tsx",
        "components/Standing.tsx",
        "components/ConfirmEmail.tsx",
        "components/NoticeIsland.tsx",
        "components/ReconnectPill.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);

/** The workspace is on hold for a stated reason. */
export const HoldWithReason: StoryObj = screen(path, {
  state: edited((s) => {
    const org = s.me?.organizations[0];
    if (org) org.standing = { state: "hold", reason: "payment check" };
  }),
});
HoldWithReason.name = "Hold with a reason";

/** On hold with no reason given. */
export const Hold: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const org = s.me?.organizations[0];
      if (org) org.standing = { state: "hold", reason: null };
    }),
  }),
  tags: ["long-text", "narrow"],
};

/** The workspace is suspended: the whole screen says so. */
export const Suspended: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const org = s.me?.organizations[0];
      if (org) org.standing = { state: "suspended", reason: null };
    }),
  }),
  tags: ["long-text", "narrow"],
};

/** The workspace's deletion is scheduled; its owner can restore it. */
export const DeletionPending: StoryObj = screen(path, {
  state: edited((s) => {
    const org = s.me?.organizations[0];
    if (org) org.deletion = { dueAt: "2026-10-20T00:00:00Z", requestedAt: null, requestedBy: null };
  }),
});
DeletionPending.name = "Deletion pending";

/** The person's address was never confirmed: a reminder with a way to resend or change it. */
export const ConfirmEmail: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      if (s.me)
        s.me.user = { ...s.me.user, email: "walter@example.com", emailVerified: false, emailConfirmation: "reminder" };
    }),
  }),
  tags: ["long-text", "narrow"],
};
ConfirmEmail.name = "Confirm your email";

const reply = notification({
  id: "n-reply",
  kind: "agent_reply",
  actors: [{ type: "agent", id: ADA_ID }],
  source: { channelId: GENERAL_ID, messageId: "m-1" },
  latest: { text: "I'm not against it, but it is worth testing first." },
  updatedAt: "2026-10-14T13:43:00Z",
});

/** Notices leave after a few seconds; held still so the picture shows them. */
const arrive = (...notices: (typeof reply)[]) => {
  island.pause("story", true);
  for (const n of notices) island.arrive(n);
};

/** The island's closed pill, found by its class so the same play works in every language. */
const pill = () =>
  waitFor(
    () => {
      const el = document.querySelector<HTMLElement>(".ni__pill");
      if (!el) throw new Error("The notice island did not appear");
      return el;
    },
    { timeout: 5000 },
  );

const openIsland = async () => {
  await userEvent.click(await pill());
  await waitFor(() => expect(document.querySelector(".ni--open")).not.toBeNull(), { timeout: 5000 });
};

/** A reply arrives while the person is in the app: the closed island. */
export const IslandClosed: StoryObj = screen(path, {
  play: async () => {
    arrive(reply);
    await expect(await pill()).toBeVisible();
  },
});
IslandClosed.name = "Notice island closed";

/** The island opened: the notice with its quick reply. */
export const IslandOpen: StoryObj = {
  ...screen(path, {
    play: async () => {
      arrive(reply);
      await openIsland();
      await expect(await page().findByRole("region", { name: "New notifications" }, { timeout: 5000 })).toBeVisible();
    },
  }),
  tags: ["narrow"],
};
IslandOpen.name = "Notice island open";

/** Several notices stacked, one of them long. */
export const IslandStacked: StoryObj = {
  ...screen(path, {
    play: async () => {
      arrive(
        reply,
        notification({
          id: "n-long",
          kind: "agent_reply",
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: ENG_ID, messageId: "m-2" },
          latest: { text: "A very long answer ".repeat(30) },
          updatedAt: "2026-10-14T13:44:00Z",
        }),
      );
      await openIsland();
    },
  }),
  tags: ["long-text"],
};
IslandStacked.name = "Notice island stacked";
