import type { Meta, StoryObj } from "@storybook/react-vite";
import { notification } from "../../test/fakes/notifications";
import { ATLAS_ID, ENG_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Reviews",
  parameters: { covers: { route: "/org/$orgId/reviews", files: ["pages/ReviewsPage.tsx"] } },
} satisfies Meta;
export default meta;

export const Decision: StoryObj = screen(`/org/${ORG_ID}/reviews`, {
  state: {
    notifications: [
      notification({
        id: "n-review",
        kind: "agent_question",
        waiting: true,
        actors: [{ type: "agent", id: ATLAS_ID }],
        source: { messageId: "m-2", channelId: ENG_ID },
        latest: { text: "Which cover should we use for the guide?" },
      }),
    ],
  },
});
