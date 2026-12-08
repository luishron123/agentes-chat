import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID, screen } from "../app";
import { newcomer } from "../onboarding/setup";

// The pages with a top of their own start under a Mac's window buttons in the desktop app.
const meta = {
  title: "Desktop/Web app/Onboarding",
  tags: ["fixed-size"],
  parameters: {
    covers: {
      route: "/onboarding",
      desktop: [
        "css/html[data-desktop=mac]:not([data-fullscreen]) .onbw__top",
        "css/html[data-desktop=mac]:not([data-fullscreen]) .onb__rail",
        "css/pages/new-agent.css html[data-desktop] .shell .newag",
      ],
    },
  },
} satisfies Meta;
export default meta;

/** The onboarding's top bar (the logo and the account) under the window buttons. */
export const TopBar: StoryObj = screen("/onboarding", { state: () => newcomer(), desktop: {} });
TopBar.name = "Onboarding under the window buttons";

/** A new agent's steps: the rail's logo under the window buttons. */
export const NewAgentRail: StoryObj = screen(`/org/${ORG_ID}/agents/new`, { desktop: {} });
NewAgentRail.name = "New agent's rail under the window buttons";
