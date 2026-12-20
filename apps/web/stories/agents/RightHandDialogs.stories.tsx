import type { Meta, StoryObj } from "@storybook/react-vite";
import { LODI_ID, withRightHand } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/Agents/Right hand dialogs",
  parameters: {
    covers: {
      route: "/org/$orgId/agents/$agentId/",
      files: ["components/RightHandSettings.tsx", "components/Initiatives.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const LODI = `/org/${ORG_ID}/agents/${LODI_ID}`;

/** Workspace powers: what only the right hand does. */
export const WorkspacePowers: StoryObj = screen(LODI, {
  state: (s) => withRightHand(s),
  play: async () => {
    await press(/^Workspace powers/);
    await dialogOpen("Workspace powers");
  },
});

/** Its look, from its face beside its name: color, eyes, accessory. */
export const ChangeLook: StoryObj = screen(LODI, {
  state: (s) => withRightHand(s),
  play: async () => {
    await press(/^Change .*look/);
    await dialogOpen("Change look");
  },
});

/** Only an eligible member sees the optional private mode. The profile begins turned off. */
export const ProactiveMode: StoryObj = screen(LODI, {
  state: (s) => ({ ...withRightHand(s), teamWeek: { personalInitiatives: true } }),
  play: async () => {
    await press(/^Proactive mode/);
    await dialogOpen("Proactive mode");
  },
});

export const ProactiveAnalysis: StoryObj = screen(LODI, {
  state: (s) => ({ ...withRightHand(s), teamWeek: { personalInitiatives: true } }),
  play: async () => {
    await press(/^Proactive mode/);
    await dialogOpen("Proactive mode");
    await press(/^Adjust limits/);
    await press("Optional AI analysis", "switch");
    await press("No daily AI cap", "switch");
  },
});
