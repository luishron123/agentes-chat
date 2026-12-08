import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { screen } from "../app";
import { HAS_PASSWORD, out } from "../onboarding/setup";

// Sign-in in the desktop app's window: no title bar there, the logo clears a Mac's window buttons, and a provider's
// sign-in goes through the browser.
const meta = {
  title: "Desktop/Web app/Sign in",
  tags: ["fixed-size"],
  parameters: {
    covers: {
      route: "/login",
      desktop: ["pages/AuthPage.tsx#AuthPage", "routes/__root.tsx#Root", "css/html[data-desktop] .auth__logo"],
    },
  },
} satisfies Meta;
export default meta;

const BOTH = { socialProviders: { google: true, github: true } };

/** The logo clears the window buttons; Google and GitHub sign in through the browser. */
export const SignIn: StoryObj = screen("/login", { state: out(HAS_PASSWORD, BOTH), desktop: {} });
SignIn.name = "Sign in on a Mac";

/**
 * The server the app runs on this Mac, its owner signed out by hand: Continue on this Mac signs them in with the app,
 * and no provider is offered.
 */
export const ServerHere: StoryObj = screen("/login", {
  state: out(HAS_PASSWORD, BOTH),
  prepare: () => storage.set(STORAGE_KEYS.signedOut, "1"),
  desktop: { status: { local: true } },
  play: async () => {
    await expect(
      await within(document.body).findByRole("button", { name: /Continue on this Mac/ }, { timeout: 5000 }),
    ).toBeVisible();
  },
});
ServerHere.name = "Sign in on the server this Mac runs";
