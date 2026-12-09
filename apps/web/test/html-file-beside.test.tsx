import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { closeAllLiveRooms } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { forgetQuotes, waitingQuotes } from "@agenteschat/client/lib/quotes";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { drafted as draftOf } from "./composer-quotes";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { onScreen, renderApp, screen, settle } from "./render";

/**
 * An HTML file attached in a conversation (fork): opened from its card it docks beside the conversation as an
 * agent's page does, with "Citar" on words selected in it and "Selecionar bloco" on its bar, the quote going to that
 * conversation's composer with the file as its source. Its card still draws it with nothing running, and its window
 * (the viewer) stays in its "…" and on the panel's ↗.
 */

let offScreen = () => {};
afterEach(() => {
  offScreen();
  offScreen = () => {};
  forgetQuotes(draftKeyOf(ENG_ID));
  cleanup();
  closeAllLiveRooms();
  window.localStorage.clear();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
async function openMenu(button: HTMLElement) {
  await act(async () => {
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
  });
  await settle(2);
}
const side = () => document.querySelector("aside.lf-side") as HTMLElement | null;
const bar = () => document.querySelector<HTMLElement>(".quote-pick");
const composerBox = () => document.querySelector(".channel__composer textarea") as HTMLTextAreaElement;
const drafted = () => ({
  text: draftOf(composerBox()),
  sources: waitingQuotes(draftKeyOf(ENG_ID)).map((q) => q.source),
});
const PICKED = { left: 10, top: 40, right: 140, bottom: 58 };

/** An HTML file Ada attached in the engineering channel. */
async function withHtmlFile(state: ReturnType<typeof seedState>, threadId: string | null = null) {
  const api = createFakeApi(state);
  const source = '<h1 id="hero">Painel de vendas</h1><p>Meta batida em novembro</p>';
  const file = await api.artifacts.upload(ORG_ID, new File([source], "painel.html", { type: "text/html" }), {
    channelId: ENG_ID,
  });
  state.messages.push({
    id: "m-page",
    channelId: ENG_ID,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body: "O painel.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: file.id, version: 1 }] },
  });
  return { api, file };
}
async function openFile(aside = side) {
  await click(screen().getByRole("button", { name: "Abrir painel.html" }));
  await settle(6);
  const panel = await waitFor(() => aside() as HTMLElement);
  await waitFor(() => expect(panel.querySelector("iframe")).toBeTruthy());
  return panel;
}
/** The open page's frame, its window stood in for (happy-dom runs no page). */
function pageFrame(panel: HTMLElement) {
  const frame = panel.querySelector("iframe") as HTMLIFrameElement;
  const sent: unknown[] = [];
  const win = { postMessage: (m: unknown) => sent.push(m) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, value: win });
  const says = (data: unknown) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: win as unknown as MessageEventSource, data }));
    });
  return { frame, sent, says };
}

describe("an HTML file attached in a conversation", () => {
  test("its card docks it beside the conversation as a page that runs, its thumbnail still running nothing", async () => {
    const state = seedState();
    const { api, file } = await withHtmlFile(state);
    // Its tile draws the page once it nears the screen.
    offScreen = onScreen(".artifact-tile__page");
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    // The card's thumbnail: a sandbox with no flags (ADR 0025 §3), nothing in it runs.
    const tile = screen().getByRole("button", { name: "Abrir painel.html" }).closest(".artifact-tile") as HTMLElement;
    await waitFor(() => expect(tile.querySelector("iframe")).toBeTruthy());
    expect(tile.querySelector("iframe")?.getAttribute("sandbox")).toBe("");

    const aside = await openFile();
    expect(app.router.state.location.search).toMatchObject({ file: file.id });
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(within(aside).getByText("painel.html", { selector: ".lf-side-item__title" })).toBeTruthy();
    const frame = aside.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("title")).toBe("Página: painel.html");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    // Never inlined into our DOM, never the live file's editor.
    expect(document.getElementById("hero")).toBeNull();
    expect(aside.querySelector(".lf-editor")).toBeNull();
    const acts = Array.from(aside.querySelectorAll(".lf-side-item__bar button")).map(
      (b) => b.getAttribute("aria-label") ?? b.textContent,
    );
    expect(acts).toEqual(["Selecionar bloco", "Mais", "Abrir em janela", "Fechar"]);

    // ↗ closes the panel and opens its window, as before.
    await click(within(aside).getByRole("button", { name: "Abrir em janela" }));
    await settle(6);
    expect(side()).toBeNull();
    const dialog = screen().getByRole("dialog", { name: "painel.html" });
    expect(dialog.querySelector("iframe.artifact-html")?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  });

  test("its card's … still opens the window", async () => {
    const state = seedState();
    const { api } = await withHtmlFile(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openMenu(screen().getByRole("button", { name: "Mais ações: painel.html" }));
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Abrir em janela" }));
    await settle(6);
    expect(side()).toBeNull();
    expect(screen().getByRole("dialog", { name: "painel.html" })).toBeTruthy();
  });

  test("Citar on words selected in it goes to the conversation's composer, the file their source", async () => {
    const state = seedState();
    const { api, file } = await withHtmlFile(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openFile();
    const { sent, says } = pageFrame(aside);
    await says({ agentesHtml: "selection", text: "Meta batida", rect: PICKED });
    expect(bar()).toBeTruthy();
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(bar()).toBeNull();
    expect(sent).toContainEqual({ agentesHtml: "clear" });
    expect(drafted()).toEqual({ text: "> Meta batida", sources: [{ kind: "file", artifactId: file.id }] });
    expect(side()).toBeTruthy();
  });

  test("Selecionar bloco quotes the block clicked in it; Esc turns it off, then closes the panel", async () => {
    const state = seedState();
    const { api, file } = await withHtmlFile(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openFile();
    const { sent, says } = pageFrame(aside);
    await says({ agentesHtml: "ready" });
    const pick = within(aside).getByRole("button", { name: "Selecionar bloco" });
    await click(pick);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    expect(sent.at(-1)).toEqual({ agentesHtml: "pick", on: true });
    await says({ agentesHtml: "block", text: "Painel de vendas", rect: PICKED });
    await settle(2);
    expect(drafted()).toEqual({ text: "> Painel de vendas", sources: [{ kind: "file", artifactId: file.id }] });
    await says({ agentesHtml: "escape" });
    await settle(2);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(side()).toBeTruthy();
    await says({ agentesHtml: "escape" });
    await settle(4);
    expect(side()).toBeNull();
  });

  test("reloaded with the panel open, it opens again as the page, never the live file's editor", async () => {
    const state = seedState();
    const { api, file } = await withHtmlFile(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?file=${file.id}`, { api });
    await settle(4);
    // While its details load: the wait, never the editor.
    expect(document.querySelector(".lf-editor")).toBeNull();
    const aside = await waitFor(() => {
      const panel = side() as HTMLElement;
      expect(panel.querySelector("iframe")).toBeTruthy();
      return panel;
    });
    expect(aside.querySelector(".lf-editor")).toBeNull();
    expect(within(aside).getByRole("button", { name: "Selecionar bloco" })).toBeTruthy();
  });

  test("on a narrow window it opens in the official sheet, with Selecionar bloco too", async () => {
    const real = window.matchMedia.bind(window);
    const media = spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === "(min-width: 1100px)"
        ? ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList)
        : real(query),
    );
    try {
      const state = seedState();
      const { api } = await withHtmlFile(state);
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(12);
      const sheet = await openFile(() => document.querySelector("aside.lf-sheet") as HTMLElement | null);
      expect(within(sheet).getByRole("button", { name: "Selecionar bloco" })).toBeTruthy();
    } finally {
      media.mockRestore();
    }
  });
});

describe("an HTML file attached in a side thread", () => {
  const threadPane = () => screen().queryByRole("complementary", { name: "Thread" }) as HTMLElement | null;
  const threadBox = () => threadPane()?.querySelector("textarea") as HTMLTextAreaElement;

  test("opens in its window: the thread stays open, its draft as typed, nothing docks beside the channel", async () => {
    const state = seedState();
    const { api } = await withHtmlFile(state, "m-1");
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    await act(async () => fireEvent.change(threadBox(), { target: { value: "meu comentário" } }));
    await settle(2);
    await click(within(threadPane() as HTMLElement).getByRole("button", { name: "Abrir painel.html" }));
    await settle(6);
    expect(screen().getByRole("dialog", { name: "painel.html" })).toBeTruthy();
    expect(side()).toBeNull();
    expect(app.router.state.location.search).toMatchObject({ thread: "m-1" });
    expect(app.router.state.location.search).not.toHaveProperty("file");
    expect(threadPane()).toBeTruthy();
    expect(draftOf(threadBox())).toBe("meu comentário");
  });

  test("an agent's page in the thread still docks beside the channel, as before", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const page = await state.drive?.create(ORG_ID, {
      title: "Página de status",
      channelId: ENG_ID,
      content: { kind: "html", html: "<h1>Status</h1>" },
    });
    if (!page) throw new Error("no page");
    state.messages.push({
      id: "t-page",
      channelId: ENG_ID,
      threadId: "m-1",
      author: { type: "agent", id: ADA_ID },
      body: "A página.",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
      meta: { artifacts: [{ id: page.id, version: 1 }] },
    });
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    await click(within(threadPane() as HTMLElement).getByRole("button", { name: "Abrir Página de status" }));
    await settle(6);
    await waitFor(() => expect(side()).toBeTruthy());
    expect(app.router.state.location.search).toMatchObject({ file: page.id });
    expect(screen().queryByRole("dialog")).toBeNull();
  });
});
