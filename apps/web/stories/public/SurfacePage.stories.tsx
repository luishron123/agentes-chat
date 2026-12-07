import { ApiError, type SurfacePage } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, NOW } from "../../test/fake-api";
import { screen } from "../app";
import { press } from "../plays";

const meta = {
  title: "Web/Public/Approve from a chat app",
  parameters: { covers: { route: "/surface-page" } },
} satisfies Meta;
export default meta;

const path = "/surface-page?token=tok-1";
const page = () => within(document.body);

type Approval = NonNullable<SurfacePage["approval"]>;
const PIN_SET: SurfacePage["pin"] = { set: true, lockedUntil: null, canChoose: false, resetByEmail: true };

/** The action a link sent in the chat app asks to approve: deleting a key from the vault. */
const linked = (over: Partial<SurfacePage> = {}, approval: Partial<Approval> = {}): SurfacePage => ({
  kind: "confirm",
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
  surface: "Example Chat",
  orgId: "org-pin",
  pin: PIN_SET,
  approval: {
    id: "a-1",
    tool: "vault_delete",
    params: { key: "OLD_KEY" },
    title: "Delete the key OLD_KEY",
    detail: "{}",
    why: null,
    kind: "vault_delete",
    titleParams: {},
    status: "pending",
    canDecide: true,
    approverLabel: null,
    ...approval,
  },
  ...over,
});

/** Opened signed out, as from the chat app; `surface`: what the fake server's chat app answers. */
const opened = (surface: Partial<NonNullable<FakeState["surface"]>>, signedIn = false) => ({
  ...(signedIn ? {} : { me: null }),
  surface: { name: "Example Chat", links: [], ...surface },
});

/** The PIN to type, then Approve or Refuse. */
export const TypePin: StoryObj = screen(path, { state: opened({ page: linked() }) });

/** With the agent's reason under the action. */
export const WithReason: StoryObj = screen(path, {
  state: opened({ page: linked({}, { why: "The key was replaced last week and nothing uses it now." }) }),
});

/** Signed in here as the person with no PIN yet: approving chooses it, typed twice. */
export const ChoosePinToApprove: StoryObj = screen(path, {
  state: opened({ page: linked({ pin: { ...PIN_SET, set: false, canChoose: true } }) }, true),
});

/** No PIN and nobody signed in here: set it first, in the app or by an emailed link. */
export const SetPinFirst: StoryObj = screen(path, {
  state: opened({ page: linked({ pin: { ...PIN_SET, set: false } }) }),
});

export const LinkEmailed: StoryObj = screen(path, {
  state: opened({ page: linked({ pin: { ...PIN_SET, set: false } }) }),
  play: async () => {
    await press("Email me a link");
    await expect(await page().findByRole("status", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const WrongPin: StoryObj = screen(path, {
  state: opened({
    page: linked(),
    decideError: new ApiError(403, "surface.pin_wrong", "Wrong PIN", { left: 2 }),
  }),
  play: async () => {
    await userEvent.type(await page().findByLabelText("Your PIN", {}, { timeout: 5000 }), "000000");
    await press("Approve");
    await expect(await page().findByRole("alert", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Too many wrong PINs: Approve stays off until the lock ends. */
export const Locked: StoryObj = screen(path, {
  state: opened({ page: linked({ pin: { ...PIN_SET, lockedUntil: new Date(NOW.getTime() + 60_000).toISOString() } }) }),
});

export const Approved: StoryObj = screen(path, {
  state: opened({ page: linked() }),
  play: async () => {
    await userEvent.type(await page().findByLabelText("Your PIN", {}, { timeout: 5000 }), "482913");
    await press("Approve");
    await expect(await page().findByRole("heading", { name: "Approved" }, { timeout: 5000 })).toBeVisible();
  },
});

export const Refused: StoryObj = screen(path, {
  state: opened({ page: linked() }),
  play: async () => {
    await press("Refuse");
    await expect(await page().findByRole("heading", { name: "Refused" }, { timeout: 5000 })).toBeVisible();
  },
});

/** Someone else approves this one. */
export const SomeoneElseDecides: StoryObj = screen(path, {
  state: opened({ page: linked({}, { canDecide: false, approverLabel: "João" }) }),
});

/** Opened before on another device. */
export const OpenedElsewhere: StoryObj = screen(path, {
  state: opened({ page: new ApiError(403, "surface.page_elsewhere", "elsewhere") }),
});

/** A link with no token, or one that ran out. */
export const LinkGone: StoryObj = screen("/surface-page", { state: opened({}) });

/** A long chat app's name, in German too. */
export const LongAppName: StoryObj = {
  ...screen(path, {
    state: opened({
      name: "Example Chat Longunbrokenwordxyz",
      page: linked({ surface: "Example Chat Longunbrokenwordxyz", pin: { ...PIN_SET, set: false } }),
    }),
  }),
  tags: ["long-text"],
};
