import type { ChatStyle } from "@agenteschat/client/lib/chat-look";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { waitFor } from "storybook/test";
import { type FakeState, seedDm, withChatPrefs } from "../../test/fake-api";
import { ADA_ID, NOW, ORG_ID, screen } from "../app";
import { said } from "./said";

const meta = {
  title: "Web/Chat/Requests",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: [
        "components/RequestCard.tsx",
        "components/ApprovalAsk.tsx",
        "components/ChatCards.tsx",
        "components/code/CodeSuggestionCard.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/**
 * One conversation where Ada asks for four things in a row (a code session, an approval, a question and a secret), each
 * one more of its messages (ADR 0273, addendum of 2026-12-13): no sky or face of its own, one width, the wait mark
 * leading its first line while it waits for the viewer. `askerId`: who the code session was suggested to.
 */
const asks =
  (style: ChatStyle, askerId?: string) =>
  (s: FakeState): FakeState => {
    const dm = seedDm(s, { type: "agent", id: ADA_ID }, { ago: 40, body: "Hi Ada" });
    const me = s.me?.user.id ?? "";
    const ada = { type: "agent", id: ADA_ID } as const;
    const run = { agentRunId: "r-asks" };
    s.messages.push(
      said("q-1", { type: "person", id: me }, "Can you group the agents in the sidebar?", 30, {}, dm),
      said("q-2", ada, "I'll look at the screenshot and find the project for this sidebar change.", 29, run, dm),
      said(
        "q-3",
        ada,
        "A code session lets me build and test the groups you open and close before the change goes in.",
        28,
        {
          ...run,
          meta: {
            codeSuggestion: {
              id: "s-1",
              agentId: ADA_ID,
              repo: "shop",
              title: "Group agents in the sidebar",
              request: "Can you group the agents in the sidebar?",
              requestMessageId: "q-1",
              askerId: askerId ?? me,
              status: "pending",
            },
          },
        },
        dm,
      ),
      said("q-4", ada, "I fixed the token refresh and opened PR #42 with its test.", 6, run, dm),
      said(
        "q-5",
        ada,
        "Approval request: Merge PR #42 into main",
        5,
        {
          ...run,
          meta: {
            approvalId: "ap-merge",
            bodyCode: "approval_request",
            bodyParams: { title: "Merge PR #42 into main" },
          },
        },
        dm,
      ),
      said(
        "q-6",
        ada,
        "",
        4,
        {
          ...run,
          meta: {
            question: {
              id: "q-ask",
              agentId: ADA_ID,
              runId: "r-asks",
              channelId: dm,
              threadId: null,
              messageId: "q-6",
              text: "Do I roll back the 9 am deploy or wait for the fix?",
              choices: ["Roll back now", "Wait for the fix"],
              status: "open",
              answer: null,
              answeredByUserId: null,
            },
          },
        },
        dm,
      ),
    );
    const secretRequest = {
      id: "00000000-0000-4000-8000-0000000000e9",
      agentId: ADA_ID,
      channelId: dm,
      threadId: null,
      messageId: "q-7",
      requestedForUserId: me,
      name: "NPM_TOKEN",
      purpose: "publish the package to npm",
      target: { kind: "env" },
      machineId: null,
      publicKey: "pk",
      status: "pending",
      expiresAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
      deliveredAt: null,
      removed: false,
    };
    s.messages.push(
      said(
        "q-7",
        ada,
        "Secret request: NPM_TOKEN",
        2,
        { ...run, meta: { secretRequestId: secretRequest.id, secretRequest } },
        dm,
      ),
    );
    // The seed's merge request, asked here: its card is message q-5.
    const approval = s.approvals.find((a) => a.id === "ap-merge");
    if (approval)
      Object.assign(approval, {
        channelId: dm,
        threadId: null,
        messageId: "q-5",
        createdAt: ago(5),
        why: "The tests passed and João approved the review. The merge ships the login fix.",
      });
    const org = s.me?.organizations[0];
    if (org) org.showActivity = false;
    return withChatPrefs(s, { dmStyle: style, channelStyle: style });
  };

/** Waits for the four requests. */
const arrived = async () => {
  await waitFor(
    () => {
      if (document.querySelectorAll(".ac-msg__body > .rq").length < 4)
        throw new Error("the four requests aren't in yet");
    },
    { timeout: 5000 },
  );
};

/** In Bolhas: each request as wide as the widest bubble, its corners joined to the turn's bubbles around it. */
export const InBubbles: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("bubbles"),
  play: arrived,
});

/** Without bubbles: each request a card's width, under its message's name. */
export const InComfortable: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("comfortable"),
  play: arrived,
});

/** The code session was suggested to someone else: who it waits for, where the buttons would be, and nothing to press. */
export const WaitingForSomeoneElse: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: asks("bubbles", "u-joao"),
  play: arrived,
});
