import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { addChipQuote, forgetQuotes } from "@agenteschat/client/lib/quotes";
import { fakeMicrophone } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

let restore = () => {};
afterEach(() => {
  cleanup();
  restore();
  restore = () => {};
  window.getSelection()?.removeAllRanges();
  forgetQuotes(draftKeyOf(GENERAL_ID));
});

// A made-up key in Anthropic's shape (as in key-guard.test.tsx).
const KEY = "sk-ant-api03-Zq8xW2pL5mN7vR1tY4uI9oP3aS6dF0gH-jK2lZ8xC5vB1nM4qW7eR9tY2uI6oP0aS3dF";
const PLAN = "Rodar a migração de preços na sexta de manhã, antes da abertura das lojas";
const LEAK = `a chave do teste é ${KEY} e vale até sexta`;
const PLAN_ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";
/** A passage of code with its indent, quoted from João's plan message. */
const CODE = 'precos.rodar({\n  loja: 1,\n  quando:   "sexta",\n})';
const LEAK_ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e70";

type VoiceInput = Parameters<ApiClient["voice"]["send"]>[2];

/** #general with a message of João to quote: a plan, or one with a key in it. */
const withMessage = (id: string, body: string, opts?: Parameters<typeof seedState>[0]) => {
  const state = seedState(opts);
  state.messages.push({
    id,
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

const composer = () => screen().getByRole("combobox", { name: /Mensagem para/, hidden: true }) as HTMLTextAreaElement;
/** The chips in the composer's text, each with its whole passage as its title. */
const chips = () =>
  Array.from(
    (composer().closest(".ac-composer") as HTMLElement).querySelectorAll<HTMLElement>(
      ".ac-composer__quote[data-quote]",
    ),
  );
/** The invisible marks of the chips in the box's text, in order. */
const marksIn = (value: string) => value.match(/\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003)+\u200B/g) ?? [];
/** The box's words without its chips' marks. */
const typedIn = () => composer().value.replace(/\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003)+\u200B/g, "");
const guard = () => screen().queryByRole("dialog", { name: "Isso parece uma chave de API" });
const posts = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as { body: string; quotes?: unknown[] });

/** Selects `words` inside a message's text and quotes them with "Citar". */
const quote = async (words: string) => {
  const text = [...document.querySelectorAll(".ac-msg__text")].find((el) => el.textContent?.includes(words));
  if (!text) throw new Error(`no text with ${words}`);
  // The words may span several text nodes (a key shows in a mark of its own): the range runs across them.
  const from = text.textContent?.indexOf(words) ?? 0;
  const to = from + words.length;
  const range = document.createRange();
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (from >= seen && from <= seen + length) range.setStart(node, from - seen);
    if (to >= seen && to <= seen + length) {
      range.setEnd(node, to - seen);
      break;
    }
    seen += length;
  }
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  await act(async () => void document.dispatchEvent(new Event("selectionchange")));
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
  await settle(2);
};
/** Types `text` after the chips already in the box. */
const type = async (text: string) =>
  act(async () => fireEvent.change(composer(), { target: { value: `${marksIn(composer().value).join("")}${text}` } }));
let nth = 0;
/**
 * Passages of João's plan put as chips at the end of the box, then the page reloaded, as a draft left with them is
 * found again (their words can't be selected in the message: code, or a key shown apart).
 */
const addChips = async (state: ReturnType<typeof seedState>, ...list: string[]) => {
  let value = composer().value;
  for (const words of list) {
    nth += 1;
    const mark = `\u200B\u2003${String.fromCharCode(0xfe00, 0xfe01, 0xfe00 + (nth & 15))}${"\u2060\u2003".repeat(3)}\u200B`;
    addChipQuote(draftKeyOf(GENERAL_ID), value, words, { kind: "message", messageId: PLAN_ID }, mark);
    value += mark;
  }
  await act(async () => fireEvent.change(composer(), { target: { value } }));
  await act(async () => void window.dispatchEvent(new Event("pagehide")));
  cleanup();
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
  await settle(6);
  expect(chips().length).toBe(marksIn(composer().value).length);
};
const enter = async () => {
  await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
  await settle(4);
};

describe("Citar with a command typed first", () => {
  test("/thread stays at the start of the words, the passage after it, and the passage still goes as meta.quotes", async () => {
    const state = withMessage(PLAN_ID, PLAN);
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(PLAN);
    await type("/thread dá pra fazer na quinta?");
    await enter();
    const [post] = posts(state);
    // The server reads "/thread" only at the start of the body: it goes first, the rest in the box's order.
    expect(post?.body).toBe(`/thread\n\n> ${PLAN}\n\ndá pra fazer na quinta?`);
    expect(post?.quotes).toEqual([{ text: PLAN, messageId: PLAN_ID }]);
    expect(chips().length).toBe(0);
  });

  test("with no passage waiting, a command's words go exactly as typed, never split", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    for (const words of ["/thread x", "/stop agora"]) {
      await type(words);
      await enter();
    }
    expect(posts(state).map((p) => p.body)).toEqual(["/thread x", "/stop agora"]);
  });
});

describe("a key inside a chip's passage", () => {
  test("Enviar opens the guard; Tirar do texto takes it out of the passage too, kept so; the next send is clean", async () => {
    const state = withMessage(LEAK_ID, LEAK);
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(LEAK);
    await type("isso vale?");
    await enter();
    const dialog = guard() as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(posts(state)).toEqual([]);

    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Tirar do texto" })));
    await settle(4);
    expect(guard()).toBeNull();
    expect(typedIn()).toBe("isso vale?");
    expect(chips().map((c) => c.title)).toEqual(["a chave do teste é e vale até sexta"]);

    // Written down without it: a reload brings the passage back clean.
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
    await settle(6);
    expect(chips().map((c) => c.title)).toEqual(["a chave do teste é e vale até sexta"]);

    await enter();
    expect(guard()).toBeNull();
    const sent = posts(state);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe("> a chave do teste é e vale até sexta\n\nisso vale?");
    expect(JSON.stringify(sent[0])).not.toContain(KEY);
  });

  test("a voice note: the guard opens and the passage with the key stays out of it", async () => {
    restore = fakeMicrophone();
    const state = withMessage(LEAK_ID, LEAK, { media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const sent: VoiceInput[] = [];
    api.voice.send = async (_org, _channel, input) => {
      sent.push(input);
      return { clipId: "clip-1" };
    };
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
    await settle(8);
    await quote(LEAK);
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar áudio" })));
    await settle(6);
    expect(guard()).toBeTruthy();
    expect(JSON.stringify(sent)).not.toContain(KEY);
    expect(sent.every((s) => !s.text)).toBe(true);
    // The passage waits for the choice.
    expect(chips().length).toBe(1);
  });

  test("a key only in what was typed, with a clean passage: Tirar do texto leaves the passage as it was", async () => {
    const state = withMessage(PLAN_ID, PLAN);
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(PLAN);
    await type(`usa essa ${KEY}`);
    await enter();
    await act(async () =>
      fireEvent.click(within(guard() as HTMLElement).getByRole("button", { name: "Tirar do texto" })),
    );
    await settle(4);
    expect(typedIn()).toBe("usa essa");
    expect(chips().map((c) => c.title)).toEqual([PLAN]);
    await enter();
    expect(posts(state).map((p) => p.body)).toEqual([`> ${PLAN}\n\nusa essa`]);
  });

  test("two passages, one with a key and one of code: Tirar do texto takes only the token, the code stays the same", async () => {
    const state = withMessage(LEAK_ID, LEAK);
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await quote(LEAK);
    await addChips(state, CODE);
    await type("isso vale?");
    await enter();
    await act(async () =>
      fireEvent.click(within(guard() as HTMLElement).getByRole("button", { name: "Tirar do texto" })),
    );
    await settle(4);
    expect(chips().length).toBe(2);
    await enter();
    const sent = posts(state);
    expect(sent).toHaveLength(1);
    const code = CODE.split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    expect(sent[0]?.body).toBe(`> a chave do teste é e vale até sexta\n\n${code}\n\nisso vale?`);
    expect(sent[0]?.quotes).toEqual([
      { text: "a chave do teste é e vale até sexta", messageId: LEAK_ID },
      { text: CODE, messageId: PLAN_ID },
    ]);
  });

  test("a passage of code with a key: Tirar do texto takes only the key, the braces stay and are sent", async () => {
    const state = withMessage(PLAN_ID, PLAN);
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await addChips(state, `config = {\n  ${KEY}\n};`, `{ ${KEY} }`);
    await type("isso vale?");
    await enter();
    await act(async () =>
      fireEvent.click(within(guard() as HTMLElement).getByRole("button", { name: "Tirar do texto" })),
    );
    await settle(4);
    expect(guard()).toBeNull();
    expect(chips().length).toBe(2);
    await enter();
    const [post] = posts(state);
    expect(post?.body).toBe("> config = {\n>\n> };\n\n> { }\n\nisso vale?");
    expect(JSON.stringify(post)).not.toContain(KEY);
  });

  test("a key only in what was typed, with a passage of code: Tirar do texto leaves the code and its source as they were", async () => {
    const state = withMessage(PLAN_ID, PLAN);
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await addChips(state, CODE);
    await type(`usa essa ${KEY}`);
    await enter();
    await act(async () =>
      fireEvent.click(within(guard() as HTMLElement).getByRole("button", { name: "Tirar do texto" })),
    );
    await settle(4);
    await enter();
    const [post] = posts(state);
    const code = CODE.split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    expect(post?.body).toBe(`${code}\n\nusa essa`);
    expect(post?.quotes).toEqual([{ text: CODE, messageId: PLAN_ID }]);
  });
});
