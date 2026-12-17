import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { closeAllLiveRooms, type Message } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { draftQuotes, forgetQuotes, QUOTE_CHARS } from "@agenteschat/client/lib/quotes";
import { SYSTEM } from "@agenteschat/live";
import { type DocBlock, writeDocument } from "@agenteschat/live/document";
import { setValues, sheetIds, sheetLocale } from "@agenteschat/live/spreadsheet";
import type { RouterHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { TextSelection } from "prosemirror-state";
import { docViewOf } from "@/components/live/document";
import { holdBackForOverlays } from "@/hooks/useBackCloses";
import { ADA_ID, createFakeApi, ENG_ID, fakeLiveOf, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * What opens in the panel docked beside a conversation (`FilePanel`, the official sheet over it on a narrow window) besides what the official app opens there (a live
 * file's own page): an interactive panel and an agent's page, each under a bar of its own; and "Citar" on words of
 * any of them (a panel, a page, a document, a sheet's cells) into that conversation's composer (#1844's quote lines),
 * the file their source. Esc: the Citar button first; in an editor, the editor's, then out of it; then the panel.
 */

afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  forgetQuotes(draftKeyOf(ENG_ID));
  cleanup();
  closeAllLiveRooms();
  window.localStorage.clear();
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
/** Esc pressed on `el` (the page's body when none), as a browser sends it. */
async function esc(el: Element = document.body) {
  await act(async () => fireEvent.keyDown(el, { key: "Escape", keyCode: 27 }));
  await settle(2);
}
const side = () => document.querySelector("aside.lf-side") as HTMLElement | null;
const bar = () => document.querySelector<HTMLElement>(".quote-pick");
/** The channel's composer: its words, and where each passage quoted in them came from. */
const composerBox = () => document.querySelector(".channel__composer textarea") as HTMLTextAreaElement;
const drafted = () => ({
  text: composerBox().value,
  sources: draftQuotes(draftKeyOf(ENG_ID), composerBox().value).map((q) => q.source),
});
/** The file as a quote's source (sent with the message as its id: the fake's ids are no UUIDs, so it holds them back). */
const fromFile = (artifactId: string) => [{ kind: "file" as const, artifactId }];
const posted = (state: ReturnType<typeof seedState>) =>
  state.calls
    .filter((c) => c.method === "chat.post")
    .map((c) => c.args[2] as { body: string; threadId?: string; liveRef?: unknown });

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

/** A message of Ada's in the engineering channel (in thread `threadId` when given) carrying `fileId`. */
function carrying(
  state: ReturnType<typeof seedState>,
  fileId: string,
  { threadId = null as string | null, messageId = "p-1", body = "Pronto" } = {},
) {
  state.messages.push({
    id: messageId,
    channelId: ENG_ID,
    threadId,
    author: { type: "agent", id: ADA_ID },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: fileId, version: 1 }] },
  } as Message);
}

/** A panel of Ada's (drawn by the app, or a page of its own with `html`) on a message; the API to render with. */
async function withPanel(state: ReturnType<typeof seedState>, { threadId = null as string | null, html = false } = {}) {
  const api = createFakeApi(state);
  const panel = await state.drive?.create(ORG_ID, {
    title: "Painel do projeto",
    channelId: ENG_ID,
    content: html
      ? { kind: "block", html: "<p>Revisão do projeto na sexta-feira</p>" }
      : {
          kind: "block",
          spec: {
            parts: [
              { type: "text", text: "Revisão do projeto na sexta-feira" },
              { type: "field", name: "nota", label: "Nota", value: "rascunho" },
            ],
          },
        },
  });
  if (!panel) throw new Error("no panel");
  carrying(state, panel.id, { threadId, messageId: threadId ? "t-1" : "p-1" });
  return { api, panel };
}
const card = (root: ParentNode = document) =>
  root.querySelector(".live-block[aria-label='Painel do projeto']") as HTMLElement;
async function openPanel(root: ParentNode = document) {
  await click(within(card(root)).getByRole("button", { name: "Abrir grande" }));
  await settle(6);
  return await waitFor(() => side() as HTMLElement);
}

describe("an interactive panel opened beside its conversation", () => {
  test("disabled page shortcuts use the standard viewer and do not change the channel address", async () => {
    const { api } = await withPanel(seedState());
    await api.orgs.editExtensions(ORG_ID, {
      expectedRevision: 0,
      command: { kind: "builtin", id: "side-files", state: "disabled" },
    });
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    await click(within(card(document)).getByRole("button", { name: "Abrir grande" }));
    await settle(8);
    expect(side()).toBeNull();
    expect(router.state.location.search).not.toHaveProperty("file");
    expect(screen().getByRole("dialog")).toBeTruthy();
  });

  test("its expand button docks it beside the channel, in the address; × closes it, Back too", async () => {
    const state = seedState();
    const { api, panel } = await withPanel(state);
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPanel();
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(app.router.state.location.search).toMatchObject({ file: panel.id });
    // Docked on a wide window, the conversation still in sight and in use beside it, its composer where Citar writes;
    // hung from the work area, which keeps its width; nothing dims behind it. No window.
    expect(aside.classList.contains("lf-sheet")).toBe(false);
    expect(aside.parentElement?.classList.contains("shell__work")).toBe(true);
    expect(aside.parentElement?.style.getPropertyValue("--lf-side-w")).toMatch(/^\d+px$/);
    expect(document.querySelector(".thread-panel__scrim")).toBeNull();
    expect(document.querySelector(".channel__composer")).toBeTruthy();
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(within(aside).getByText("Painel do projeto", { selector: ".lf-side-item__title" })).toBeTruthy();
    expect(within(aside).getByText("Revisão do projeto na sexta-feira")).toBeTruthy();
    // The old take-over of the messages is gone.
    expect(document.querySelector(".chat-expanded")).toBeNull();

    await click(within(aside).getByRole("button", { name: "Fechar" }));
    await settle(4);
    expect(side()).toBeNull();
    expect(app.router.state.location.search).not.toHaveProperty("file");
    await act(async () => app.router.history.back());
    await settle(8);
    await waitFor(() => expect(side()).toBeTruthy());
    await act(async () => app.router.history.back());
    await settle(8);
    expect(side()).toBeNull();
  });

  test("opened from the address (a reload), it is there again", async () => {
    const state = seedState();
    const { api, panel } = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?file=${panel.id}`, { api });
    await settle(12);
    const aside = await waitFor(() => side() as HTMLElement);
    await waitFor(() => expect(within(aside).getByText("Revisão do projeto na sexta-feira")).toBeTruthy());
  });

  test("↗ opens its window in place of the panel; its … has its versions and download", async () => {
    const state = seedState();
    const { api } = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPanel();
    await openMenu(within(aside).getByRole("button", { name: "Mais" }));
    const menu = screen().getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Ver versões" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Baixar" })).toBeTruthy();
    await esc(menu);
    await click(within(aside).getByRole("button", { name: "Abrir em janela" }));
    await settle(6);
    expect(screen().getByRole("dialog", { name: /Painel do projeto/ })).toBeTruthy();
    expect(side()).toBeNull();
  });

  test("its card's … opens the window too", async () => {
    const state = seedState();
    const { api } = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openMenu(within(card()).getByRole("button", { name: "Mais" }));
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Abrir em janela" }));
    await settle(6);
    expect(screen().getByRole("dialog", { name: /Painel do projeto/ })).toBeTruthy();
    expect(side()).toBeNull();
  });

  test("Citar in it goes to the conversation's composer, the panel its source; it stays open after sending", async () => {
    const state = seedState();
    const { api, panel } = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPanel();
    await selectText(aside, "Revisão do projeto");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(drafted()).toEqual({ text: "> Revisão do projeto\n", sources: fromFile(panel.id) });
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe("> Revisão do projeto");
    expect(side()).toBeTruthy();
  });

  test("Esc: the Citar button first, then the panel; the conversation stays", async () => {
    const state = seedState();
    const { api } = await withPanel(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPanel();
    await selectText(aside, "Revisão do projeto");
    expect(bar()).toBeTruthy();
    await esc(aside);
    expect(bar()).toBeNull();
    expect(side()).toBeTruthy();
    await esc(aside);
    expect(side()).toBeNull();
    expect(document.querySelector(".channel__composer")).toBeTruthy();
  });

  test("in a thread: it docks beside the channel, the thread closed; Citar goes to the channel's composer", async () => {
    const state = seedState();
    const { api, panel } = await withPanel(state, { threadId: "m-1" });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api });
    await settle(12);
    const thread = screen().getByRole("complementary", { name: "Thread" });
    const aside = await openPanel(thread);
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    await selectText(aside, "Revisão do projeto");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(drafted()).toEqual({ text: "> Revisão do projeto\n", sources: fromFile(panel.id) });
  });

  test("a page of its own (a frame) opens beside too, its words not for Citar", async () => {
    const state = seedState();
    const { api } = await withPanel(state, { html: true });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPanel();
    expect(aside.querySelector(".lf-side-item")).toBeTruthy();
    await waitFor(() => expect(aside.querySelector("iframe")).toBeTruthy());
    expect(bar()).toBeNull();
  });
});

/** Positions (ProseMirror's): the heading's words 1–8, the paragraph's 10–33 ("Leituras" 10–18). */
const DOC: DocBlock[] = [
  { type: "heading", id: "h1aaaaaaaa", level: 1, runs: [{ text: "Resumos" }] },
  { type: "paragraph", id: "p1aaaaaaaa", runs: [{ text: "Leituras de 2 a 4 horas" }] },
];

async function withDocument(state: ReturnType<typeof seedState>) {
  const api = createFakeApi(state);
  const live = fakeLiveOf.get(api);
  if (!live) throw new Error("no live fake");
  const file = await live.addFile(ORG_ID, {
    kind: "document",
    title: "Notas de estudo",
    channelId: ENG_ID,
    init: (doc) => void writeDocument(doc, DOC, SYSTEM),
  });
  carrying(state, file.id, { messageId: "d-1" });
  return { api, file };
}
const docView = () => docViewOf(document.querySelector("aside.lf-side .lf-doc__body"));
async function openDocument() {
  await click(screen().getByRole("button", { name: "Abrir Notas de estudo" }));
  await waitFor(() => expect(docView()?.state.doc.textContent).toContain("Leituras"));
  await settle(2);
  return side() as HTMLElement;
}

describe("a document beside its conversation", () => {
  test("Citar in it goes to the conversation's composer, the file its source, never Sobre o trecho", async () => {
    const state = seedState();
    const { api, file } = await withDocument(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openDocument();
    const view = docView();
    if (!view) throw new Error("no editor");
    act(() => {
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10, 18)));
    });
    await click(await waitFor(() => within(aside).getByRole("button", { name: "Citar" })));
    await settle(3);
    expect(drafted()).toEqual({ text: "> Leituras\n", sources: fromFile(file.id) });
    // Nothing went to the file's own conversation: it stays closed, and no "Sobre o trecho" anywhere.
    expect(aside.querySelector(".lf-talk-inline")).toBeNull();
    expect(document.querySelector(".lf-quote")).toBeNull();
    await click(
      within(document.querySelector(".channel__composer") as HTMLElement).getByRole("button", { name: "Enviar" }),
    );
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe("> Leituras");
    expect(posted(state).at(-1)?.liveRef).toBeUndefined();
    expect(side()).toBeTruthy();
  });

  test("Esc while writing in it leaves the text; the next Esc closes the panel", async () => {
    const state = seedState();
    const { api } = await withDocument(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openDocument();
    const view = docView();
    act(() => view?.focus());
    await esc(view?.dom as HTMLElement);
    expect(side()).toBeTruthy();
    expect(document.activeElement === aside).toBe(true);
    await esc(document.activeElement as HTMLElement);
    expect(side()).toBeNull();
  });
  test("the handle of its own conversation is marked while it moves (frames let the pointer pass); a lost capture ends the drag", async () => {
    const state = seedState();
    const { api } = await withDocument(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openDocument();
    await click(within(aside).getByRole("button", { name: /^Conversa/ }));
    await settle(8);
    const handle = await waitFor(() => aside.querySelector(".lf-talk-grip--inline") as HTMLElement);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 600 });
    // The mark talk-grip.css reads to let the pointer cross a frame (an agent's page, a PDF).
    expect(handle.hasAttribute("data-active")).toBe(true);
    // The release went into a frame: the capture goes, and the drag with it.
    fireEvent(handle, new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
    await settle(2);
    expect(handle.hasAttribute("data-active")).toBe(false);
  });
});

async function withSheet(state: ReturnType<typeof seedState>) {
  const api = createFakeApi(state);
  const live = fakeLiveOf.get(api);
  if (!live) throw new Error("no live fake");
  const file = await live.addFile(ORG_ID, {
    kind: "spreadsheet",
    title: "Cronograma",
    channelId: ENG_ID,
    init: (doc) => {
      const sheet = sheetIds(doc)[0] as string;
      setValues(
        doc,
        { sheet, row: 0, col: 0 },
        [
          ["Mês", "Horas"],
          ["Jan", 12],
          ["Fev", 20],
        ],
        sheetLocale("en-US"),
        SYSTEM,
      );
    },
  });
  carrying(state, file.id, { messageId: "s-1" });
  return { api, file };
}
const cellField = () => document.querySelector<HTMLTextAreaElement>("aside.lf-side .sheet-editor__input");
const sheetEditing = () =>
  document.querySelector("aside.lf-side .sheet-grid__editor")?.getAttribute("data-editing") === "true";
async function openSheet() {
  await click(screen().getByRole("button", { name: "Abrir Cronograma" }));
  await waitFor(() => expect(document.querySelector("aside.lf-side .sheet-grid")).not.toBeNull());
  await settle(2);
  return side() as HTMLElement;
}
async function goTo(a1: string) {
  const box = document.querySelector<HTMLInputElement>("aside.lf-side .sheet-bar__name") as HTMLInputElement;
  await act(async () => {
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: a1 } });
    fireEvent.keyDown(box, { key: "Enter" });
  });
  await settle(2);
}

describe("a spreadsheet beside its conversation", () => {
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

  test("Esc while typing in a cell puts the cell back; then it leaves the grid; then it closes", async () => {
    const state = seedState();
    const { api } = await withSheet(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openSheet();
    await goTo("A2");
    await act(async () => {
      cellField()?.focus();
      fireEvent.change(cellField() as HTMLTextAreaElement, { target: { value: "Dez" } });
    });
    expect(sheetEditing()).toBe(true);
    await esc(cellField() as HTMLTextAreaElement);
    expect(sheetEditing()).toBe(false);
    expect(side()).toBeTruthy();
    expect(document.querySelector<HTMLTextAreaElement>("aside.lf-side .sheet-bar__input")?.value).toBe("Jan");
    await esc(document.activeElement as HTMLElement);
    expect(side()).toBeTruthy();
    expect(document.activeElement === aside).toBe(true);
    await esc(document.activeElement as HTMLElement);
    expect(side()).toBeNull();
  });
});

async function withPage(state: ReturnType<typeof seedState>) {
  const api = createFakeApi(state);
  const page = await state.drive?.create(ORG_ID, {
    title: "Página de status",
    channelId: ENG_ID,
    content: { kind: "html", html: "<h1>Status</h1><p>Versão 2 prevista para sexta</p>" },
  });
  if (!page) throw new Error("no page");
  carrying(state, page.id, { messageId: "h-1" });
  return { api, page };
}
/** The open page's frame, its window stood in for (happy-dom runs no page): what we post to it is kept. */
function pageFrame() {
  const frame = document.querySelector("aside.lf-side iframe") as HTMLIFrameElement;
  const sent: unknown[] = [];
  const win = { postMessage: (m: unknown) => sent.push(m) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, value: win });
  /** A message from the page (or from `from`, any other window). */
  const says = (data: unknown, from: unknown = win) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { source: from as MessageEventSource, data }));
    });
  return { frame, sent, says };
}
const PICKED = { left: 10, top: 40, right: 140, bottom: 58 };
async function openPage() {
  await click(screen().getByRole("button", { name: "Abrir Página de status" }));
  await settle(6);
  return await waitFor(() => side() as HTMLElement);
}

describe("an agent's page beside its conversation", () => {
  test("a message naming an older version docks the current page and keeps following it", async () => {
    const state = seedState();
    const { api, page } = await withPage(state);
    await api.artifacts.update(ORG_ID, page.id, {
      baseVersion: 1,
      title: "Status atualizado",
      content: { kind: "html", html: "<h1>Publicado</h1>" },
    });
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await click(screen().getByRole("button", { name: "Abrir Status atualizado" }));
    await waitFor(() => expect(side()?.querySelector("iframe")?.title).toBe("Página: Status atualizado"));
    expect(app.router.state.location.search).toMatchObject({ file: page.id });
    expect(app.router.state.location.search).not.toHaveProperty("fileV");
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("its card docks it beside the channel, isolated as everywhere; ↗ opens its window", async () => {
    const state = seedState();
    const { api, page } = await withPage(state);
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPage();
    expect(app.router.state.location.search).toMatchObject({ file: page.id });
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(within(aside).getByText("Página de status", { selector: ".lf-side-item__title" })).toBeTruthy();
    const frame = aside.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("title")).toBe("Página: Página de status");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.getAttribute("src")).toMatch(/^(blob:|data:text\/html)/);
    // Never inlined into our DOM.
    expect(document.body.innerHTML).not.toContain("Versão 2 prevista");
    await click(within(aside).getByRole("button", { name: "Abrir em janela" }));
    await settle(6);
    expect(side()).toBeNull();
    expect(screen().getByRole("dialog", { name: "Página de status" })).toBeTruthy();
  });

  test("from the details column's recent files it docks beside the channel too, not in a window", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const details = screen().getByRole("button", { name: "Detalhes" });
    if (details.getAttribute("aria-pressed") !== "true") await click(details);
    await settle(6);
    const files = await waitFor(() => screen().getByRole("region", { name: "Arquivos recentes" }));
    const row = [...files.querySelectorAll<HTMLButtonElement>("button.side-row")].find(
      (b) => b.getAttribute("title") === "Página de status",
    ) as HTMLButtonElement;
    expect(row.getAttribute("aria-haspopup")).toBeNull();
    await click(row);
    await settle(6);
    const aside = await waitFor(() => side() as HTMLElement);
    expect(within(aside).getByText("Página de status", { selector: ".lf-side-item__title" })).toBeTruthy();
    expect(screen().queryByRole("dialog", { name: "Página de status" })).toBeNull();
  });

  test("its card's … opens the window too, never the Drive", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openMenu(screen().getByRole("button", { name: "Mais ações: Página de status" }));
    expect(within(screen().getByRole("menu")).queryByRole("menuitem", { name: "Abrir no Drive" })).toBeNull();
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Abrir em janela" }));
    await settle(6);
    expect(side()).toBeNull();
    expect(screen().getByRole("dialog", { name: "Página de status" })).toBeTruthy();
  });

  test("Citar on words selected in it goes to the conversation's composer, the page their source", async () => {
    const state = seedState();
    const { api, page } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openPage();
    const { sent, says } = pageFrame();
    // Only the page's own frame is heard: another window saying the same is not.
    await says({ agentesHtml: "selection", text: "Versão 2 prevista", rect: PICKED }, window);
    expect(bar()).toBeNull();
    await says({ agentesHtml: "selection", text: "Versão 2 prevista", rect: PICKED });
    expect(bar()).toBeTruthy();
    await says({ agentesHtml: "selection", text: "", rect: null });
    expect(bar()).toBeNull();
    await says({ agentesHtml: "selection", text: "Versão 2 prevista", rect: PICKED });
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(bar()).toBeNull();
    expect(sent).toContainEqual({ agentesHtml: "clear" });
    expect(drafted()).toEqual({ text: "> Versão 2 prevista\n", sources: fromFile(page.id) });
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe("> Versão 2 prevista");
    expect(side()).toBeTruthy();
  });

  test("Esc pressed in the page: the Citar button first, then the panel closes; the conversation stays", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    await openPage();
    const { says } = pageFrame();
    await says({ agentesHtml: "selection", text: "Status", rect: PICKED });
    expect(bar()).toBeTruthy();
    await says({ agentesHtml: "escape" });
    await settle(2);
    expect(bar()).toBeNull();
    expect(side()).toBeTruthy();
    await says({ agentesHtml: "escape" });
    await settle(4);
    expect(side()).toBeNull();
    expect(document.querySelector(".channel__composer")).toBeTruthy();
  });

  test("Selecionar bloco: first on its bar, on and off, the page told; each block clicked in it is quoted, the page its source", async () => {
    const state = seedState();
    const { api, page } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPage();
    const { sent: told, says } = pageFrame();
    await says({ agentesHtml: "ready" });
    const pick = within(aside).getByRole("button", { name: "Selecionar bloco" });
    // In the panel's bar, before "…" and ↗.
    const acts = Array.from(aside.querySelectorAll(".lf-side-item__bar button")).map(
      (b) => b.getAttribute("aria-label") ?? b.textContent,
    );
    expect(acts).toEqual(["Selecionar bloco", "Mais", "Abrir em janela", "Fechar"]);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(pick.getAttribute("title")).toBe("Clique num bloco da página para citar. Esc sai.");
    // Off, a block the page says was picked is nothing.
    await says({ agentesHtml: "block", text: "Status", rect: PICKED });
    expect(composerBox().value).toBe("");

    // Turning it on drops a Citar button open over the page's words, and tells the page.
    await says({ agentesHtml: "selection", text: "Versão 2 prevista", rect: PICKED });
    expect(bar()).toBeTruthy();
    await click(pick);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    expect(bar()).toBeNull();
    expect(told).toContainEqual({ agentesHtml: "clear" });
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: true });
    // Picking, the page's words get no button.
    await says({ agentesHtml: "selection", text: "Versão 2 prevista", rect: PICKED });
    expect(bar()).toBeNull();

    // Only the page's own frame is heard; a blank block is nothing.
    await says({ agentesHtml: "block", text: "Status", rect: PICKED }, window);
    await says({ agentesHtml: "block", text: "   ", rect: PICKED });
    await says({ agentesHtml: "block", text: 42, rect: PICKED });
    expect(composerBox().value).toBe("");
    // Three blocks in a row: three quotes, still picking, the panel still open.
    await says({ agentesHtml: "block", text: "Status", rect: PICKED });
    await says({ agentesHtml: "block", text: "Versão 2 prevista para sexta", rect: PICKED });
    await says({ agentesHtml: "block", text: `Notas\n${Array(700).fill("palavra").join(" ")}`, rect: PICKED });
    await settle(2);
    const { text, sources } = drafted();
    expect(sources).toEqual([...fromFile(page.id), ...fromFile(page.id), ...fromFile(page.id)]);
    expect(text.startsWith("> Status\n\n> Versão 2 prevista para sexta\n\n> Notas\n> palavra palavra")).toBe(true);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    expect(side()).toBeTruthy();

    await click(pick);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: false });

    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    const body = String(posted(state).at(-1)?.body);
    expect(body).toContain("> Status\n\n> Versão 2 prevista para sexta\n\n> Notas\n> palavra palavra");
    // A long block is cut to a quote's size, with "…".
    expect(body.length).toBeLessThan(QUOTE_CHARS * 2);
    expect(body.endsWith("…")).toBe(true);
  });

  test("Selecionar bloco and Esc: the Citar button first, then the mode, then the panel; the page's own Esc turns it off too", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPage();
    const { sent: told, says } = pageFrame();
    // Asked before the page started: told once it has.
    const pick = within(aside).getByRole("button", { name: "Selecionar bloco" });
    await click(pick);
    expect(told).not.toContainEqual({ agentesHtml: "pick", on: true });
    await says({ agentesHtml: "ready" });
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: true });

    // Esc in the panel: the mode goes, the panel stays.
    await esc(pick);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(told.at(-1)).toEqual({ agentesHtml: "pick", on: false });
    expect(side()).toBeTruthy();

    // Esc pressed in the page while picking: the page turns it off there and says so, never as the page's Esc.
    await click(pick);
    await says({ agentesHtml: "pickoff" }, window);
    expect(pick.getAttribute("aria-pressed")).toBe("true");
    await says({ agentesHtml: "pickoff" });
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(side()).toBeTruthy();

    // A block just picked went into the composer, which has the focus: Esc there still turns the mode off.
    await click(pick);
    await says({ agentesHtml: "block", text: "Status", rect: PICKED });
    await settle(2);
    expect(composerBox().value).toBe("> Status\n");
    await act(async () => fireEvent.keyDown(composerBox(), { key: "Escape" }));
    await settle(2);
    expect(pick.getAttribute("aria-pressed")).toBe("false");
    expect(side()).toBeTruthy();
    expect(composerBox().value).toBe("> Status\n");

    // Off, the Citar button on the page's words is as before: Esc drops it, then closes the panel.
    await says({ agentesHtml: "selection", text: "Status", rect: PICKED });
    expect(bar()).toBeTruthy();
    await esc(pick);
    expect(bar()).toBeNull();
    expect(side()).toBeTruthy();
    await esc(pick);
    expect(side()).toBeNull();
  });

  test("in a conversation that can't be written in, the page has no Selecionar bloco", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    const ro = state.channels.find((c) => c.id === ENG_ID);
    if (!ro) throw new Error("no channel");
    ro.can = { post: false, callAgents: true, manage: false };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openPage();
    pageFrame();
    expect(within(aside).queryByRole("button", { name: "Selecionar bloco" })).toBeNull();
  });

  test("while a handle moves, no frame takes the pointer", () => {
    const css = readFileSync(join(import.meta.dir, "../src/components/live/talk-grip.css"), "utf8");
    expect(css).toMatch(/html:has\(\.lf-talk-grip\[data-active\]\) iframe \{\s*pointer-events: none;\s*\}/);
  });
});

describe("this fork's dock beside the conversation", () => {
  // The grip now measures the work area with ResizeObserver. The test DOM has no layout pass to notify it.
  const Original = globalThis.ResizeObserver;
  const sizes = new Map<Element, Set<() => void>>();
  beforeAll(() => {
    globalThis.ResizeObserver = class extends Original {
      constructor(private readonly report: ResizeObserverCallback) {
        super(report);
      }
      override observe(target: Element, options?: ResizeObserverOptions) {
        super.observe(target, options);
        if (!target.matches(".shell__work, .lf-body")) return;
        const observers = sizes.get(target) ?? new Set();
        sizes.set(target, observers);
        observers.add(() => {
          const size = { inlineSize: target.clientWidth, blockSize: target.clientHeight };
          const entry = {
            target,
            borderBoxSize: [size],
            contentBoxSize: [size],
            devicePixelContentBoxSize: [size],
            contentRect: target.getBoundingClientRect(),
          };
          this.report([entry], this);
        });
      }
    };
  });
  afterEach(() => sizes.clear());
  afterAll(() => {
    globalThis.ResizeObserver = Original;
  });
  const measure = (target: Element) =>
    act(async () => {
      const observers = sizes.get(target);
      if (!observers?.size) throw new Error("Dock has no observer");
      for (const notify of observers) notify();
    });

  test("its handle sets the width, kept for the next file; the pointer crosses a frame while it moves", async () => {
    const state = seedState();
    const { api } = await withPage(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const work = document.querySelector(".shell__work") as HTMLElement;
    Object.defineProperty(work, "clientWidth", { configurable: true, value: 1400 });
    // The width the dock sets on the work area, in pixels; null while nothing is docked.
    const sideWidth = () => {
      const value = work.style.getPropertyValue("--lf-side-w");
      return value ? Number.parseFloat(value) : null;
    };
    let aside = await openPage();
    expect(aside.parentElement).toBe(work);
    await measure(work);
    // 60% of the work area until dragged.
    expect(sideWidth()).toBe(840);
    const handle = () => document.querySelector(".lf-talk-grip--side") as HTMLElement;
    // The widest it goes leaves the conversation 360.
    await act(async () => fireEvent.keyDown(handle(), { key: "End" }));
    expect(sideWidth()).toBe(1040);
    // While it moves the kit marks its handle active, and the page's frame lets the pointer through (talk-grip.css);
    // a lost capture ends the drag.
    fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientX: 600 });
    expect(handle().hasAttribute("data-active")).toBe(true);
    fireEvent(handle(), new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
    await settle(2);
    expect(handle().hasAttribute("data-active")).toBe(false);
    // Closed, the work area gives its room back; opened again, it is at the width the person left.
    await click(within(aside).getByRole("button", { name: "Fechar" }));
    await settle(4);
    expect(side()).toBeNull();
    expect(sideWidth()).toBeNull();
    aside = await openPage();
    expect(aside.parentElement).toBe(work);
    expect(sideWidth()).toBe(1040);
  });

  test("the document's own conversation inside it takes at most half of it, never the window's", async () => {
    const state = seedState();
    const { api } = await withDocument(state);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openDocument();
    await click(within(aside).getByRole("button", { name: /^Conversa/ }));
    await settle(8);
    const handle = await waitFor(() => aside.querySelector(".lf-talk-grip--inline") as HTMLElement);
    const body = aside.querySelector(".lf-body") as HTMLElement;
    // The card at its default 672: the column gets half of it less the 16 and 12 around it, the file the rest.
    Object.defineProperty(body, "clientWidth", { configurable: true, value: 672 });
    await measure(body);
    await act(async () => fireEvent.keyDown(handle, { key: "End" }));
    expect(Number.parseFloat(body.style.getPropertyValue("--lf-talk-w"))).toBe(322);
    // The stylesheet holds it there as the card narrows, and on a card under 640 the column takes it.
    const css = readFileSync(join(import.meta.dir, "../src/components/live/live.css"), "utf8");
    expect(css).toMatch(
      /\.lf-side \.lf-body:has\(> \.lf-talk-inline\) \{\s*--lf-inline-w: min\(var\(--lf-talk-w, 460px\), calc\(50cqw - 14px\)\);/,
    );
    expect(css).toMatch(/@container thread-dock \(max-width: 639\.98px\) \{\s*\.lf-side \.lf-body:has/);
  });

  test("the address holds it open: Back closes it by moving the URL, Forward opens it again", async () => {
    const state = seedState();
    const { api, file } = await withDocument(state);
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    const aside = await openDocument();
    // The hold that closes an overlay on Back (`holdBackForOverlays`, where overlays have no entries of their own) lets
    // it through, as it does an official pane the URL holds: held, it closed the panel with an Esc and an entry of its
    // own, which left nothing for Forward.
    expect(aside.hasAttribute("data-in-address")).toBe(true);
    const blockers: Parameters<RouterHistory["block"]>[0][] = [];
    const history = {
      block: (b: Parameters<RouterHistory["block"]>[0]) => {
        blockers.push(b);
        return () => {};
      },
      back: () => {},
    } as unknown as RouterHistory;
    const undo = holdBackForOverlays(history, () => false);
    try {
      expect(await blockers[0]?.blockerFn({ action: "BACK" } as never)).toBe(false);
    } finally {
      undo();
    }
    expect(side()).toBe(aside);
    expect(app.router.state.location.search).toMatchObject({ file: file.id });
    await act(async () => app.router.history.back());
    await settle(8);
    expect(side()).toBeNull();
    expect(app.router.state.location.search).not.toHaveProperty("file");
    await act(async () => app.router.history.forward());
    await settle(8);
    expect(app.router.state.location.search).toMatchObject({ file: file.id });
    await waitFor(() => expect(side()).toBeTruthy());
  });

  test("on a narrow window it is the official sheet over the conversation", async () => {
    const real = window.matchMedia.bind(window);
    const media = spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === "(min-width: 1100px)"
        ? ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} } as unknown as MediaQueryList)
        : real(query),
    );
    try {
      const state = seedState();
      const { api } = await withPanel(state);
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(12);
      await click(within(card()).getByRole("button", { name: "Abrir grande" }));
      await settle(6);
      const sheet = await waitFor(() => document.querySelector("aside.lf-sheet") as HTMLElement);
      expect(sheet.parentElement).toBe(document.body);
      expect(document.querySelector(".shell__work > .thread-panel")).toBeNull();
      expect(document.querySelector(".lf-talk-grip--side")).toBeNull();
    } finally {
      media.mockRestore();
    }
  });
});
