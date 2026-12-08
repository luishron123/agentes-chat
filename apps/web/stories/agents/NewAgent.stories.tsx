import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Agents/New agent",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/new",
      files: [
        "pages/NewAgentPage.tsx",
        "components/new-agent/NewAgentDialog.tsx",
        "components/new-agent/ImportAgentsDialog.tsx",
        "components/new-agent/AppsPicker.tsx",
        "components/new-agent/ProposalReview.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const NEW = `/org/${ORG_ID}/agents/new`;
const body = () => within(document.body);
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Picks a role on the first step (QA, else `pick`), then presses Continue `times` times. */
const stepsIn =
  (times: number, pick = /^QA/) =>
  async () => {
    const [role] = await body().findAllByRole("button", { name: pick }, { timeout: 5000 });
    await userEvent.click(role as HTMLElement);
    for (let i = 0; i < times; i++) {
      await userEvent.click(await body().findByRole("button", { name: "Continue" }, { timeout: 5000 }));
      await pause(150);
    }
    await expect(await body().findByRole("heading", { level: 1 })).toBeVisible();
  };

const personal = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};

/** The first step: the roles to start from. */
export const Role: StoryObj = screen(NEW);
export const RoleSelected: StoryObj = screen(NEW, {
  play: async () => {
    const [role] = await body().findAllByRole("button", { name: /^QA/ }, { timeout: 5000 });
    await userEvent.click(role as HTMLElement);
    await expect(await body().findByRole("button", { name: "Continue" })).toBeEnabled();
  },
});
export const Identity: StoryObj = screen(NEW, { play: stepsIn(1) });
export const Instructions: StoryObj = screen(NEW, { play: stepsIn(2) });
export const ToolsAndAccess: StoryObj = screen(NEW, { play: stepsIn(3) });
export const WhereAndWho: StoryObj = screen(NEW, { play: stepsIn(4) });
export const ModelAndBudget: StoryObj = screen(NEW, { play: stepsIn(5) });
export const Review: StoryObj = screen(NEW, { play: stepsIn(6) });

/** From scratch: nothing prefilled, so the identity step starts empty. */
export const FromScratch: StoryObj = screen(NEW, {
  play: async () => {
    const [scratch] = await body().findAllByRole("button", { name: /^From scratch/ }, { timeout: 5000 });
    await userEvent.click(scratch as HTMLElement);
    await userEvent.click(await body().findByRole("button", { name: "Continue" }, { timeout: 5000 }));
    await expect(await body().findByRole("heading", { level: 1 })).toBeVisible();
  },
});

/** A personal workspace starts from roles for one's own day and skips tools, where and model. */
export const PersonalRole: StoryObj = screen(NEW, { state: personal });
export const PersonalIdentity: StoryObj = screen(NEW, { state: personal, play: stepsIn(1, /^Clara/) });

/** A member who may not create agents. */
export const NotAllowedMember: StoryObj = screen(NEW, {
  state: (state) => {
    const org = state.me?.organizations[0];
    if (org) org.role = "member";
    return state;
  },
});

/** The same flow as a dialog over the page the person was on, opened from the team page. */
export const Dialog: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const [button] = await body().findAllByRole("button", { name: "Create agent" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await body().findByRole("dialog", {}, { timeout: 5000 });
  },
});

export const DialogFromScratch: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const [button] = await body().findAllByRole("button", { name: "Create agent" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    const dialog = await body().findByRole("dialog", {}, { timeout: 5000 });
    await userEvent.click(await within(dialog).findByRole("option", { name: /^From scratch/ }, { timeout: 5000 }));
    await pause(200);
    await expect(dialog).toBeVisible();
  },
});

/** The dialog's "Bring agents from another app" link opens the import dialog. */
export const ImportDialog: StoryObj = screen(`/org/${ORG_ID}/team`, {
  play: async () => {
    const [button] = await body().findAllByRole("button", { name: "Create agent" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    const dialog = await body().findByRole("dialog", {}, { timeout: 5000 });
    await userEvent.click(
      await within(dialog).findByRole("button", { name: /Bring agents from another app/ }, { timeout: 5000 }),
    );
    await body().findByRole("dialog", { name: "Bring agents from another app" }, { timeout: 5000 });
  },
});
