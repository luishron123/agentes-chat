import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

const ANSWER_ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e70";

/** The seed plus one answer of Ada in #eng. */
const withAnswer = () => {
  const state = seedState();
  state.messages.push({
    id: ANSWER_ID,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Passagem original para conferir a fonte. O resto fica de fora.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
  });
  return state;
};

const composer = () => screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;

/** Selects `words` inside a message's text, as a drag would. */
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

describe("Citar: whoever reads the message sees where the quote came from", () => {
  test("Walter quotes Ada and sends; João, on his own account, sees the quote with Ada as its source and opens it", async () => {
    const state = withAnswer();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);

    await select("Passagem original para conferir a fonte.");
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /Citar/ })));
    await settle(2);
    await act(async () => fireEvent.change(composer(), { target: { value: `${composer().value}Confere?` } }));
    await act(async () => fireEvent.keyDown(composer(), { key: "Enter" }));
    await settle(4);

    const sent = state.messages.at(-1);
    expect(sent?.author).toEqual({ type: "person", id: "u-walter" });
    expect(sent?.meta?.quotes).toEqual([
      {
        text: "Passagem original para conferir a fonte.",
        source: {
          kind: "message",
          messageId: ANSWER_ID,
          threadId: null,
          author: { type: "agent", id: ADA_ID },
          authorName: "Ada",
        },
      },
    ]);
    // The sender sees it too, once the server's copy is in.
    expect(screen().getByRole("button", { name: /^Citado de Ada: Passagem original/ })).toBeTruthy();

    cleanup();
    state.me = {
      user: { id: "u-joao", name: "João", email: "joao@acme.com.br", image: null },
      organizations: [{ id: ORG_ID, name: "Acme", role: "member", showActivity: true }],
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);

    const row = document.querySelector(`[data-message-id="${sent?.id}"]`) as HTMLElement;
    expect(row.querySelector("blockquote")?.textContent).toContain("Passagem original para conferir a fonte.");
    const source = [...row.querySelectorAll("button.msg-quote")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Citado de Ada: Passagem original para conferir a fonte."),
    ) as HTMLElement;
    expect(source).toBeTruthy();
    expect(source.textContent).toContain("@Ada");
    expect(source.getAttribute("aria-label")).toEndWith("Ver a mensagem");

    // A click opens the quoted message, as a reply's line does.
    await act(async () => fireEvent.click(source));
    await settle(3);
    const original = document.querySelector(`[data-message-id="${ANSWER_ID}"]`);
    expect(original?.classList.contains("ac-msg--focus")).toBe(true);
  });
});
