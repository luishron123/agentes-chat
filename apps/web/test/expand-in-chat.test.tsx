import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { closeAllLiveRooms, type Message } from "@agenteschat/client";
import { MAX_QUOTE_CHARS } from "@agenteschat/client/lib/quotes";
import { SYSTEM } from "@agenteschat/live";
import { type DocBlock, writeDocument } from "@agenteschat/live/document";
import { getCell, setValues, sheetIds, sheetLocale } from "@agenteschat/live/spreadsheet";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { TextSelection } from "prosemirror-state";
import { docViewOf } from "@/components/live/document";
import { forgetQuoteDrafts } from "@/hooks/useQuoteDraft";
import { ADA_ID, createFakeApi, ENG_ID, fakeLiveOf, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  forgetQuoteDrafts();
  cleanup();
  closeAllLiveRooms();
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

/** Pretends the window is a phone's (the app's compact width) while `run` runs. */
async function onPhone(run: () => Promise<void>) {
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
    await run();
  } finally {
    media.mockRestore();
  }
}

/** Positions (ProseMirror's): the heading's words 1–8, the paragraph's 10–33 ("Pessoas" 10–17). */
const DOC: DocBlock[] = [
  { type: "heading", id: "h1aaaaaaaa", level: 1, runs: [{ text: "Público" }] },
  { type: "paragraph", id: "p1aaaaaaaa", runs: [{ text: "Pessoas de 25 a 40 anos" }] },
];

/** A document of Ada's on message `messageId` in the engineering channel (in thread `threadId` when given). */
async function withDocument(
  state: ReturnType<typeof seedState>,
  { threadId = null as string | null, messageId = "d-1" } = {},
) {
  const api = createFakeApi(state);
  const live = fakeLiveOf.get(api);
  if (!live) throw new Error("no live fake");
  const file = await live.addFile(ORG_ID, {
    kind: "document",
    title: "Campanha de verão",
    channelId: ENG_ID,
    init: (doc) => void writeDocument(doc, DOC, SYSTEM),
  });
  state.messages.push({
    id: messageId,
    channelId: ENG_ID,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body: "Escrevi o documento",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: file.id, version: 1 }] },
  } as Message);
  return { api, file };
}

const docView = (root: ParentNode = document) => docViewOf(root.querySelector(".chat-expanded .lf-doc__body"));
/** Clicks the document's card (in `root`) and waits for its words in the editor. */
async function openDocument(root: HTMLElement = document.body) {
  await click(within(root).getByRole("button", { name: "Abrir Campanha de verão" }));
  await waitFor(() => expect(docView(root)?.state.doc.textContent).toContain("Pessoas"));
  await settle(2);
}
/** Selects `from`–`to` in the open document, then its "Citar". */
async function quoteInDocument(from: number, to: number) {
  const view = docView();
  if (!view) throw new Error("no editor");
  act(() => {
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
  });
  const quote = await waitFor(() => within(expanded() as HTMLElement).getByRole("button", { name: "Citar" }));
  await click(quote);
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
    await onPhone(async () => {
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
    });
  });
});

describe("a document opened large in its conversation", () => {
  test("its card opens it over the messages, live and editable; Abrir no Drive on top goes to its page", async () => {
    const state = seedState();
    const { api, file } = await withDocument(state);
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const list = document.querySelector(".channel__messages") as HTMLElement;
    await openDocument();
    const big = expanded() as HTMLElement;
    expect(big.getAttribute("data-kind")).toBe("document");
    expect(big.parentElement?.classList.contains("channel__stage")).toBe(true);
    expect(big.contains(document.querySelector(".channel__composer"))).toBe(false);
    expect(list.hasAttribute("inert")).toBe(true);
    expect(within(big).getByText("Campanha de verão", { selector: ".chat-expanded__title" })).toBeTruthy();
    // Live: what is typed lands in the file.
    const view = docView() ?? null;
    expect(view?.editable).toBe(true);
    act(() => {
      view?.dispatch(view.state.tr.insertText("Novo: ", 10));
    });
    await settle(2);
    expect(docView()?.state.doc.textContent).toContain("Novo: Pessoas");
    // "Abrir no Drive" on its bar: the file's own page.
    const bar = big.querySelector(".chat-expanded__bar") as HTMLElement;
    await click(within(bar).getByRole("button", { name: "Abrir no Drive" }));
    await settle(8);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/drive/${file.id}`);
    expect(expanded()).toBeNull();
  });

  test("its card's … opens its page too", async () => {
    const state = seedState();
    const { api, file } = await withDocument(state);
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openMenu(screen().getByRole("button", { name: "Mais ações: Campanha de verão" }));
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Abrir no Drive" }));
    await settle(8);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/drive/${file.id}`);
  });

  test("Citar in it goes to this conversation's composer, named for the file with its link; it stays open after sending", async () => {
    const state = seedState();
    const { api, file } = await withDocument(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openDocument();
    await quoteInDocument(10, 17);
    expect(chips()).toEqual(["Citação de Campanha de verão: Pessoas"]);
    // Never "Sobre o trecho" over the composer: that is the file's own conversation's.
    expect(document.querySelector(".lf-quote")).toBeNull();
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    const sent = state.calls.filter((c) => c.method === "chat.post").at(-1)?.args[2] as
      | { body: string; liveRef?: unknown }
      | undefined;
    expect(sent?.body).toBe(
      `> Pessoas\n— Campanha de verão · ${window.location.origin}/org/${ORG_ID}/drive?artifact=${file.id}`,
    );
    expect(sent?.liveRef).toBeUndefined();
    expect(expanded()).toBeTruthy();
  });

  test("Esc while writing in it stays the file's: it leaves the text; the next Esc closes it", async () => {
    const state = seedState();
    const { api } = await withDocument(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openDocument();
    const view = docView();
    act(() => view?.focus());
    // As a browser sends it: with its keyCode, which the editor always takes (`preventDefault`) for itself.
    await act(async () => fireEvent.keyDown(view?.dom as HTMLElement, { key: "Escape", keyCode: 27 }));
    await settle(2);
    expect(expanded()).toBeTruthy();
    expect(document.activeElement).toBe(expanded());
    await act(async () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape", keyCode: 27 }));
    await settle(2);
    expect(expanded()).toBeNull();
  });

  test("in a thread's panel: it opens there and Citar goes to the thread's composer", async () => {
    const state = seedState();
    const { api } = await withDocument(state, { threadId: "m-1", messageId: "t-9" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    const thread = screen().getByRole("complementary", { name: "Thread" });
    await openDocument(thread);
    expect(expanded(thread)?.closest(".thread-panel__chat")).toBeTruthy();
    expect(document.querySelectorAll(".chat-expanded")).toHaveLength(1);
    await quoteInDocument(10, 17);
    expect(chips(thread)).toEqual(["Citação de Campanha de verão: Pessoas"]);
    expect(chips()).toHaveLength(1);
    await click(within(thread).getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.threadId).toBe("m-1");
  });

  test("on a phone nothing changes: its card opens its page", async () => {
    await onPhone(async () => {
      const state = seedState();
      const { api, file } = await withDocument(state);
      const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(12);
      await click(screen().getByRole("button", { name: "Abrir Campanha de verão" }));
      await settle(8);
      expect(expanded()).toBeNull();
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/drive/${file.id}`);
    });
  });
});

/** A spreadsheet of Ada's on message `messageId` in the engineering channel (in thread `threadId` when given). */
async function withSheet(
  state: ReturnType<typeof seedState>,
  { threadId = null as string | null, messageId = "s-1" } = {},
) {
  const api = createFakeApi(state);
  const live = fakeLiveOf.get(api);
  if (!live) throw new Error("no live fake");
  const file = await live.addFile(ORG_ID, {
    kind: "spreadsheet",
    title: "Orçamento",
    channelId: ENG_ID,
    init: (doc) => {
      const sheet = sheetIds(doc)[0] as string;
      setValues(
        doc,
        { sheet, row: 0, col: 0 },
        [
          ["Mês", "Valor"],
          ["Jan", 100],
          ["Fev", 250],
        ],
        sheetLocale("en-US"),
        SYSTEM,
      );
    },
  });
  state.messages.push({
    id: messageId,
    channelId: ENG_ID,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body: "Montei a planilha",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: file.id, version: 1 }] },
  } as Message);
  return { api, live, file };
}

const cellField = () => document.querySelector<HTMLTextAreaElement>(".chat-expanded .sheet-editor__input");
const sheetEditing = () =>
  document.querySelector(".chat-expanded .sheet-grid__editor")?.getAttribute("data-editing") === "true";
/** Clicks the spreadsheet's card (in `root`) and waits for its grid. */
async function openSheet(root: HTMLElement = document.body) {
  await click(within(root).getByRole("button", { name: "Abrir Orçamento" }));
  await waitFor(() => expect(root.querySelector(".chat-expanded .sheet-grid")).not.toBeNull());
  await settle(2);
}
/** Selects `a1` through the sheet's name box. */
async function goTo(a1: string) {
  const box = document.querySelector<HTMLInputElement>(".chat-expanded .sheet-bar__name") as HTMLInputElement;
  await act(async () => {
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: a1 } });
    fireEvent.keyDown(box, { key: "Enter" });
  });
  await settle(2);
}
async function quoteCells(a1: string) {
  await goTo(a1);
  await click(within(expanded()?.querySelector(".sheet-bar") as HTMLElement).getByRole("button", { name: "Citar" }));
  await settle(3);
}
const SHEET_QUOTE = "> Planilha 1!A1:B3\n> Mês | Valor\n> Jan | 100\n> Fev | 250";

describe("a spreadsheet opened large in its conversation", () => {
  // happy-dom lays nothing out: the grid's scroller gets a size, alone; canvases draw nothing.
  let sizes: (readonly [string, PropertyDescriptor | undefined])[] = [];
  let canvas: HTMLCanvasElement | null = null;
  let getContext: HTMLCanvasElement["getContext"] | null = null;
  beforeAll(() => {
    sizes = ["clientWidth", "clientHeight"].map(
      (k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)] as const,
    );
    canvas = Object.getPrototypeOf(document.createElement("canvas")) as HTMLCanvasElement;
    getContext = canvas.getContext;
    for (const [k, d] of sizes) {
      const size = k === "clientWidth" ? 1000 : 600;
      Object.defineProperty(HTMLElement.prototype, k, {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList?.contains("sheet-grid__scroller") ? size : (d?.get?.call(this) ?? 0);
        },
      });
    }
    canvas.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];
  });
  afterAll(() => {
    for (const [k, d] of sizes) if (d) Object.defineProperty(HTMLElement.prototype, k, d);
    if (canvas && getContext) canvas.getContext = getContext;
  });

  test("its card opens it over the messages, live and editable; Abrir no Drive on top goes to its page", async () => {
    const state = seedState();
    const { api, live, file } = await withSheet(state);
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openSheet();
    const big = expanded() as HTMLElement;
    expect(big.getAttribute("data-kind")).toBe("spreadsheet");
    expect(big.parentElement?.classList.contains("channel__stage")).toBe(true);
    expect((document.querySelector(".channel__messages") as HTMLElement).hasAttribute("inert")).toBe(true);
    // Live: a value typed in a cell lands in the file.
    await goTo("A4");
    await act(async () => {
      cellField()?.focus();
      fireEvent.change(cellField() as HTMLTextAreaElement, { target: { value: "Mar" } });
    });
    await act(async () => fireEvent.keyDown(cellField() as HTMLTextAreaElement, { key: "Enter" }));
    await settle(4);
    await act(() => live.server.settle());
    const served = live.server.file(file.id).doc;
    await waitFor(() => expect(getCell(served, sheetIds(served)[0] as string, 3, 0)?.v).toBe("Mar"));
    await click(
      within(big.querySelector(".chat-expanded__bar") as HTMLElement).getByRole("button", { name: "Abrir no Drive" }),
    );
    await settle(8);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/drive/${file.id}`);
  });

  test("Citar on cells goes to this conversation's composer: the sheet, the range and the values, with the file's link", async () => {
    const state = seedState();
    const { api, file } = await withSheet(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openSheet();
    await quoteCells("A1:B3");
    expect(chips()).toEqual(["Citação de Orçamento: Planilha 1!A1:B3\nMês | Valor\nJan | 100\nFev | 250"]);
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe(
      `${SHEET_QUOTE}\n— Orçamento · ${window.location.origin}/org/${ORG_ID}/drive?artifact=${file.id}`,
    );
    expect(expanded()).toBeTruthy();
  });

  test("Esc while typing in a cell puts the cell back and keeps the sheet; then it leaves the grid; then it closes", async () => {
    const state = seedState();
    const { api } = await withSheet(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openSheet();
    await goTo("A2");
    await act(async () => {
      cellField()?.focus();
      fireEvent.change(cellField() as HTMLTextAreaElement, { target: { value: "Dez" } });
    });
    expect(sheetEditing()).toBe(true);
    await act(async () => fireEvent.keyDown(cellField() as HTMLTextAreaElement, { key: "Escape" }));
    await settle(2);
    expect(sheetEditing()).toBe(false);
    expect(expanded()).toBeTruthy();
    expect(document.querySelector<HTMLTextAreaElement>(".chat-expanded .sheet-bar__input")?.value).toBe("Jan");
    await act(async () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" }));
    await settle(2);
    expect(expanded()).toBeTruthy();
    expect(document.activeElement).toBe(expanded());
    await act(async () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" }));
    await settle(2);
    expect(expanded()).toBeNull();
  });

  test("in a thread's panel: it opens there and Citar goes to the thread's composer", async () => {
    const state = seedState();
    const { api } = await withSheet(state, { threadId: "m-1", messageId: "t-9" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    const thread = screen().getByRole("complementary", { name: "Thread" });
    await openSheet(thread);
    expect(expanded(thread)?.closest(".thread-panel__chat")).toBeTruthy();
    await quoteCells("A1:B3");
    expect(chips(thread)).toHaveLength(1);
    expect(chips()).toHaveLength(1);
    await click(within(thread).getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)).toMatchObject({ threadId: "m-1" });
    expect(posted(state).at(-1)?.body.startsWith(SHEET_QUOTE)).toBe(true);
  });

  test("on a phone nothing changes: its card opens its page", async () => {
    await onPhone(async () => {
      const state = seedState();
      const { api, file } = await withSheet(state);
      const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(12);
      await click(screen().getByRole("button", { name: "Abrir Orçamento" }));
      await settle(8);
      expect(expanded()).toBeNull();
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/drive/${file.id}`);
    });
  });
});

/** A page (HTML) of Ada's on message `messageId` in `channelId` (in thread `threadId` when given). */
async function withPage(
  state: ReturnType<typeof seedState>,
  { channelId = ENG_ID, threadId = null as string | null, messageId = "h-1" } = {},
) {
  const api = createFakeApi(state);
  const page = await state.drive?.create(ORG_ID, {
    title: "Painel de vendas",
    channelId,
    content: { kind: "html", html: "<h1>Vendas</h1><p>Meta de 120 mil no trimestre</p>" },
  });
  if (!page) throw new Error("no page");
  state.messages.push({
    id: messageId,
    channelId,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body: "Montei a página",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: page.id, version: 1 }] },
  } as Message);
  return { api, page };
}

/** The open page's frame, its window stood in for (happy-dom runs no page): what we post to it is kept. */
function pageFrame(root: ParentNode = document) {
  const frame = root.querySelector(".chat-expanded iframe") as HTMLIFrameElement;
  const posted: unknown[] = [];
  const win = { postMessage: (m: unknown) => posted.push(m) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, value: win });
  /** A message from the page (or from `from`, any other window). */
  const says = (data: unknown, from: unknown = win) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: from as MessageEventSource, data }));
    });
  return { frame, posted, says };
}
const PICKED = { left: 10, top: 40, right: 140, bottom: 58 };

describe("an agent's page opened large in its conversation", () => {
  test("its card opens it over the messages, isolated as everywhere; its … still opens the window", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const list = document.querySelector(".channel__messages") as HTMLElement;
    await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    const big = expanded() as HTMLElement;
    expect(big.parentElement?.classList.contains("channel__stage")).toBe(true);
    expect(list.hasAttribute("inert")).toBe(true);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(within(big).getByText("Painel de vendas", { selector: ".chat-expanded__title" })).toBeTruthy();
    const frame = big.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("title")).toBe("Página: Painel de vendas");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.getAttribute("src")).toMatch(/^(blob:|data:text\/html)/);
    // Never inlined into our DOM.
    expect(document.body.innerHTML).not.toContain("Meta de 120 mil");

    // Its "…" on the bar: Abrir em janela closes it and opens the window.
    await openMenu(within(big).getByRole("button", { name: "Mais" }));
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Abrir em janela" }));
    await settle(6);
    expect(expanded()).toBeNull();
    expect(screen().getByRole("dialog", { name: "Painel de vendas" })).toBeTruthy();
  });

  test("its card's … opens the window too", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openMenu(screen().getByRole("button", { name: "Mais ações: Painel de vendas" }));
    expect(within(screen().getByRole("menu")).queryByRole("menuitem", { name: "Abrir no Drive" })).toBeNull();
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Abrir em janela" }));
    await settle(6);
    expect(expanded()).toBeNull();
    expect(screen().getByRole("dialog", { name: "Painel de vendas" })).toBeTruthy();
  });

  test("Citar on words selected in it goes to this conversation's composer, named for the page with its link", async () => {
    const state = seedState();
    const { api, page } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    const { posted, says } = pageFrame();
    // Only the page's own frame is heard: another window saying the same is not.
    await says({ agentesHtml: "selection", text: "Meta de 120 mil", rect: PICKED }, window);
    expect(bar()).toBeNull();
    await says({ agentesHtml: "selection", text: "Meta de 120 mil", rect: PICKED });
    expect(bar()).toBeTruthy();
    // The selection gone in the page: so is the bar.
    await says({ agentesHtml: "selection", text: "", rect: null });
    expect(bar()).toBeNull();

    await says({ agentesHtml: "selection", text: "Meta de 120 mil", rect: PICKED });
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(bar()).toBeNull();
    // The page drops its selection once quoted.
    expect(posted).toContainEqual({ agentesHtml: "clear" });
    expect(chips()).toEqual(["Citação de Painel de vendas: Meta de 120 mil"]);
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(state.calls.filter((c) => c.method === "chat.post").at(-1)?.args[2]).toMatchObject({
      body: `> Meta de 120 mil\n— Painel de vendas · ${window.location.origin}/org/${ORG_ID}/drive?artifact=${page.id}`,
    });
    // It stays open after sending, until closed.
    expect(expanded()).toBeTruthy();
  });

  test("Esc pressed in the page: the Citar bar first, then the page closes; the conversation stays", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    const { says } = pageFrame();
    await says({ agentesHtml: "selection", text: "Vendas", rect: PICKED });
    expect(bar()).toBeTruthy();
    await says({ agentesHtml: "escape" });
    await settle(2);
    expect(bar()).toBeNull();
    expect(expanded()).toBeTruthy();
    await says({ agentesHtml: "escape" });
    await settle(2);
    expect(expanded()).toBeNull();
    expect(document.querySelector(".channel__composer")).toBeTruthy();
  });

  test("Selecionar bloco: on and off from its button, the page told; each block clicked in it is a chip with the page's name", async () => {
    const state = seedState();
    const { api, page } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    const big = expanded() as HTMLElement;
    const { posted: told, says } = pageFrame();
    await says({ agentesHtml: "ready" });
    const pick = within(big).getByRole("button", { name: "Selecionar bloco" });
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(pick.getAttribute("title")).toBe("Clique num bloco da página para citar. Esc sai.");
    // Off, a block the page says was picked is nothing.
    await says({ agentesHtml: "block", text: "Vendas", rect: PICKED });
    expect(chips()).toEqual([]);

    // Turning it on drops a Citar bar open over the page's words, and tells the page.
    await says({ agentesHtml: "selection", text: "Meta de 120 mil", rect: PICKED });
    expect(bar()).toBeTruthy();
    await click(pick);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    expect(bar()).toBeNull();
    expect(told).toContainEqual({ agentesHtml: "clear" });
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: true });
    // Picking, the page's words get no bar.
    await says({ agentesHtml: "selection", text: "Meta de 120 mil", rect: PICKED });
    expect(bar()).toBeNull();

    // Only the page's own frame is heard; a blank block is nothing.
    await says({ agentesHtml: "block", text: "Vendas", rect: PICKED }, window);
    await says({ agentesHtml: "block", text: "   ", rect: PICKED });
    await says({ agentesHtml: "block", text: 42, rect: PICKED });
    expect(chips()).toEqual([]);
    // Three blocks in a row: three chips, still picking.
    await says({ agentesHtml: "block", text: "Vendas", rect: PICKED });
    await says({ agentesHtml: "block", text: "Meta de 120 mil no trimestre", rect: PICKED });
    await says({ agentesHtml: "block", text: `Região Sul\n${"x".repeat(5000)}`, rect: PICKED });
    await settle(2);
    expect(chips()).toHaveLength(3);
    expect(chips().slice(0, 2)).toEqual([
      "Citação de Painel de vendas: Vendas",
      "Citação de Painel de vendas: Meta de 120 mil no trimestre",
    ]);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    expect(expanded()).toBeTruthy();

    await click(pick);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: false });

    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    const body = String(posted(state).at(-1)?.body);
    const link = `— Painel de vendas · ${window.location.origin}/org/${ORG_ID}/drive?artifact=${page.id}`;
    expect(body).toContain(`> Vendas\n${link}`);
    expect(body).toContain(`> Meta de 120 mil no trimestre\n${link}`);
    // A long block is cut to a quote's size, with "…".
    expect(body).toContain("> Região Sul\n> xxx");
    expect(body.length).toBeLessThan(MAX_QUOTE_CHARS * 3);
    expect(body).toContain("…");
  });

  test("Selecionar bloco and Esc: the Citar bar first, then the mode, then the page; the page's own Esc turns it off too", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    const big = expanded() as HTMLElement;
    const { posted: told, says } = pageFrame();
    // Asked before the page started: told once it has.
    const pick = within(big).getByRole("button", { name: "Selecionar bloco" });
    await click(pick);
    expect(told).not.toContainEqual({ agentesHtml: "pick", on: true });
    await says({ agentesHtml: "ready" });
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: true });

    // Esc in the conversation: the mode goes, the page stays; the next Esc closes the page.
    await esc();
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: false });
    expect(expanded()).toBeTruthy();

    // Esc pressed in the page while picking: the page turns it off there and says so, never as the page's Esc.
    await click(pick);
    await says({ agentesHtml: "pickoff" }, window);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    await says({ agentesHtml: "pickoff" });
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(expanded()).toBeTruthy();

    // A block just picked put its chip in the composer, which has the focus: Esc there still turns the mode off.
    await click(pick);
    await says({ agentesHtml: "block", text: "Vendas", rect: PICKED });
    await settle(2);
    const composer = document.querySelector('.channel__composer [id^="composer-"]') as HTMLElement;
    expect(chips()).toHaveLength(1);
    await act(async () => fireEvent.keyDown(composer, { key: "Escape" }));
    await settle(2);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(expanded()).toBeTruthy();
    expect(chips()).toHaveLength(1);

    // Off, the Citar bar on the page's words is as before: Esc drops it, then closes the page.
    await says({ agentesHtml: "selection", text: "Vendas", rect: PICKED });
    expect(bar()).toBeTruthy();
    await esc();
    expect(bar()).toBeNull();
    expect(expanded()).toBeTruthy();
    await esc();
    expect(expanded()).toBeNull();
  });

  test("in a thread's panel: it opens there and Citar goes to the thread's composer", async () => {
    const state = seedState();
    const { api } = await withPage(state, { threadId: "m-1", messageId: "t-7" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    const thread = screen().getByRole("complementary", { name: "Thread" });
    await click(within(thread).getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    expect(expanded(thread)?.closest(".thread-panel__chat")).toBeTruthy();
    expect(document.querySelectorAll(".chat-expanded")).toHaveLength(1);
    const { says } = pageFrame(thread);
    await says({ agentesHtml: "selection", text: "Meta de 120 mil", rect: PICKED });
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips(thread)).toEqual(["Citação de Painel de vendas: Meta de 120 mil"]);
    expect(chips()).toHaveLength(1);
    await click(within(thread).getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.threadId).toBe("m-1");
  });

  test("in a DM: it opens over the DM's messages and closes", async () => {
    const state = seedState();
    state.dms.push({ channelId: DM_ID, with: { type: "agent", id: ADA_ID, name: "Ada", handle: "ada" } });
    const { api } = await withPage(state, { channelId: DM_ID });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(12);
    await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
    await settle(6);
    const big = expanded() as HTMLElement;
    expect(big?.parentElement?.classList.contains("channel__stage")).toBe(true);
    await click(within(big).getByRole("button", { name: "Fechar" }));
    await settle(2);
    expect(expanded()).toBeNull();
  });

  test("on a phone nothing changes: its card opens the window", async () => {
    await onPhone(async () => {
      const state = seedState();
      const { api } = await withPage(state);
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(12);
      await click(screen().getByRole("button", { name: "Abrir Painel de vendas" }));
      await settle(6);
      expect(expanded()).toBeNull();
      expect(screen().getByRole("dialog", { name: "Painel de vendas" })).toBeTruthy();
    });
  });
});
