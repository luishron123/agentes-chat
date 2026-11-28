import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { UserFont } from "@agenteschat/client";
import {
  appFontCssFamily,
  appFontMetrics,
  type ChatPrefs,
  SYSTEM_FONT_METRICS,
  SYSTEM_FONT_STACK,
} from "@agenteschat/client/lib/chat-look";
import { catalogFont } from "@agenteschat/live";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { loadAppFontStylesheet, usePageAppFont } from "@/chat/look";
import { createFakeApi, type FakeState, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  document.head.querySelectorAll("link[data-app-font]").forEach((el) => {
    el.remove();
  });
});

const USER_FONT_ID = "11111111-2222-4333-8444-555555555555";

const CUSTOM_FONT: UserFont = {
  id: USER_FONT_ID,
  ref: `user:${USER_FONT_ID}`,
  cssFamily: `uf-${USER_FONT_ID}`,
  family: "Acme Brand Sans",
  style: "Regular",
  weight: 400,
  weightRange: null,
  italic: false,
  format: "woff",
  size: 24_000,
  embedding: "installable",
  metrics: { ascent: 0.96, descent: 0.24, capHeight: 0.72, xHeight: 0.5, capMid: 0.02, capTop: 0.72 },
  cssUrl: `/api/app/me/fonts/${USER_FONT_ID}.css`,
  fileUrl: `/api/app/me/fonts/${USER_FONT_ID}/file`,
  staticUrl: `/api/app/me/fonts/${USER_FONT_ID}/static.json`,
  createdAt: "2026-11-28T12:00:00.000Z",
};

function FontHost({ prefs, userFonts }: { prefs?: ChatPrefs; userFonts?: readonly UserFont[] }) {
  usePageAppFont(prefs, userFonts);
  return null;
}

const fontLinks = () => [...document.head.querySelectorAll<HTMLLinkElement>("link[data-app-font]")];
const htmlStyle = (name: string) => document.documentElement.style.getPropertyValue(name);

describe("usePageAppFont and stylesheet loading", () => {
  test("onest removes CSS variables and injects no stylesheet", () => {
    document.documentElement.style.setProperty("--font-sans", "custom");
    render(<FontHost prefs={{ font: "onest" }} />);
    expect(htmlStyle("--font-sans")).toBe("");
    expect(htmlStyle("--cap-mid")).toBe("");
    expect(htmlStyle("--cap-top")).toBe("");
    expect(fontLinks()).toHaveLength(0);
  });

  test("system sets Arial stack and system metrics without injecting a stylesheet", () => {
    const view = render(<FontHost prefs={{ font: "system" }} />);
    expect(htmlStyle("--font-sans")).toBe(SYSTEM_FONT_STACK);
    expect(htmlStyle("--cap-mid")).toBe(`${SYSTEM_FONT_METRICS.capMid}ex`);
    expect(htmlStyle("--cap-top")).toBe(`${SYSTEM_FONT_METRICS.capTop}ex`);
    expect(fontLinks()).toHaveLength(0);
    view.unmount();
    expect(htmlStyle("--font-sans")).toBe("");
    expect(htmlStyle("--cap-mid")).toBe("");
    expect(htmlStyle("--cap-top")).toBe("");
  });

  test("catalog font injects and deduplicates <link> and applies metrics", () => {
    const lexend = catalogFont("lexend");
    expect(lexend).toBeDefined();
    const view = render(<FontHost prefs={{ font: "lexend" }} />);
    loadAppFontStylesheet("lexend");
    loadAppFontStylesheet("lexend");
    const links = fontLinks();
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("/api/fonts/lexend.css");
    expect(links[0]?.dataset.appFont).toBe("lexend");
    expect(htmlStyle("--font-sans")).toBe(appFontCssFamily("lexend"));
    expect(htmlStyle("--cap-mid")).toBe(`${lexend?.metrics.capMid}ex`);
    expect(htmlStyle("--cap-top")).toBe(`${lexend?.metrics.capTop}ex`);
    view.unmount();
    expect(htmlStyle("--font-sans")).toBe("");
  });

  test("user:<uuid> injects authenticated stylesheet and applies custom font metrics", () => {
    const view = render(<FontHost prefs={{ font: CUSTOM_FONT.ref }} userFonts={[CUSTOM_FONT]} />);
    const links = fontLinks();
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe(`/api/app/me/fonts/${USER_FONT_ID}.css`);
    expect(links[0]?.dataset.appFont).toBe(`user:${USER_FONT_ID}`);
    const metrics = appFontMetrics(CUSTOM_FONT.ref, [CUSTOM_FONT]);
    expect(htmlStyle("--font-sans")).toBe(appFontCssFamily(CUSTOM_FONT.ref));
    expect(htmlStyle("--cap-mid")).toBe(`${metrics.capMid}ex`);
    expect(htmlStyle("--cap-top")).toBe(`${metrics.capTop}ex`);
    view.unmount();
    expect(htmlStyle("--font-sans")).toBe("");
  });
});

describe("Sua conta › Conversa › Fonte", () => {
  const openAccountSettings = async (state: FakeState) => {
    await renderApp(`/org/${ORG_ID}/settings/account`, { api: createFakeApi(state) });
    await settle(8);
  };
  const click = async (el: Element) => {
    await act(async () => fireEvent.click(el));
    await settle(4);
  };

  test("opens picker without eager-loading catalog, searches Lexend, filters categories, and picks a font", async () => {
    const state = withChatPrefs(seedState());
    await openAccountSettings(state);
    const fontLabel = screen().getByText("Fonte");
    const fontRow = fontLabel.closest(".settings-row") as HTMLElement;
    expect(fontRow.textContent).toContain("Onest");

    await click(within(fontRow).getByRole("button", { name: "Escolher…" }));
    const dialog = screen().getByRole("dialog", { name: "Fonte" });
    // Opening the dialog with default Onest does not inject all 45 catalog stylesheets.
    expect(fontLinks()).toHaveLength(0);

    const search = within(dialog).getByRole("searchbox", { name: "Buscar fontes" });
    await act(async () => fireEvent.change(search, { target: { value: "Lexend" } }));
    const lexendBtn = within(dialog).getByRole("button", { name: /Lexend/ });
    await click(lexendBtn);

    expect(state.calls).toContainEqual({ method: "orgs.setChatPrefs", args: [ORG_ID, { font: "lexend" }] });
    expect(fontLinks().map((l) => l.dataset.appFont)).toContain("lexend");
    expect(htmlStyle("--font-sans")).toBe(appFontCssFamily("lexend"));

    // Clear search and filter by category (Monoespaçadas).
    await act(async () => fireEvent.change(search, { target: { value: "" } }));
    await click(within(dialog).getByRole("button", { name: "Monoespaçadas" }));
    expect(within(dialog).getByRole("button", { name: /JetBrains Mono/ })).toBeDefined();
    expect(within(dialog).queryByRole("button", { name: /Lexend/ })).toBeNull();
  });

  test("uploads a custom .woff font and removes it cleanly", async () => {
    const state = withChatPrefs(seedState());
    await openAccountSettings(state);
    const fontRow = screen().getByText("Fonte").closest(".settings-row") as HTMLElement;
    await click(within(fontRow).getByRole("button", { name: "Escolher…" }));
    const dialog = screen().getByRole("dialog", { name: "Fonte" });

    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File([new Uint8Array([1, 2, 3, 4])], "StudioSans.woff", { type: "font/woff" });
    await act(async () => {
      if (input) fireEvent.change(input, { target: { files: [file] } });
    });
    await settle(6);

    expect(state.calls.some((c) => c.method === "userFonts.upload")).toBe(true);
    const uploaded = state.userFonts?.[0];
    expect(uploaded?.family).toBe("StudioSans");
    expect(state.me?.organizations[0]?.chatPrefs?.font).toBe(uploaded?.ref);

    const removeBtn = within(dialog).getByRole("button", { name: "Remover StudioSans" });
    await click(removeBtn);
    await settle(6);

    expect(state.calls.some((c) => c.method === "userFonts.remove")).toBe(true);
    expect(state.userFonts).toHaveLength(0);
    expect(state.me?.organizations[0]?.chatPrefs?.font).toBe("onest");
  });
});
