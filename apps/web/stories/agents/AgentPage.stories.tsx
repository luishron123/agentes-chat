import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, LODI_ID, withRightHand } from "../../test/fake-api";
import { ADA_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Agents/Agent page",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: [
        "pages/AgentPage.tsx",
        "pages/agent/Hero.tsx",
        "pages/agent/OverviewTab.tsx",
        "pages/agent/Ficha.tsx",
        "pages/agent/InstructionsTab.tsx",
        "pages/agent/AccessTab.tsx",
        "pages/agent/SkillsTab.tsx",
        "pages/agent/MemoryTab.tsx",
        "pages/agent/FilesTab.tsx",
        "pages/agent/UsageTab.tsx",
        "pages/agent/ActivityTab.tsx",
        "pages/agent/SettingsTab.tsx",
        "pages/agent/AdvancedTab.tsx",
        "pages/agent/PublicCard.tsx",
        "pages/agent/brain/BrainDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const page = (query = "", id = ADA_ID) => `/org/${ORG_ID}/agents/${id}${query}`;
const body = () => within(document.body);

/** Walter as a plain member: the agent is João's, so the page is read-only for him. */
const asMember = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.role = "member";
  const walter = state.members.find((m) => m.userId === "u-walter");
  if (walter) walter.role = "member";
  return state;
};

/** A personal workspace: the shorter tab bar with Advanced. */
const personal = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};

const WORDS = "Reviews pull requests, answers questions about the checkout code and keeps the changelog current. ";

/** The page's button with this name: the last one, as the sidebar before it may have one named alike. */
const click = async (name: string | RegExp) => {
  const buttons = await body().findAllByRole("button", { name }, { timeout: 5000 });
  await userEvent.click(buttons.at(-1) as HTMLElement);
};

export const Overview: StoryObj = screen(page(), {
  play: async () => {
    await expect((await body().findAllByRole("tab", { name: /Overview/ }))[0]).toBeVisible();
  },
});

export const Instructions: StoryObj = screen(page("?tab=instructions"));
export const ToolsAndAccess: StoryObj = screen(page("?tab=access"));
export const Skills: StoryObj = screen(page("?tab=skills"));
export const Memory: StoryObj = screen(page("?tab=memory"));
export const Activity: StoryObj = screen(page("?tab=activity"));
export const Files: StoryObj = screen(page("?tab=files"));
export const Usage: StoryObj = screen(page("?tab=usage"));
export const Settings: StoryObj = screen(page("?tab=settings"));

export const SettingsBudget: StoryObj = screen(page("?tab=settings&sec=budget"));
export const SettingsOwner: StoryObj = screen(page("?tab=settings&sec=owner"));
export const SettingsAudience: StoryObj = screen(page("?tab=settings&sec=audience"));
export const SettingsEditors: StoryObj = screen(page("?tab=settings&sec=editors"));
export const SettingsChannels: StoryObj = screen(page("?tab=settings&sec=channels"));

/** The workspace's own right hand has its own, shorter set of tabs. */
export const RightHand: StoryObj = screen(page("", LODI_ID), { state: (state) => withRightHand(state) });
export const RightHandMemory: StoryObj = screen(page("?tab=memory", LODI_ID), {
  state: (state) => withRightHand(state),
});
export const RightHandInstructions: StoryObj = screen(page("?tab=instructions", LODI_ID), {
  state: (state) => withRightHand(state),
});

/** A personal workspace's page: Skills and Memory in the bar, the hard parts in Advanced. */
export const PersonalWorkspace: StoryObj = screen(page(), { state: personal });
export const PersonalAdvanced: StoryObj = screen(page("?tab=advanced"), { state: personal });
export const PersonalCanUse: StoryObj = screen(page("?tab=access"), { state: personal });

/** Someone who neither owns nor manages the agent: the public card, with its ask for access. */
export const AsMember: StoryObj = screen(page(), { state: asMember });
export const AsMemberInstructions: StoryObj = screen(page("?tab=instructions"), { state: asMember });
export const AsMemberActivity: StoryObj = screen(page("?tab=activity"), { state: asMember });

export const NotFound: StoryObj = screen(page("", "00000000-0000-4000-8000-0000000000ff"), {
  play: async () => {
    await expect(
      await body().findByText("This agent doesn't exist or was archived.", {}, { timeout: 5000 }),
    ).toBeVisible();
  },
});

/** A name that does not break and a long role and instructions: nothing may push the page wider. */
export const LongNames: StoryObj = {
  ...screen(page("?tab=instructions"), {
    state: (state) => {
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) {
        ada.name = "Adalberto-Maximiliano-Konstantinopolitano";
        ada.role = `Senior release engineer for the payments and checkout platform, ${WORDS}`.repeat(2);
        ada.instructions = WORDS.repeat(12);
      }
      return state;
    },
  }),
  tags: ["long-text"],
};

export const LongNamesOverview: StoryObj = {
  ...screen(page(), {
    state: (state) => {
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) {
        ada.name = "Adalberto-Maximiliano-Konstantinopolitano";
        ada.role = `Senior release engineer for the payments and checkout platform, ${WORDS}`.repeat(2);
      }
      return state;
    },
  }),
  tags: ["long-text"],
};

/** No role and no instructions yet; with no budget of its own, the workspace's applies. */
export const NothingSetUp: StoryObj = screen(page(), {
  state: (state) => {
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.instructions = "";
      ada.monthlyBudgetUsd = null;
      ada.role = "";
    }
    return state;
  },
});

/** The bar's More menu, with the tabs that do not fit the bar. */
export const MoreTabsMenu: StoryObj = screen(page(), {
  play: async () => {
    await click("More");
    await body().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** The agent's own More actions menu, in the corner of its cover. */
export const HeroMenu: StoryObj = screen(page(), {
  play: async () => {
    await click("More actions");
    await body().findByRole("menu", {}, { timeout: 5000 });
  },
});

export const ArchiveDialog: StoryObj = screen(page(), {
  play: async () => {
    await click("More actions");
    const [archive] = await body().findAllByRole("menuitem", { name: /^Archive/ }, { timeout: 5000 });
    await userEvent.click(archive as HTMLElement);
    const dialog = await body().findByRole("dialog", {}, { timeout: 5000 });
    await expect(dialog).toHaveAccessibleName("Archive Ada?");
  },
});

/** The Overview's rows and the "How she works" card's changes, each opening its own dialog. */
const dialog = (name: RegExp) =>
  screen(page(), {
    play: async () => {
      await click(name);
      await body().findByRole("dialog", {}, { timeout: 5000 });
    },
  });

export const OwnerDialog: StoryObj = dialog(/^Owner/);
export const WhoCanTalkDialog: StoryObj = dialog(/^Who can talk/);
export const WhoCanEditDialog: StoryObj = dialog(/^Who can edit/);
export const ChannelsDialog: StoryObj = dialog(/^Channels/);
export const RoutinesDialog: StoryObj = dialog(/^Routines/);
export const ChangeWhereItWorks: StoryObj = dialog(/^Change where (he|she) works/);
