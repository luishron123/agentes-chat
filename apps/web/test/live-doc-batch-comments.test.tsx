import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, closeAllLiveRooms, MAX_LIVE_REF_COMMENT, MAX_LIVE_REFS } from "@agenteschat/client";
import { SYSTEM } from "@agenteschat/live";
import { type DocBlock, writeDocument } from "@agenteschat/live/document";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { docViewOf } from "@/components/live/document";
import { ADA_ID, createFakeApi, fakeLiveOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  closeAllLiveRooms();
  window.localStorage.clear();
});

const BLOCKS: DocBlock[] = [
  { type: "heading", id: "h1aaaaaaaa", level: 1, runs: [{ text: "Plano Q4" }] },
  { type: "paragraph", id: "p1aaaaaaaa", runs: [{ text: "Prazo de entrega de 30 dias" }] },
  { type: "paragraph", id: "p2aaaaaaaa", runs: [{ text: "Valor total estimado em 12 mil" }] },
];

const select = (view: EditorView, from: number, to: number) => {
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
};

async function setupDoc() {
  const state = seedState();
  const api = createFakeApi(state);
  const live = fakeLiveOf.get(api);
  if (!live) throw new Error("no live fake");
  const file = await live.addFile(ORG_ID, {
    kind: "document",
    title: "Plano Q4",
    init: (doc) => void writeDocument(doc, BLOCKS, SYSTEM),
  });
  const channelId = `file-conversation-${file.id}`;
  const rootId = `file-root-${file.id}`;
  const at = new Date(Date.now() - 60_000).toISOString();
  state.messages.push({
    id: rootId,
    channelId,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "Plano Q4",
    mentionedAgentIds: [],
    agentRunId: null,
    clientId: null,
    meta: { fileConversation: { artifactId: file.id, kind: "document", title: "Plano Q4" } },
    createdAt: at,
  });
  const get = api.artifacts.get;
  api.artifacts.get = async (...args) => ({
    ...(await get(...args)),
    conversation: { channelId, rootId, count: 1, lastAt: at, participants: [], working: false },
  });
  const posted: { body: string; liveRef?: unknown; liveRefs?: unknown; media?: unknown }[] = [];
  let nextPostError: unknown = null;
  const origPost = api.chat.post.bind(api.chat);
  api.chat.post = async (orgId, chId, input) => {
    if (nextPostError) {
      const err = nextPostError;
      nextPostError = null;
      throw err;
    }
    posted.push({ body: input.body, liveRef: input.liveRef, liveRefs: input.liveRefs, media: input.media });
    return origPost(orgId, chId, input);
  };
  await renderApp(`/org/${ORG_ID}/drive/${file.id}`, { api });
  await live.server.settle();
  await settle(6);
  // Open conversation panel explicitly
  const toggle = screen().getByRole("button", { name: /Conversa/ });
  if (toggle.getAttribute("aria-pressed") !== "true") {
    await act(async () => fireEvent.click(toggle));
    await settle(4);
  }
  const view = (): EditorView => {
    const v = docViewOf(document.querySelector(".lf-doc__body"));
    if (!v) throw new Error("no editor");
    return v;
  };
  return {
    state,
    api,
    file,
    view,
    posted,
    failNextPost: (err: unknown) => {
      nextPostError = err;
    },
  };
}

describe("live document batch comments (ADR 0199 addendum)", () => {
  test("selection bubble offers Comment and Quote; multiple comments mark passages, edit/remove, and send as one liveRefs message keeping @mention in body", async () => {
    const { view, posted } = await setupDoc();
    // Paragraph 1 ("Prazo de entrega de 30 dias"): select "30 dias"
    const p1Text = view().state.doc.textBetween(0, view().state.doc.content.size, "\n");
    expect(p1Text).toContain("30 dias");

    const findRange = (needle: string) => {
      let hit: { from: number; to: number } | null = null;
      view().state.doc.descendants((node, pos) => {
        if (hit || !node.isText || !node.text) return;
        const idx = node.text.indexOf(needle);
        if (idx >= 0) hit = { from: pos + idx, to: pos + idx + needle.length };
      });
      if (!hit) throw new Error(`missing ${needle}`);
      return hit as { from: number; to: number };
    };

    const r1 = findRange("30 dias");
    await act(async () => select(view(), r1.from, r1.to));

    // Bubble shows both Comentar and Citar
    const commentBtn = await waitFor(() => screen().getByRole("button", { name: /Comentar/ }));
    expect(screen().getByRole("button", { name: /Citar/ })).toBeTruthy();

    // Add first comment
    await act(async () => fireEvent.click(commentBtn));
    const input1 = await waitFor(() => screen().getByPlaceholderText("Deixe um comentário"));
    await act(async () => fireEvent.change(input1, { target: { value: "Reduzir para 15 dias" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Adicionar" })));

    // Pending bar shows "1 comentário" and passage is highlighted in the document
    await waitFor(() => expect(document.querySelector(".lf-comments-bar__title")?.textContent).toBe("1 comentário"));
    expect(document.querySelectorAll(".lf-doc__commented").length).toBeGreaterThanOrEqual(1);

    // Add second comment on "12 mil"
    const r2 = findRange("12 mil");
    await act(async () => select(view(), r2.from, r2.to));
    const commentBtn2 = await waitFor(() => screen().getByRole("button", { name: /Comentar/ }));
    await act(async () => fireEvent.click(commentBtn2));
    const input2 = await waitFor(() => screen().getByPlaceholderText("Deixe um comentário"));
    await act(async () => fireEvent.change(input2, { target: { value: "Confirmar impostos" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Adicionar" })));

    await waitFor(() => expect(document.querySelector(".lf-comments-bar__title")?.textContent).toBe("2 comentários"));

    // Edit the second comment inline
    const editButtons = screen().getAllByRole("button", { name: "Editar comentário" });
    await act(async () => fireEvent.click(editButtons[1] as HTMLElement));
    const editArea = document.querySelector(".lf-comments-bar__textarea") as HTMLTextAreaElement;
    expect(editArea).toBeTruthy();
    await act(async () => fireEvent.change(editArea, { target: { value: "Incluir impostos no valor" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Salvar" })));
    await waitFor(() => expect(document.body.textContent).toContain("Incluir impostos no valor"));

    // Type an @mention in the composer and send
    const panel = document.querySelector("aside.lf-talk, [role='dialog'].side-panel") as HTMLElement;
    const composer = within(panel).getByRole("combobox") as HTMLTextAreaElement;
    await act(async () => fireEvent.change(composer, { target: { value: "@ada aplica esses ajustes" } }));
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(4);

    // Sent as a single message with liveRefs (no liveRef) and body keeping the @mention
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toBe("@ada aplica esses ajustes");
    expect(posted[0]?.liveRef).toBeUndefined();
    expect(posted[0]?.liveRefs).toHaveLength(2);
    const sentRefs = (posted[0]?.liveRefs ?? []) as { comment?: string }[];
    expect(sentRefs[0]?.comment).toBe("Reduzir para 15 dias");
    expect(sentRefs[1]?.comment).toBe("Incluir impostos no valor");

    // Pending bar clears after send, and sent message renders numbered list
    expect(document.querySelector(".lf-comments-bar")).toBeNull();
    const sentItems = document.querySelectorAll(".lf-batch__item");
    expect(sentItems.length).toBe(2);

    // Clicking the first sent comment reveals its passage in the document
    const firstSentRef = document.querySelectorAll(".lf-batch__ref")[0] as HTMLElement;
    await act(async () => fireEvent.click(firstSentRef));
    await waitFor(() => expect(document.querySelector(".lf-doc__reveal")?.textContent).toBe("30 dias"));
  });

  test("blocks comments over MAX_LIVE_REF_COMMENT and allows sending pending comments with an empty body", async () => {
    const { view, posted } = await setupDoc();
    let hit: { from: number; to: number } | null = null;
    view().state.doc.descendants((node, pos) => {
      if (hit || !node.isText || !node.text) return;
      const idx = node.text.indexOf("30 dias");
      if (idx >= 0) hit = { from: pos + idx, to: pos + idx + 7 };
    });
    if (!hit) throw new Error("missing range");
    const r = hit as { from: number; to: number };
    await act(async () => select(view(), r.from, r.to));
    await act(async () => fireEvent.click(await waitFor(() => screen().getByRole("button", { name: /Comentar/ }))));

    const input = await waitFor(() => screen().getByPlaceholderText("Deixe um comentário"));
    await act(async () => fireEvent.change(input, { target: { value: "x".repeat(MAX_LIVE_REF_COMMENT + 1) } }));
    const addBtn = screen().getByRole("button", { name: "Adicionar" }) as HTMLButtonElement;
    expect(addBtn.disabled).toBe(true);
    expect(document.querySelector(".lf-doc__comment-count")?.getAttribute("data-error")).toBe("true");

    // Trim to valid comment and add
    await act(async () => fireEvent.change(input, { target: { value: "Ajustar prazo" } }));
    expect(addBtn.disabled).toBe(false);
    await act(async () => fireEvent.click(addBtn));
    await waitFor(() => expect(document.querySelector(".lf-comments-bar")).toBeTruthy());

    // Send with empty body (ADR 0199 addendum allows empty body when liveRefs has comments)
    const panel = document.querySelector("aside.lf-talk, [role='dialog'].side-panel") as HTMLElement;
    const sendBtn = within(panel).getByRole("button", { name: /Enviar/ });
    await act(async () => fireEvent.click(sendBtn));
    await settle(4);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toBe("");
    expect(posted[0]?.liveRefs).toHaveLength(1);
    expect(MAX_LIVE_REFS).toBe(20);
  });

  const addCommentOn = async (view: () => EditorView, needle: string, comment: string) => {
    let hit: { from: number; to: number } | null = null;
    view().state.doc.descendants((node, pos) => {
      if (hit || !node.isText || !node.text) return;
      const idx = node.text.indexOf(needle);
      if (idx >= 0) hit = { from: pos + idx, to: pos + idx + needle.length };
    });
    if (!hit) throw new Error(`missing ${needle}`);
    const r = hit as { from: number; to: number };
    await act(async () => select(view(), r.from, r.to));
    await act(async () => fireEvent.click(await waitFor(() => screen().getByRole("button", { name: /Comentar/ }))));
    const input = await waitFor(() => screen().getByPlaceholderText("Deixe um comentário"));
    await act(async () => fireEvent.change(input, { target: { value: comment } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Adicionar" })));
    await waitFor(() => expect(document.querySelector(".lf-comments-bar")).toBeTruthy());
  };

  test("preserves pending comments when chat.post fails, on retry, and on editUnsent recovery", async () => {
    const { view, posted, failNextPost } = await setupDoc();
    await addCommentOn(view, "30 dias", "Reduzir prazo");

    const panel = document.querySelector("aside.lf-talk, [role='dialog'].side-panel") as HTMLElement;
    const composer = within(panel).getByRole("combobox") as HTMLTextAreaElement;

    // 1) Server failure (!waits): pending comment is restored and not lost, then retry sends once
    failNextPost(new ApiError(500, "server.error", "Boom"));
    await act(async () => fireEvent.change(composer, { target: { value: "Revisar prazo" } }));
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(4);

    expect(posted).toHaveLength(0);
    await waitFor(() => expect(document.querySelector(".lf-comments-bar__title")?.textContent).toBe("1 comentário"));
    expect(document.body.textContent).toContain("Reduzir prazo");

    const retryBtn = await waitFor(() => within(panel).getByRole("button", { name: "Tentar de novo" }));
    await act(async () => fireEvent.click(retryBtn));
    await settle(4);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.liveRefs).toHaveLength(1);
    expect(document.querySelector(".lf-comments-bar")).toBeNull();

    // 2) message.too_long failure + editUnsent ("Editar") keeps comment without duplicating
    await addCommentOn(view, "12 mil", "Confirmar valor");
    failNextPost(new ApiError(400, "message.too_long", "Too long"));
    await act(async () => fireEvent.change(composer, { target: { value: "Texto longo demais" } }));
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(4);

    expect(document.querySelector(".lf-comments-bar__title")?.textContent).toBe("1 comentário");
    const editSendBtn = await waitFor(() => within(panel).getByRole("button", { name: "Editar" }));
    await act(async () => fireEvent.click(editSendBtn));
    await settle(3);

    expect(composer.value).toBe("Texto longo demais");
    expect(document.querySelectorAll(".lf-comments-bar__item")).toHaveLength(1);
    expect(document.body.textContent).toContain("Confirmar valor");

    await act(async () => fireEvent.change(composer, { target: { value: "Texto ajustado" } }));
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(4);

    expect(posted).toHaveLength(2);
    expect(posted[1]?.body).toBe("Texto ajustado");
    expect(posted[1]?.liveRefs).toHaveLength(1);
    expect(document.querySelector(".lf-comments-bar")).toBeNull();
  });

  test("sendMediaNow attaches liveRefs when pending comments exist, or liveRef when only selection exists", async () => {
    const { view, posted } = await setupDoc();
    await addCommentOn(view, "30 dias", "Comentar com figurinha");

    const panel = document.querySelector("aside.lf-talk, [role='dialog'].side-panel") as HTMLElement;
    await act(async () => fireEvent.click(within(panel).getByRole("button", { name: "Emojis, GIFs e figurinhas" })));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Emojis, GIFs e figurinhas" });
    await act(async () => fireEvent.mouseDown(within(dialog).getByRole("tab", { name: "Figurinhas" }), { button: 0 }));
    await settle(4);
    await act(async () =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Figurinha da Ada: comemorando" })),
    );
    await settle(4);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toBe("");
    expect(posted[0]?.media).toEqual({ kind: "sticker", agentId: ADA_ID, mood: "celebrate" });
    expect(posted[0]?.liveRefs).toHaveLength(1);
    expect(posted[0]?.liveRef).toBeUndefined();
    expect(document.querySelector(".lf-comments-bar")).toBeNull();

    // Now select text without adding a comment -> sendMediaNow attaches liveRef
    let hit: { from: number; to: number } | null = null;
    view().state.doc.descendants((node, pos) => {
      if (hit || !node.isText || !node.text) return;
      const idx = node.text.indexOf("12 mil");
      if (idx >= 0) hit = { from: pos + idx, to: pos + idx + 6 };
    });
    if (!hit) throw new Error("missing range");
    const r = hit as { from: number; to: number };
    await act(async () => select(view(), r.from, r.to));
    await settle(2);

    await act(async () => fireEvent.click(within(panel).getByRole("button", { name: "Emojis, GIFs e figurinhas" })));
    await settle(3);
    const dialog2 = screen().getByRole("dialog", { name: "Emojis, GIFs e figurinhas" });
    await act(async () => fireEvent.mouseDown(within(dialog2).getByRole("tab", { name: "Figurinhas" }), { button: 0 }));
    await settle(4);
    await act(async () =>
      fireEvent.click(within(dialog2).getByRole("button", { name: "Figurinha da Ada: comemorando" })),
    );
    await settle(4);

    expect(posted).toHaveLength(2);
    expect(posted[1]?.media).toEqual({ kind: "sticker", agentId: ADA_ID, mood: "celebrate" });
    expect(posted[1]?.liveRef).toEqual(expect.objectContaining({ artifactId: expect.any(String) }));
    expect(posted[1]?.liveRefs).toBeUndefined();
  });

  test("keyboard & focus accessibility: Edit focuses textarea and restores focus to Edit button; Escape closes comment dialog from buttons", async () => {
    const { view } = await setupDoc();
    await addCommentOn(view, "30 dias", "Primeiro comentário");

    // LiveCommentsBar: Edit button -> focuses textarea -> Cancel restores focus to Edit button
    const editBtn = screen().getByRole("button", { name: "Editar comentário" });
    await act(async () => fireEvent.click(editBtn));
    const editArea = document.querySelector(".lf-comments-bar__textarea") as HTMLTextAreaElement;
    expect(editArea).toBeTruthy();
    expect(document.activeElement).toBe(editArea);

    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Cancelar" })));
    const restoredEditBtn = screen().getByRole("button", { name: "Editar comentário" });
    expect(document.activeElement).toBe(restoredEditBtn);

    // Edit again -> Save restores focus to Edit button
    await act(async () => fireEvent.click(restoredEditBtn));
    const editArea2 = document.querySelector(".lf-comments-bar__textarea") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(editArea2);
    await act(async () => fireEvent.change(editArea2, { target: { value: "Primeiro editado" } }));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Salvar" })));
    expect(document.activeElement).toBe(screen().getByRole("button", { name: "Editar comentário" }));

    // DocumentEditor: Escape on buttons inside .lf-doc__comment-box closes dialog and returns focus to editor
    let hit: { from: number; to: number } | null = null;
    view().state.doc.descendants((node, pos) => {
      if (hit || !node.isText || !node.text) return;
      const idx = node.text.indexOf("12 mil");
      if (idx >= 0) hit = { from: pos + idx, to: pos + idx + 6 };
    });
    if (!hit) throw new Error("missing range");
    const r = hit as { from: number; to: number };
    await act(async () => select(view(), r.from, r.to));
    await act(async () => fireEvent.click(await waitFor(() => screen().getByRole("button", { name: /Comentar/ }))));

    const commentBox = await waitFor(() => document.querySelector(".lf-doc__comment-box") as HTMLElement);
    const cancelDialogBtn = within(commentBox).getByRole("button", { name: "Cancelar" });
    cancelDialogBtn.focus();
    await act(async () => fireEvent.keyDown(cancelDialogBtn, { key: "Escape" }));
    expect(document.querySelector(".lf-doc__comment-box")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".lf-doc__body"));

    // Also test Escape from the Adicionar button
    await act(async () => select(view(), r.from, r.to));
    await act(async () => fireEvent.click(await waitFor(() => screen().getByRole("button", { name: /Comentar/ }))));
    const commentBox2 = await waitFor(() => document.querySelector(".lf-doc__comment-box") as HTMLElement);
    const addDialogBtn = within(commentBox2).getByRole("button", { name: "Adicionar" });
    addDialogBtn.focus();
    await act(async () => fireEvent.keyDown(addDialogBtn, { key: "Escape" }));
    expect(document.querySelector(".lf-doc__comment-box")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".lf-doc__body"));
  });
});
