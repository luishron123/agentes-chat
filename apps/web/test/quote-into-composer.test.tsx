import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { forgetQuotes, MAX_QUOTES } from "@agenteschat/client/lib/quotes";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { withComposerDraftsSignOut } from "@/hooks/useComposerDraft";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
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
/** The chips in the composer's text, each with its whole passage as its title, in the text's order. */
const chips = () => Array.from(card().querySelectorAll<HTMLElement>(".ac-composer__quote[data-quote]"));
const passages = () => chips().map((c) => c.title);
/** The invisible marks of the chips in the box's text, in order. */
const marksIn = (value: string) => value.match(/\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003)+\u200B/g) ?? [];
const INVISIBLE = /\u200B|\u2003|\u2060|[\uFE00-\uFE0F]/;
/** Types `value` in the box with the caret at `caret` (its end when not given), as a person's typing leaves it. */
const type = async (value: string, caret = value.length) => {
  const box = composer();
  await act(async () => fireEvent.change(box, { target: { value } }));
  await act(async () => {
    box.focus();
    box.setSelectionRange(caret, caret);
  });
};
const posts = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as Record<string, unknown>);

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
/** Quotes `words` of the plan with the button "Citar". */
const quote = async (words: string) => {
  await select(words);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
  await settle(2);
};
const send = async () => {
  await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
  await settle(4);
};

describe("Citar: the passage goes in the box where the caret is, among the words typed", () => {
  test("in the middle, at the start or at the end of the words: sent where it was, the words as typed", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);

    await type("olha isso aqui", 5);
    await quote(FIRST);
    expect(screen().queryByRole("button", { name: /Citar/ })).toBeNull();
    const [mark] = marksIn(composer().value);
    expect(composer().value).toBe(`olha ${mark}isso aqui`);
    expect(passages()).toEqual([FIRST]);
    // The caret right after it, to go on writing.
    await settle(2);
    expect(document.activeElement).toBe(composer());
    const after = 5 + (mark?.length ?? 0);
    expect([composer().selectionStart, composer().selectionEnd]).toEqual([after, after]);
    await send();
    expect(posts(state).at(-1)?.body).toBe(`olha\n\n> ${FIRST}\n\nisso aqui`);
    expect(posts(state).at(-1)?.quotes).toEqual([{ text: FIRST, messageId: PLAN_ID }]);
    expect(composer().value).toBe("");
    expect(chips().length).toBe(0);

    await type("comentário", 0);
    await quote(SECOND);
    await send();
    expect(posts(state).at(-1)?.body).toBe(`> ${SECOND}\n\ncomentário`);

    await type("comentário");
    await quote(SECOND);
    await send();
    expect(posts(state).at(-1)?.body).toBe(`comentário\n\n> ${SECOND}`);
  });

  test("an empty box takes the chip at its start; two passages with words between go in the box's order", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    expect(marksIn(composer().value)).toHaveLength(1);
    expect(composer().value.replace(/\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003)+\u200B/g, "")).toBe("");
    await type(`${composer().value} - comentário, `);
    await quote(SECOND);
    await type(`${composer().value} - comentário`);
    expect(composer().value.includes("\n")).toBe(false);
    expect(passages()).toEqual([FIRST, SECOND]);
    // The chips are heard with the box, in its order.
    const said = document.getElementById(composer().getAttribute("aria-describedby") ?? "");
    expect(said?.textContent).toBe(`Citação: ${FIRST}. Citação: ${SECOND}. `);

    await send();
    // A "-" right after a chip is the person's words, not a list.
    expect(posts(state).at(-1)?.body).toBe(`> ${FIRST}\n\n\\- comentário,\n\n> ${SECOND}\n\n\\- comentário`);
    expect(posts(state).at(-1)?.quotes).toEqual([
      { text: FIRST, messageId: PLAN_ID },
      { text: SECOND, messageId: PLAN_ID },
    ]);
    expect(INVISIBLE.test(String(posts(state).at(-1)?.body))).toBe(false);
  });

  test("× takes a chip out of the text, the words stay; passages alone, nothing typed, still send", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await type(`${composer().value} e `);
    await quote(SECOND);
    expect(chips().length).toBe(2);

    await act(async () => fireEvent.click(chips()[0]?.querySelector(".ac-composer__quote-x") as HTMLElement));
    await settle(2);
    expect(passages()).toEqual([SECOND]);
    expect(marksIn(composer().value)).toHaveLength(1);
    expect(composer().value.replace(/\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003)+\u200B/g, "")).toBe(" e ");

    await type(marksIn(composer().value).join(""));
    await send();
    expect(posts(state).at(-1)?.body).toBe(`> ${SECOND}`);
  });

  test("an edit taking only the chip's own last character, beside the same character typed, drops the chip and keeps mine", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await type("A\u200BB", 1);
    await quote(FIRST);
    const [mark = ""] = marksIn(composer().value);
    const box = composer();
    expect(box.value).toBe(`A${mark}\u200BB`);
    // The browser tells where the edit was (beforeinput, then the caret after it): the chip's last unit went.
    const end = 1 + mark.length;
    await act(async () => {
      box.setSelectionRange(end, end);
      box.dispatchEvent(
        new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" }),
      );
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      set?.call(box, `A${mark.slice(0, -1)}\u200BB`);
      box.setSelectionRange(end - 1, end - 1);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(2);
    expect(composer().value).toBe("A\u200BB");
    expect(chips().length).toBe(0);
    await send();
    expect(posts(state).at(-1)?.body).toBe("A\u200BB");
  });

  test("a Z put over the chip's start, told only by the input's data (no beforeinput), stays; the chip goes", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await type("AB", 1);
    await quote(FIRST);
    const [mark = ""] = marksIn(composer().value);
    const box = composer();
    expect(box.value).toBe(`A${mark}B`);
    // Chrome's execCommand("insertText") over [1, 7): only an input, with what it put as its data.
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      set?.call(box, `A\u200B${mark.slice(6)}B`);
      box.setSelectionRange(2, 2);
      box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "\u200B" }));
    });
    await settle(2);
    expect(composer().value).toBe("A\u200BB");
    expect(chips().length).toBe(0);
    await send();
    expect(posts(state).at(-1)?.body).toBe("A\u200BB");
  });

  test("copying words with a chip gives the passage as a quote, nothing invisible", async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withPlan()) });
    await settle(8);
    await type("olha  aqui", 5);
    await quote(FIRST);
    let copied = "";
    await act(async () => {
      composer().setSelectionRange(0, composer().value.length);
      fireEvent.copy(composer(), { clipboardData: { setData: (_: string, text: string) => (copied = text) } });
    });
    expect(copied).toBe(`olha\n\n> ${FIRST}\n\naqui`);
  });

  test(`at most ${MAX_QUOTES} chips in a message: one more is left out, and I'm told`, async () => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withPlan()) });
    await settle(8);
    for (let i = 0; i <= MAX_QUOTES; i++) await quote(FIRST);
    expect(chips()).toHaveLength(MAX_QUOTES);
    expect(marksIn(composer().value)).toHaveLength(MAX_QUOTES);
    expect(
      screen().getByText(`Esta mensagem já tem ${MAX_QUOTES} citações. Envie e continue na próxima.`),
    ).toBeTruthy();
  });

  test("the chips wait while I look at another conversation", async () => {
    const r = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(withPlan()) });
    await settle(8);
    await type("Na quinta.", 0);
    await quote(FIRST);
    const before = composer().value;
    await act(async () =>
      r.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }),
    );
    await settle(8);
    expect(document.querySelectorAll(".ac-composer__quote[data-quote]").length).toBe(0);
    await act(async () =>
      r.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } }),
    );
    await settle(8);
    expect(composer().value).toBe(before);
    expect(passages()).toEqual([FIRST]);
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

describe("Citar: the chips in a draft outlive a reload, as its words do", () => {
  const reload = async (state: ReturnType<typeof withPlan>) => {
    // The page goes away (the draft is written down), then the app starts again with its memory empty.
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
    await settle(4);
  };

  test("a passage quoted and a sentence typed, not sent: after a reload both are back, in order", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await type(`${composer().value} Na quinta. `);
    await quote(SECOND);
    const typed = composer().value;

    await reload(state);
    expect(composer().value).toBe(typed);
    expect(passages()).toEqual([FIRST, SECOND]);
  });

  test("once sent, nothing comes back after a reload", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await type(`${composer().value} Pode ser?`);
    await send();

    await reload(state);
    expect(composer().value).toBe("");
    expect(chips().length).toBe(0);
  });

  test("two passages, one taken out by its ×: after a reload only the other is back", async () => {
    const state = withPlan();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await quote(SECOND);
    await act(async () => fireEvent.click(chips()[0]?.querySelector(".ac-composer__quote-x") as HTMLElement));
    await settle(2);

    await reload(state);
    expect(passages()).toEqual([SECOND]);
  });
});

describe("Citar: signing out forgets the chips in a draft, as it forgets its words", () => {
  /** Quotes FIRST and types a sentence, not sent, then signs out the way the app does (`main.tsx`). */
  const quoteThenSignOut = async (state: ReturnType<typeof withPlan>) => {
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(FIRST);
    await type(`${composer().value} Na quinta.`);
    expect(chips().length).toBe(1);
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
    expect(chips().length).toBe(0);
  });

  test("someone else signing in in the same tab sees nothing of the one before", async () => {
    const state = withPlan();
    await quoteThenSignOut(state);
    if (state.me) state.me = { ...state.me, user: { ...state.me.user, id: "u-joao", name: "João" } };
    await signIn(state);
    expect(composer().value).toBe("");
    expect(chips().length).toBe(0);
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
    expect(passages()).toEqual([SECOND]);
  });
});
