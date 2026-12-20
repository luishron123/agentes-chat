import type { Meta, StoryObj } from "@storybook/react-vite";
import { within } from "storybook/test";
import { fakeVoiceCalls } from "../../test/fakes/calls";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Voice",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: ["calls/CallVoiceSettings.tsx", "components/VoiceSettings.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** Settings › Voice, as the workspace's owner sees it. */
export const Voice: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/voice`), tags: ["long-text"] };

const live = () =>
  fakeVoiceCalls({
    support: {
      providers: ["gemini"],
      speechSpeed: true,
      speechModel: "Kokoro v1.0",
      transcriptionModel: "Parakeet TDT 0.6B v3",
    },
    settings: {
      mode: "gemini",
      configured: ["gemini"],
      voices: { gemini: "Kore", openai: "marin" },
      revision: "sample",
      speed: 1.1,
      agents: [],
    },
  });
export const CallModels: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/voice`, { state: { voiceCalls: live() } }),
  tags: ["phone-widths", "long-text"],
};
export const RealtimeCaptions: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/voice`, {
    state: {
      voiceCalls: fakeVoiceCalls({
        support: { providers: ["openai"], speechSpeed: true, captionCheck: true, liveSessions: true },
        settings: {
          revision: "sample",
          mode: "openai",
          voices: { openai: "marin" },
          configured: ["openai"],
          captionCheck: true,
          agents: [],
        },
      }),
    },
  }),
  tags: ["phone-widths", "long-text"],
};
export const LiveSession: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/voice`, {
    state: {
      voiceCalls: fakeVoiceCalls({
        support: { providers: ["live"], speechSpeed: true, liveSessions: true },
        settings: {
          revision: "sample",
          mode: "live",
          voices: { live: "bossa" },
          configured: ["openai"],
          speed: 1,
          live: { minutes: 15, eagerness: "low" },
          agents: [],
        },
      }),
    },
  }),
  tags: ["phone-widths", "long-text"],
};
export const PerAgent: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/voice`, {
    state: { voiceCalls: live() },
    play: async () => {
      const tab = await within(document.body).findByRole("radio", { name: "By agent" }, { timeout: 5000 });
      tab.click();
    },
  }),
  tags: ["phone-widths"],
};
