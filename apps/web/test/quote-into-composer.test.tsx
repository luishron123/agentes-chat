import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { forgetQuotes } from "@agenteschat/client/lib/quotes";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { withComposerDraftsSignOut } from "@/hooks/useComposerDraft";
import { createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  forgetQuotes(draftKeyOf(GENERAL_ID));
});

const PLAN_ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";
const FIRST =
  "Rodar a migração de preços na sexta de manhã, antes da abertura das lojas, com o time de suporte avisado e o plano de volta pronto caso algo dê errado";
const SECOND =
  "Mandar o e-mail às 10h de sábado para toda a base, com o link da página nova, o cupom da semana e o aviso de que os preços antigos valem até domingo";

/** The seed plus one message of João in #general: two long sentences. */
const withPlan = () => {
  const state = seedState();
  state.messages.push({
    id: PLAN_ID,
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person", id: "u-joao" },
    body: `${FIRST}. ${SECOND}.`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
  });
  return state;
};

const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
const card = () => composer().closest(".ac-composer") as HTMLElement;
/** The passages waiting in the composer, each in its box. */
const boxes = () => Array.from(card().querySelectorAll("blockquote"));

/** Selects `words` inside the message's text, as a drag would. */
const select = async (words: string) => {
  const text = [...document.querySelectorAll(".ac-msg__text")].find((el) => el.textContent?.includes(words));
  const walker = document.createTreeWalker(text as Node, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && !node.textContent?.includes(words)) node = walker.nextNode();
  if (!node) throw new Error(`no text with ${words}`);
  const start = node.textContent?.indexOf(words) ?? 0;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + words.length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  await act(async () => void document.dispatchEvent(new Event("selectionchange")));
};

describe("Citar: several passages in one message", () => {
  test("each passage waits in a compact box of its own, the text box keeps only what is typed, Enter sends them whole", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);

    await select(FIRST);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
    await settle(2);
    expect(screen().queryByRole("button", { name: /Citar/ })).toBeNull();
    expect(composer().value).toBe("");

    await act(async () => fireEvent.change(composer(), { target: { value: "Na quinta." } }));
    await select(SECOND);
    await act(async () => fireEvent.keyDown(document.body, { key: "q" }));
    await settle(2);
    // The words typed stay as they were: the passages are beside them, not in them.
    expect(composer().value).toBe("Na quinta.");

    // Two boxes, in the order taken, each folded to its first lines with a way to see all of it.
    const [one, two] = boxes();
    expect(boxes().length).toBe(2);
    expect(one?.textContent).toContain(FIRST);
    expect(two?.textContent).toContain(SECOND);
    for (const box of [one, two] as HTMLElement[]) {
      expect(box.hasAttribute("data-folded")).toBe(true);
      expect(within(box).getByRole("button", { name: "Ver tudo" }).getAttribute("aria-expanded")).toBe("false");
    }
    await act(async () => fireEvent.click(within(one as HTMLElement).getByRole("button", { name: "Ver tudo" })));
    expect(one?.hasAttribute("data-folded")).toBe(false);
    expect(
      within(one as HTMLElement)
        .getByRole("button", { name: "Ver menos" })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(4);
    const post = state.calls.find((c) => c.method === "chat.post")?.args[2] as Record<string, unknown>;
    expect(post.body).toBe(`> ${FIRST}\n\n> ${SECOND}\n\nNa quinta.`);
    expect(post.quotes).toEqual([
      { text: FIRST, messageId: PLAN_ID },
      { text: SECOND, messageId: PLAN_ID },
    ]);
    expect(boxes().length).toBe(0);
  });

  test("× takes a passage out; passages alone, nothing typed, still send", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await select(FIRST);
    await act(async () => fireEvent.keyDown(document.body, { key: "q" }));
    await select(SECOND);
    await act(async () => fireEvent.keyDown(document.body, { key: "q" }));
    await settle(2);
    expect(boxes().length).toBe(2);

    const remove = within(boxes()[0] as HTMLElement).getByRole("button", { name: "Tirar citação" });
    await act(async () => fireEvent.click(remove));
    expect(boxes().map((b) => b.textContent?.includes(SECOND))).toEqual([true]);

    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(4);
    const post = state.calls.find((c) => c.method === "chat.post")?.args[2] as Record<string, unknown>;
    expect(post.body).toBe(`> ${SECOND}`);
  });
});

describe("a sent quote in the message", () => {
  const withQuoted = (body: string) => {
    const state = seedState();
    state.messages.push({
      id: "q-1",
      channelId: GENERAL_ID,
      threadId: null,
      author: { type: "person", id: "u-joao" },
      body,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    });
    return state;
  };
  const quoteIn = () => document.querySelector('[data-message-id="q-1"] .ac-msg__text blockquote') as HTMLElement;

  test("a long one shows folded, all of its words there; its toggle shows all of it and folds it again", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withQuoted(`> ${FIRST}\n\nCombinado?`)) });
    await settle(8);
    const quote = quoteIn();
    expect(quote.hasAttribute("data-folded")).toBe(true);
    // Folded only to the eye: a selection or a copy takes the whole passage.
    expect(quote.textContent).toContain(FIRST);
    const unfold = within(quote).getByRole("button", { name: "Ver tudo" });
    expect(unfold.getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.click(unfold));
    expect(quote.hasAttribute("data-folded")).toBe(false);
    const fold = within(quote).getByRole("button", { name: "Ver menos" });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    await act(async () => fireEvent.click(fold));
    expect(quote.hasAttribute("data-folded")).toBe(true);
  });

  test("a short one shows whole, with no toggle", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withQuoted("> na sexta\n\nCombinado?")) });
    await settle(8);
    const quote = quoteIn();
    expect(quote.hasAttribute("data-folded")).toBe(false);
    expect(within(quote).queryByRole("button")).toBeNull();
  });
});

describe("Citar: the passages waiting beside a draft outlive a reload, as its words do", () => {
  const reload = async (state: ReturnType<typeof withPlan>) => {
    // The page goes away (the draft is written down), then the app starts again with its memory empty.
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
    await settle(4);
  };
  const quote = async (words: string) => {
    await select(words);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
    await settle(2);
  };

  test("a passage quoted and a sentence typed, not sent: after a reload both are back, in order", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await quote(SECOND);
    await act(async () => fireEvent.change(composer(), { target: { value: "Na quinta." } }));

    await reload(state);
    expect(composer().value).toBe("Na quinta.");
    expect(boxes().length).toBe(2);
    expect(boxes()[0]?.textContent).toContain(FIRST);
    expect(boxes()[1]?.textContent).toContain(SECOND);
  });

  test("once sent, nothing comes back after a reload", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await act(async () => fireEvent.change(composer(), { target: { value: "Pode ser?" } }));
    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(4);

    await reload(state);
    expect(composer().value).toBe("");
    expect(boxes().length).toBe(0);
  });

  test("two passages, one taken out by its ×: after a reload only the other is back", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await quote(SECOND);
    const remove = within(boxes()[0] as HTMLElement).getByRole("button", { name: "Tirar citação" });
    await act(async () => fireEvent.click(remove));
    await settle(2);

    await reload(state);
    expect(boxes().length).toBe(1);
    expect(boxes()[0]?.textContent).toContain(SECOND);
    expect(boxes()[0]?.textContent).not.toContain(FIRST);
  });
});

describe("Citar: signing out forgets the passages waiting beside a draft, as it forgets its words", () => {
  const quote = async (words: string) => {
    await select(words);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
    await settle(2);
  };
  /** Quotes FIRST and types a sentence, not sent, then signs out the way the app does (`main.tsx`). */
  const quoteThenSignOut = async (state: ReturnType<typeof withPlan>) => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await act(async () => fireEvent.change(composer(), { target: { value: "Na quinta." } }));
    expect(boxes().length).toBe(1);
    // Typing settles (the words are written down) before the menu's "Sair" is reached.
    await act(() => new Promise((done) => setTimeout(done, 500)));
    const { auth } = createFakeAuth();
    await act(() => withComposerDraftsSignOut(auth).signOut());
    cleanup();
  };
  /** Signed in again in the same tab: nothing reloaded. */
  const signIn = async (state: ReturnType<typeof withPlan>) => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), sameTab: true });
    await settle(8);
  };

  test("the same person signing in again in the same tab finds the draft empty: no quote, no words", async () => {
    const state = withPlan();
    await quoteThenSignOut(state);
    await signIn(state);
    expect(composer().value).toBe("");
    expect(boxes().length).toBe(0);
  });

  test("someone else signing in in the same tab sees nothing of the one before", async () => {
    const state = withPlan();
    await quoteThenSignOut(state);
    if (state.me) state.me = { ...state.me, user: { ...state.me.user, id: "u-joao", name: "João" } };
    await signIn(state);
    expect(composer().value).toBe("");
    expect(boxes().length).toBe(0);
  });

  test("after signing out and in again, a passage quoted then still outlives a reload", async () => {
    const state = withPlan();
    await quoteThenSignOut(state);
    await signIn(state);
    await quote(SECOND);
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
    await settle(4);
    expect(boxes().length).toBe(1);
    expect(boxes()[0]?.textContent).toContain(SECOND);
  });
});
