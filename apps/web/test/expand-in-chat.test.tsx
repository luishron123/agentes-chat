import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { forgetQuoteDrafts } from "@/hooks/useQuoteDraft";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  forgetQuoteDrafts();
  cleanup();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
/** Opens a "…" menu (Radix opens on its key, not on a synthetic click). */
async function openMenu(button: HTMLElement) {
  await act(async () => {
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
  });
  await settle(2);
}
async function esc() {
  await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
  await settle(2);
}
const DM_ID = `dm-${ADA_ID}`;
const linkTo = (id: string, thread = "") =>
  `${window.location.origin}/org/${ORG_ID}/${thread ? `threads/${thread}` : `c/${ENG_ID}`}?m=${id}`;

/** A panel of Ada's in `channelId` (in thread `threadId` when given), on message `messageId`; the API to render with. */
async function withPanel(
  state: ReturnType<typeof seedState>,
  { channelId = ENG_ID, threadId = null as string | null, messageId = "p-1", html = false } = {},
) {
  // The fake API gives the state its Drive.
  const api = createFakeApi(state);
  const panel = await state.drive?.create(ORG_ID, {
    title: "Painel de margem",
    channelId,
    content: html
      ? { kind: "block", html: "<p>Margem de 30% no plano anual</p>" }
      : {
          kind: "block",
          spec: {
            parts: [
              { type: "text", text: "Margem de 30% no plano anual" },
              { type: "field", name: "nota", label: "Nota", value: "rascunho" },
            ],
          },
        },
  });
  state.messages.push({
    id: messageId,
    channelId,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body: "Montei o painel",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: panel?.id, version: 1 }] },
  } as Message);
  if (!panel) throw new Error("no panel");
  return api;
}

/** The panel's card in its message (in `root`). */
const card = (root: ParentNode = document) =>
  root.querySelector(".live-block[aria-label='Painel de margem']") as HTMLElement;
const expanded = (root: ParentNode = document) => root.querySelector(".chat-expanded") as HTMLElement | null;
async function openLarge(root: ParentNode = document) {
  await click(within(card(root)).getByRole("button", { name: "Abrir grande" }));
  await settle(4);
}
const bar = () => screen().queryByRole("toolbar", { name: "Citar este trecho" });
const chips = (root: HTMLElement = document.body) =>
  Array.from(root.querySelectorAll<HTMLElement>(".ac-composer__quote-said")).map((c) =>
    (c.textContent ?? "").trim().replace(/\.$/, ""),
  );
const posted = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as { body: string; threadId?: string });

/** Selects `text` inside `el`, then lets the mouse go, as a person would. */
async function selectText(el: HTMLElement, text: string) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(text)) node = n as Text;
  if (!node) throw new Error(`no text "${text}"`);
  const at = node.data.indexOf(text);
  await act(async () => {
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(node.parentElement ?? document.body);
  });
  await settle(3);
}

describe("a panel opened large in its conversation", () => {
  test("in a channel: over the messages alone, header and composer free, the list kept as it was under it", async () => {
    const state = seedState();
    const api = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const list = document.querySelector(".channel__messages") as HTMLElement;
    list.scrollTop = 140;
    const before = list.scrollTop;
    await openLarge();

    const big = expanded() as HTMLElement;
    expect(big).toBeTruthy();
    // In the messages' room: the header above it and the composer under it stay out of it.
    expect(big.parentElement?.classList.contains("channel__stage")).toBe(true);
    expect(big.parentElement?.contains(list)).toBe(true);
    expect(big.contains(document.querySelector(".channel__composer"))).toBe(false);
    expect(document.querySelector(".channel__header")).toBeTruthy();
    expect(within(big).getByText("Painel de margem")).toBeTruthy();
    expect(within(big).getByText("Margem de 30% no plano anual")).toBeTruthy();
    expect(big.getAttribute("data-message-id")).toBe("p-1");
    // The list stays under it, out of reach, and no window opened.
    expect(list.isConnected).toBe(true);
    expect(list.hasAttribute("inert")).toBe(true);
    expect(screen().queryByRole("dialog")).toBeNull();
    // The floating date and "to the latest" stay away meanwhile.
    expect(document.querySelector(".channel__date")).toBeNull();

    await click(within(big).getByRole("button", { name: "Fechar" }));
    await settle(2);
    expect(expanded()).toBeNull();
    expect(document.querySelector(".channel__messages")).toBe(list);
    expect(list.scrollTop).toBe(before);
    expect(list.hasAttribute("inert")).toBe(false);
  });

  test("its …: Abrir em janela opens the old window in its place; versions and download are there too", async () => {
    const state = seedState();
    const api = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openLarge();
    await openMenu(within(expanded() as HTMLElement).getByRole("button", { name: "Mais" }));
    const menu = screen().getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Ver versões" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Baixar" })).toBeTruthy();
    await click(within(menu).getByRole("menuitem", { name: "Abrir em janela" }));
    await settle(6);
    expect(screen().getByRole("dialog", { name: /Painel de margem/ })).toBeTruthy();
    expect(expanded()).toBeNull();
  });

  test("Citar in it goes to this conversation's composer; it stays open after sending until closed", async () => {
    const state = seedState();
    const api = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openLarge();
    await selectText(expanded() as HTMLElement, "Margem de 30%");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips()).toEqual(["Citação de Ada · Painel de margem: Margem de 30%"]);
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe(`> Margem de 30%\n— Ada · Painel de margem · ${linkTo("p-1")}`);
    expect(expanded()).toBeTruthy();
  });

  test("Esc: the Citar bar first, then the panel; the conversation stays", async () => {
    const state = seedState();
    const api = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openLarge();
    await selectText(expanded() as HTMLElement, "Margem de 30%");
    expect(bar()).toBeTruthy();
    await esc();
    expect(bar()).toBeNull();
    expect(expanded()).toBeTruthy();
    await esc();
    expect(expanded()).toBeNull();
    expect(document.querySelector(".channel__composer")).toBeTruthy();
  });

  test("in a thread's panel: it opens there, not in the channel; Citar goes to the thread's composer; Esc closes it before the thread", async () => {
    const state = seedState();
    const api = await withPanel(state, { threadId: "m-1", messageId: "t-1" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    const thread = screen().getByRole("complementary", { name: "Thread" });
    await openLarge(thread);
    const big = expanded(thread) as HTMLElement;
    expect(big).toBeTruthy();
    // The channel's own list stays as it is; only the thread's list is under it.
    expect(document.querySelectorAll(".chat-expanded")).toHaveLength(1);
    expect(big.closest(".thread-panel__chat")).toBeTruthy();

    await selectText(big, "Margem de 30%");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips(thread)).toEqual(["Citação de Ada · Painel de margem: Margem de 30%"]);
    expect(chips()).toHaveLength(1);
    await click(within(thread).getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)).toMatchObject({
      body: `> Margem de 30%\n— Ada · Painel de margem · ${linkTo("t-1", "m-1")}`,
      threadId: "m-1",
    });

    await esc();
    expect(expanded()).toBeNull();
    expect(screen().getByRole("complementary", { name: "Thread" })).toBeTruthy();
    await esc();
    await settle(4);
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
  });

  test("in a DM: it opens over the DM's messages and closes", async () => {
    const state = seedState();
    state.dms.push({ channelId: DM_ID, with: { type: "agent", id: ADA_ID, name: "Ada", handle: "ada" } });
    const api = await withPanel(state, { channelId: DM_ID });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(12);
    await openLarge();
    const big = expanded() as HTMLElement;
    expect(big?.parentElement?.classList.contains("channel__stage")).toBe(true);
    expect(screen().queryByRole("dialog")).toBeNull();
    await click(within(big).getByRole("button", { name: "Fechar" }));
    await settle(2);
    expect(expanded()).toBeNull();
  });

  test("a page of its own (a frame) opens large too, its words not for Citar", async () => {
    const state = seedState();
    const api = await withPanel(state, { html: true });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openLarge();
    const big = expanded() as HTMLElement;
    expect(big).toBeTruthy();
    expect(big.querySelector(".msg-quotable")).toBeNull();
  });

  test("on a phone nothing changes: the panel opens in its window", async () => {
    const media = spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(max-width: 760px)",
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    try {
      const state = seedState();
      const api = await withPanel(state);
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(12);
      await openLarge();
      expect(expanded()).toBeNull();
      expect(screen().getByRole("dialog", { name: /Painel de margem/ })).toBeTruthy();
      // No "Abrir em janela" in its … there: the window is what opens already.
      await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
      await settle(4);
      await openMenu(within(card()).getByRole("button", { name: "Mais" }));
      expect(within(screen().getByRole("menu")).queryByRole("menuitem", { name: "Abrir em janela" })).toBeNull();
    } finally {
      media.mockRestore();
    }
  });
});
