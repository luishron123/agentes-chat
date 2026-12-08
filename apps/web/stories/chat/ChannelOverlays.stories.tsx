import type { AgentAction, MessagePin, RunConsultation } from "@agenteschat/client";
import { HOVERLESS } from "@agenteschat/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Channel overlays",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "components/AgentActions.tsx",
        "components/ChannelPins.tsx",
        "components/ConsultationDialog.tsx",
        "components/channel-actions.tsx",
        "components/ChartBlock.tsx",
        "components/CodeBlock.tsx",
        "components/DeleteChannelDialog.tsx",
        "components/LeaveChannelDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const edit = (change: (s: FakeState) => void) => (s: FakeState) => {
  change(s);
  return s;
};

const made = (id: string, number: number, title: string): AgentAction => ({
  id,
  kind: "issue.created",
  agentId: ADA_ID,
  messageId: "m-act",
  requestedByUserId: "u-walter",
  target: { type: "issue", id: `iss-${number}`, number, title },
  params: { number, title },
  createdAt: at(-2),
  undoableUntil: at(3),
  undoneAt: null,
  undoneByUserId: null,
  redoneAt: null,
});

/**
 * Ada's reply that made two tasks and merged a pull request. On a touch screen a tap on a row's words lists each
 * change whole; with a pointer the row's tip says it, and nothing opens.
 */
export const ChangesList: StoryObj = screen(ENG, {
  state: edit((s) => {
    s.messages.push(
      said("m-act", { type: "agent", id: ADA_ID }, "Done: the two follow-ups are tasks now and the fix is merged.", 2, {
        agentRunId: "r-act",
        actions: [
          made("act-1", 58, "Retry the refresh after a clock skew"),
          made("act-2", 59, "Log the token's expiry in seconds"),
          {
            ...made("act-3", 12, "acme/shop"),
            kind: "pr.merged",
            target: { type: "repository", id: "acme/shop", title: "acme/shop" },
            params: { repo: "acme/shop", number: 12 },
          },
        ],
      }),
    );
  }),
  play: async () => {
    const group = within(await page().findByRole("group", { name: "Changes by Ada" }, { timeout: 5000 }));
    if (!window.matchMedia(HOVERLESS).matches) return;
    await userEvent.click(await group.findByRole("button", { name: /^Created tasks/ }, { timeout: 5000 }));
    await dialogOpen("Changes by Ada");
  },
});

const PINNED = said("m-pinned", { type: "person", id: "u-joao" }, "Deploys go out after 6 PM, Monday to Thursday.", 90);
const pins: MessagePin[] = [
  {
    messageId: PINNED.id,
    channelId: ENG_ID,
    threadId: null,
    pinnedByUserId: "u-joao",
    pinnedAt: at(-80),
    message: PINNED,
  },
];

/**
 * The header's pin. A phone's header has no room for it: it is in the head of the members sheet, which the header's
 * members button opens.
 */
const openPins = async () => {
  if (page().queryAllByRole("button", { name: "Pinned messages" }).length === 0) await press(/^Channel members/);
  await press("Pinned messages");
  await dialogOpen("Pinned messages in #eng");
};

/** The header's pin: every message pinned in #eng. */
export const PinnedMessages: StoryObj = screen(ENG, {
  state: edit((s) => {
    s.messages.push(PINNED);
  }),
  prepare: (api) => {
    api.pins = { list: async () => pins, pin: async () => ({}) as never, unpin: async () => {} };
  },
  play: openPins,
});

/** The header's pin with nothing pinned yet. */
export const NoPinnedMessages: StoryObj = screen(ENG, {
  prepare: (api) => {
    api.pins = { list: async () => [], pin: async () => ({}) as never, unpin: async () => {} };
  },
  play: openPins,
});

const QUESTION = "What does the refresh token's expiry look like in the logs since 9 o'clock?";
const ANSWER = "Every refresh since 9:02 compares seconds with milliseconds, so each token reads as expired.";
const consultation: RunConsultation = {
  id: "q1",
  runId: "r-asked",
  agentId: ADA_ID,
  consultedAgentId: ATLAS_ID,
  consultedRunId: "atlas-run",
  status: "answered",
  waiting: null,
  question: QUESTION,
  answer: ANSWER,
  createdAt: at(-40),
  answeredAt: at(-5),
  expiresAt: at(10),
};

/** A question Ada asked Atlas for her reply: the line before it opens what the two said. */
export const AgentsTalk: StoryObj = screen(ENG, {
  state: edit((s) => {
    s.messages.push(
      said(
        "msg-asked",
        { type: "agent", id: ADA_ID },
        "I asked Atlas for the logs; the fix follows once they're in.",
        45,
        {
          agentRunId: "r-asked",
          meta: {},
        },
      ),
    );
    s.consultations = { [ENG_ID]: [consultation] };
    s.consultationConversations = {
      q1: {
        consultation,
        messages: [
          said("dm-q", { type: "agent", id: ADA_ID }, QUESTION, 40, { agentRunId: "r-asked" }, "dm-ada-atlas"),
          said("dm-a", { type: "agent", id: ATLAS_ID }, ANSWER, 5, { agentRunId: "atlas-run" }, "dm-ada-atlas"),
        ],
      },
    };
  }),
  play: async () => {
    const row = await waitFor(
      () => {
        const button = document.querySelector<HTMLElement>(".talk-line button");
        if (!button) throw new Error("no talk line yet");
        return button;
      },
      { timeout: 5000 },
    );
    await userEvent.click(row);
    await dialogOpen();
  },
});

/** Nobody picked my message: its check says so, and "Call an agent" lists the channel's agents. */
export const CallAnAgent: StoryObj = screen(ENG, {
  state: edit((s) => {
    s.messages.push(
      said("m-nobody", { type: "person", id: "u-walter" }, "Did anyone see the error on the checkout page?", 1, {
        receipts: { seenBy: [ADA_ID, ATLAS_ID], pickedBy: [], handled: [] },
      }),
    );
  }),
  play: async () => {
    const [check] = await page().findAllByRole("button", { name: /No agent will answer/ }, { timeout: 5000 });
    await userEvent.click(check as HTMLElement);
    const seen = await dialogOpen();
    await userEvent.click(within(seen).getByRole("button", { name: "Call an agent" }));
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});

const CHART = {
  type: "bar",
  title: "Failed sign-ins by hour",
  subtitle: "Since the 9 o'clock deploy",
  labels: ["9:00", "10:00", "11:00", "12:00", "13:00"],
  series: [
    { name: "Web", values: [12, 48, 51, 39, 7] },
    { name: "Phone", values: [4, 17, 22, 15, 2] },
  ],
};

/** A chart in a reply, opened full screen: bigger, with its table under it. */
export const ChartFullScreen: StoryObj = screen(ENG, {
  state: edit((s) => {
    s.messages.push(
      said(
        "m-chart",
        { type: "agent", id: ADA_ID },
        `Here are the failed sign-ins:\n\n\`\`\`chart\n${JSON.stringify(CHART)}\n\`\`\``,
        2,
        { agentRunId: "r-chart" },
      ),
    );
  }),
  play: async () => {
    const [expand] = (await page().findAllByRole("button", { name: "Full screen" }, { timeout: 5000 })).slice(-1);
    await userEvent.click(expand as HTMLElement);
    await dialogOpen("Failed sign-ins by hour");
  },
});

const CODE = [
  "export function tokenExpired(token: { expiresAt: number }, now = Date.now()) {",
  "  // expiresAt is in seconds; Date.now() is in milliseconds.",
  "  return token.expiresAt * 1000 <= now;",
  "}",
  "",
  "export function refreshIfNeeded(token: { expiresAt: number; refresh: () => Promise<void> }) {",
  "  if (!tokenExpired(token)) return Promise.resolve();",
  "  return token.refresh();",
  "}",
].join("\n");

/** A code block in a reply, opened full screen with its line numbers. */
export const CodeFullScreen: StoryObj = screen(ENG, {
  state: edit((s) => {
    s.messages.push(
      said("m-code", { type: "agent", id: ADA_ID }, `The fix:\n\n\`\`\`ts\n${CODE}\n\`\`\``, 2, {
        agentRunId: "r-code",
      }),
    );
  }),
  play: async () => {
    const [expand] = (await page().findAllByRole("button", { name: "Full screen" }, { timeout: 5000 })).slice(-1);
    await userEvent.click(expand as HTMLElement);
    await dialogOpen();
  },
});

/** The header's ⋯, then Edit channel: the channel's details dialog, and its own ⋯. */
const detailsMenu = async () => {
  const all = await page().findAllByRole("button", { name: "More options" }, { timeout: 5000 });
  const header = all.find((b) => b.closest(".channel__header") && b.checkVisibility()) ?? (all[0] as HTMLElement);
  await userEvent.click(header);
  await userEvent.click(await page().findByRole("menuitem", { name: "Edit channel" }, { timeout: 5000 }));
  const details = await dialogOpen();
  await userEvent.click(within(details).getByRole("button", { name: "More options" }));
  return page().findByRole("menu", {}, { timeout: 5000 });
};

/** Deleting #eng for good: what goes, and its name typed to confirm. */
export const DeleteChannel: StoryObj = screen(ENG, {
  play: async () => {
    const menu = await detailsMenu();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Delete channel" }));
    await dialogOpen(/Delete/);
  },
});

/** Leaving a private channel asks first: only someone in it can bring me back. */
export const LeavePrivateChannel: StoryObj = screen(ENG, {
  state: edit((s) => {
    for (const c of s.channels) if (c.id === ENG_ID) c.visibility = "private";
  }),
  play: async () => {
    const menu = await detailsMenu();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Leave channel" }));
    await dialogOpen(/Leave/);
  },
});
