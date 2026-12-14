import type { CallRecapCard, CallView, Message } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type FakeState, seedDm } from "../../test/fake-api";
import { type FakeRoom, fakeVoiceCalls } from "../../test/fakes/calls";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, goTo, NOW, ORG_ID, screen, serverSays } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/Calls/Calls",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "calls/CallOverlays.tsx",
        "calls/CallStage.tsx",
        "calls/ConversationCall.tsx",
        "calls/RecapCard.tsx",
        "calls/VoiceCallsCard.tsx",
        "calls/VoiceRoster.tsx",
        "calls/InCallMembers.tsx",
        "calls/CallTile.tsx",
        "calls/CallButton.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const call = (channelId: string, agents: string[], extra: CallView["participants"] = []): CallView => ({
  id: `call-${channelId}`,
  channelId,
  kind: channelId.startsWith("dm-") ? "dm" : "channel",
  state: "live",
  startedAt: at(-3),
  endedAt: null,
  endReason: null,
  participants: [
    { kind: "person", id: "u-maya", state: "in", voice: null },
    ...agents.map((id) => ({ kind: "agent" as const, id, state: "in" as const, voice: "on" as const })),
    ...extra,
  ],
});

/** #eng is a voice channel with a call going on: Maya, Ada and Atlas in it. */
const standup =
  (room: FakeRoom = {}, extra: CallView["participants"] = [], agents = [ADA_ID, ATLAS_ID]) =>
  (s: FakeState) => {
    const eng = s.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = true;
    s.voiceCalls = fakeVoiceCalls({ room, live: [call(ENG_ID, agents, extra)] });
    return s;
  };

const speaking: FakeRoom = {
  speaking: [`a:${ADA_ID}`],
  activity: { [`a:${ADA_ID}`]: "speaking", [`a:${ATLAS_ID}`]: "thinking" },
  captions: [
    { id: "k1", speaker: "u:u-maya", text: "Ada, what failed in the last deploy?", final: true, lang: "en" },
    {
      id: "k2",
      speaker: `a:${ADA_ID}`,
      text: "The migration step timed out on a table lock.",
      final: false,
      lang: "en",
    },
  ],
};

/** A voice channel before I join: the call's people under it in the sidebar, Join over the chat. */
export const VoiceChannel: StoryObj = screen(ENG, { state: standup() });

/** In the call: every tile, Ada speaking with captions, Atlas thinking. */
export const Stage: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async () => press("Join"),
});

/** The month's voice time is used up: the muted mark on each agent, with why and when it comes back. */
export const VoiceCapped: StoryObj = screen(ENG, {
  state: standup({ capped: true }),
  play: async () => press("Join"),
});

/** An agent waiting for a voice: it says it will join in a moment, never that anything is full. */
export const AgentJoining: StoryObj = screen(ENG, {
  state: standup({}, [{ kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" }], [ADA_ID]),
  play: async () => press("Join"),
});

/** Invite an agent: the agents not in the call yet. */
export const InviteAgent: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await press("Invite an agent");
    await dialogOpen("Invite an agent");
  },
});

/** The call keeps going in a small window while I read another channel. */
export const MiniWindow: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async (context) => {
    await press("Join");
    await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
  },
});

/** A DM with Ada: the header's call button starts the call as a bar over the chat. */
export const DmCall: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s) => {
    seedDm(s, { type: "agent", id: ADA_ID }, { ago: 3, body: "The 10:15 deploy failed at the migration step." });
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async () => press("Call Ada"),
});

/** Someone calls me: Decline, Reply or Answer. */
export const Ringing: StoryObj = screen(ENG, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async (context) => {
    serverSays(context as never, "user", {
      type: "call.ringing",
      callId: "call-ring",
      channelId: GENERAL_ID,
      from: { kind: "agent", id: ATLAS_ID },
    });
    await dialogOpen("Atlas is calling");
  },
});

const recap = (state: CallRecapCard["state"] = "posted"): CallRecapCard => ({
  v: 1,
  callId: "call-standup",
  title: "Standup",
  startedAt: at(-30),
  endedAt: at(-16),
  durationMs: 14 * 60_000,
  participants: [
    { kind: "person", id: "u-walter", name: "Walter" },
    { kind: "person", id: "u-maya", name: "Maya" },
    { kind: "agent", id: ADA_ID, name: "Ada" },
    { kind: "agent", id: ATLAS_ID, name: "Atlas" },
  ],
  actionItems: [
    {
      id: "i1",
      text: "Retry the migration and post the result",
      owner: { kind: "agent", id: ATLAS_ID },
      due: "10:40",
      taskNumber: state === "tasks_made" ? 128 : null,
    },
    {
      id: "i2",
      text: "Add a lock timeout check to deploys",
      owner: { kind: "agent", id: ADA_ID },
      due: null,
      taskNumber: state === "tasks_made" ? 129 : null,
    },
    {
      id: "i3",
      text: "Sign off the new app icons",
      owner: { kind: "person", id: "u-maya" },
      due: null,
      taskNumber: null,
    },
  ],
  decisions: ["Retry migration 0412 after the nightly report ends.", "The iOS release waits for the new icons."],
  sections: [{ title: "Deploy", text: "The 10:15 deploy failed on a table lock.", atMs: 65_000 }],
  words: 2140,
  state,
});

const withRecap = (state: CallRecapCard["state"]) => (s: FakeState) => {
  s.voiceCalls = fakeVoiceCalls({
    recaps: { "call-standup": recap(state) },
    transcripts: {
      "call-standup": [
        { speaker: `a:${ADA_ID}`, startMs: 12_000, endMs: 18_000, text: "The login fix is live.", lang: "en" },
        { speaker: "u:u-walter", startMs: 31_000, endMs: 35_000, text: "Great. Maya, anything blocking?", lang: "en" },
      ],
    },
  });
  s.messages.push({
    id: "m-recap",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Call recap: Standup",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { bodyCode: "call_recap", bodyParams: { name: "Standup" }, callRecap: recap(state) },
    createdAt: at(-15),
  } as Message);
  return s;
};

/** The recap card: action items with owners first, decisions, Make tasks. */
export const Recap: StoryObj = screen(ENG, { state: withRecap("posted") });

/** Tasks made: each item names its task. */
export const RecapTasksMade: StoryObj = screen(ENG, { state: withRecap("tasks_made") });

/** The recap opened whole, on its Transcript tab. */
export const RecapTranscript: StoryObj = screen(ENG, {
  state: withRecap("posted"),
  play: async () => {
    await press("Open the recap");
    await dialogOpen("Standup");
    await press("Transcript", "tab");
  },
});

/** Ada's settings: Voice and calls, with a sample of each voice and how much the face reacts. */
export const AgentVoice: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    const ada = s.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.voiceId = "v-warm";
    return s;
  },
});
