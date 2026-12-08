import type { Message, TeamProposalCard } from "@agenteschat/client";
import type { TeamWeekCard } from "@agenteschat/client/lib/team-week";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type FakeState, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { ADA_ID, GENERAL_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";

const meta = {
  title: "Web/Chat/Lodi cards",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: ["components/TeamPlan.tsx", "components/TeamWeekCard.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const DM = `/org/${ORG_ID}/dm/agent/${LODI_ID}`;

const routine = (name: string) => ({
  name,
  prompt: name,
  schedule: "every day at 9:00 AM",
  rule: null,
  cron: "0 9 * * *",
  timezone: "America/New_York",
  description: "Every day at 9:00 AM",
  report: "when_new" as const,
  access: "read" as const,
});

const TEAM: TeamProposalCard = {
  kind: "team_proposal",
  forUserId: "u-walter",
  params: {
    lead: "2 agents for Acme, each in its own channel.",
    agents: [
      {
        name: "Iris",
        handle: "iris",
        role: "Support",
        line: "Answers customers by chat and email.",
        instructions: "Support",
        appearance: { color: "rose", eyes: "happy", accessory: "flower" },
        channel: "support",
        routines: [routine("Daily summary")],
        firstTask: "Answer the oldest message waiting",
      },
      {
        name: "Max",
        handle: "max",
        role: "Developer",
        line: "Fixes the bugs customers report.",
        instructions: "Developer",
        appearance: null,
        channel: "eng",
        routines: [],
        firstTask: "Look at the newest bug",
      },
    ],
    newChannels: ["support"],
    skills: [{ name: "tone", title: "Tone of voice", description: "how Acme writes", body: "", agents: ["iris"] }],
    weekly: routine("The team's week"),
    approvals: "Iris's replies wait for your approval.",
    invite: ["João"],
  },
  state: "pending",
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
};

const WEEK: TeamWeekCard = {
  kind: "team_week",
  forUserId: "u-walter",
  from: "2026-10-07",
  to: "2026-10-14",
  timezone: "America/New_York",
  stats: { done: 46, stuck: 3, waiting: 0, spentNanoUsd: 41_000_000_000, budgetNanoUsd: 80_000_000_000 },
  worked: [{ kind: "runs", agentId: ADA_ID, channelId: GENERAL_ID, count: 38 }],
  rows: [
    {
      id: "routine:ada",
      kind: "routine",
      agentId: ADA_ID,
      channelId: "dm",
      dm: true,
      text: "Send the day's summary",
      count: 3,
      hour: 18,
    },
    {
      id: "stalled:t",
      kind: "stalled",
      issueId: "t-10",
      number: 10,
      title: "The team's skills",
      steps: [12, 13, 14],
      onNumber: 11,
      hours: 4,
      agentId: ADA_ID,
    },
  ],
  proposalIds: [],
  done: {},
  dismissedAt: null,
};

/** Lodi's DM with one card from it: the team it proposes, or the team's week. */
const lodiWith =
  (bodyCode: string, body: string, card: TeamProposalCard | TeamWeekCard, bodyParams: Record<string, string>) =>
  (s: FakeState) => {
    withRightHand(s);
    const channelId = seedDm(s, { type: "agent", id: LODI_ID }, { ago: 10, body: "Hi" });
    s.messages.push({
      id: "m-card",
      channelId,
      threadId: null,
      author: { type: "agent", id: LODI_ID },
      body,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
      meta: { bodyCode, bodyParams, actionCard: structuredClone(card) },
    } as Message);
    return s;
  };

const proposal = lodiWith("team_proposal", "Proposed a team: Iris, Max.", TEAM, { names: "Iris, Max" });
const week = lodiWith("team_week", "Your team's week is ready", WEEK, { from: WEEK.from, to: WEEK.to });

/** Lodi's team card: the agents, their channels and routines, Create the team. */
export const TeamProposal: StoryObj = screen(DM, { state: proposal });

/** Adjust one agent of the proposed team before it is made. */
export const AdjustAgent: StoryObj = screen(DM, {
  state: proposal,
  play: async () => {
    await press("Adjust Iris");
    await dialogOpen("Adjust Iris");
  },
});

/** The proposed team as a map: a column per channel, the people on top. */
export const TeamMap: StoryObj = screen(DM, {
  state: proposal,
  play: async () => {
    await press("See as a map");
    await dialogOpen("The team as a map");
  },
});

/** Lodi's weekly card: four numbers, what worked, its suggestions. */
export const TeamWeek: StoryObj = screen(DM, { state: week });

/** When the weekly card comes, changed from its foot. */
export const TeamWeekSchedule: StoryObj = screen(DM, {
  state: week,
  play: async () => {
    await press("Change");
    await dialogOpen("When it comes");
  },
});
