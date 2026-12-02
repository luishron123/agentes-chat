import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { forgetQuoteDrafts } from "@/hooks/useQuoteDraft";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  forgetQuoteDrafts();
  cleanup();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const URL_OF = (search = "") => `/org/${ORG_ID}/c/${ENG_ID}${search}`;

/** The words of a message, where "Citar" reads a selection. */
const words = (id: string, within: ParentNode = document) =>
  within.querySelector(`[data-message-id="${id}"] .msg-quotable`) as HTMLElement;

/** The first text node under `el` holding `text`. */
const textNode = (el: Node, text: string): Text => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(text)) return n as Text;
  throw new Error(`no text "${text}"`);
};

/** Selects from `start` to `end` (two places, possibly in two nodes), then lets the mouse go, as a person would. */
const select = async (start: [Node, number], end: [Node, number]) => {
  await act(async () => {
    const range = document.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.mouseUp(start[0].parentElement ?? document.body);
  });
  await settle(3);
};
/** Selects `text` inside message `id`'s words. */
const selectIn = async (id: string, text: string, root: ParentNode = document) => {
  const node = textNode(words(id, root), text);
  const at = node.data.indexOf(text);
  await select([node, at], [node, at + text.length]);
};

const bar = () => screen().queryByRole("toolbar", { name: "Citar este trecho" });
const chips = (root: HTMLElement = document.body) =>
  Array.from(root.querySelectorAll<HTMLElement>(".composer-cite .ac-visually-hidden")).map((c) => c.textContent);
const posted = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as { body: string; threadId?: string });
const linkTo = (id: string, thread = "") =>
  `${window.location.origin}/org/${ORG_ID}/${thread ? `threads/${thread}` : `c/${ENG_ID}`}?m=${id}`;

describe("Citar in a channel", () => {
  test("a selection in a message shows the bar; Citar makes a chip, × drops it, sending writes the quotes first", async () => {
    const state = seedState();
    await renderApp(URL_OF(), { api: createFakeApi(state) });
    await settle(8);
    expect(bar()).toBeNull();

    await selectIn("m-2", "Achei a causa");
    expect(bar()).toBeTruthy();
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(bar()).toBeNull();
    expect(window.getSelection()?.isCollapsed ?? true).toBe(true);
    expect(chips()).toEqual(["Citação de Ada: Achei a causa"]);
    const box = document.activeElement as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");

    // A second passage, from João, then a third that goes away again.
    await selectIn("m-1", "o login está devolvendo 401");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await selectIn("m-2", "o refresh");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips()).toHaveLength(3);
    const third = document.querySelectorAll(".composer-cite")[2] as HTMLElement;
    expect(third.getAttribute("title")).toBe("o refresh");
    await click(within(third).getByRole("button", { name: "Remover citação" }));
    expect(chips()).toEqual(["Citação de Ada: Achei a causa", "Citação de João: o login está devolvendo 401"]);

    await act(async () => fireEvent.change(box, { target: { value: "  vale olhar isso  " } }));
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe(
      `> Achei a causa\n— Ada · ${linkTo("m-2")}\n\n> o login está devolvendo 401\n— João · ${linkTo("m-1")}\n\nvale olhar isso`,
    );
    expect(chips()).toEqual([]);
  });

  test("only quotes, nothing typed: it still sends, and clears", async () => {
    const state = seedState();
    await renderApp(URL_OF(), { api: createFakeApi(state) });
    await settle(8);
    await selectIn("m-2", "Achei a causa");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    const send = screen().getByRole("button", { name: "Enviar" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await click(send);
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe(`> Achei a causa\n— Ada · ${linkTo("m-2")}`);
    expect(chips()).toEqual([]);
  });

  test("no bar across two messages, in the composer, or after Esc", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
    await settle(8);
    await select([textNode(words("m-1"), "login"), 3], [textNode(words("m-2"), "Achei"), 3]);
    expect(bar()).toBeNull();

    const box = screen()
      .getAllByRole("combobox")
      .find((el) => el.tagName === "TEXTAREA") as HTMLTextAreaElement;
    await act(async () => fireEvent.change(box, { target: { value: "um texto qualquer" } }));
    await act(async () => {
      box.focus();
      box.setSelectionRange(0, 5);
      fireEvent.mouseUp(box);
    });
    await settle(3);
    expect(bar()).toBeNull();

    await selectIn("m-2", "Achei a causa");
    expect(bar()).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
    await settle(2);
    expect(bar()).toBeNull();
    // A scroll hides it too.
    await selectIn("m-2", "Achei a causa");
    expect(bar()).toBeTruthy();
    await act(async () => fireEvent.scroll(window));
    await settle(2);
    expect(bar()).toBeNull();
  });

  test("the chips wait while I look at another conversation", async () => {
    const state = seedState();
    const r = await renderApp(URL_OF(), { api: createFakeApi(state) });
    await settle(8);
    await selectIn("m-2", "Achei a causa");
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    await act(async () =>
      r.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } }),
    );
    await settle(8);
    expect(chips()).toEqual([]);
    await act(async () =>
      r.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }),
    );
    await settle(8);
    expect(chips()).toEqual(["Citação de Ada: Achei a causa"]);
  });
});

describe("Citar in a thread's panel", () => {
  test("a passage of a thread reply goes to the thread's composer, not the channel's", async () => {
    const state = seedState();
    state.messages.push({
      id: "t-1",
      channelId: ENG_ID,
      threadId: "m-1",
      author: { type: "agent", id: ADA_ID },
      body: "o token expira em 15 minutos",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
      meta: {},
    } as Message);
    await renderApp(URL_OF("?thread=m-1"), { api: createFakeApi(state) });
    await settle(10);
    const panel = screen().getByRole("complementary", { name: "Thread" });
    await selectIn("t-1", "expira em 15 minutos", panel);
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips(panel)).toEqual(["Citação de Ada: expira em 15 minutos"]);
    expect(chips()).toHaveLength(1);
    await click(within(panel).getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)).toMatchObject({
      body: `> expira em 15 minutos\n— Ada · ${linkTo("t-1", "m-1")}`,
      threadId: "m-1",
    });
  });
});

describe("Citar where the bar used to fail", () => {
  /** `count` old messages of Walter's in #eng, one minute apart, oldest first: more than the latest page holds. */
  const history = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `h-${i}`,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "person" as const, id: "u-walter" },
      body: `Mensagem antiga ${i}`,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(Date.UTC(2026, 9, 1, 8, 0) + i * 60_000).toISOString(),
    }));
  /** A keyboard selection (Shift and the arrows) of `text` in `node`: no mouse, only the selection changing. */
  const selectByKeys = async (node: Text, text: string) => {
    await act(async () => {
      const at = node.data.indexOf(text);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await settle(3);
  };

  test("a message far back (opened by its link, outside the latest page) is quoted too", async () => {
    const state = seedState();
    state.messages = [...history(130), ...state.messages];
    const proto = HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
    const before = proto.scrollIntoView;
    proto.scrollIntoView = () => undefined;
    try {
      await renderApp(URL_OF("?m=h-10"), { api: createFakeApi(state) });
      await settle(12);
      await selectIn("h-10", "antiga 10");
      await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
      await settle(2);
      expect(chips()).toEqual(["Citação de Walter: antiga 10"]);
      await click(screen().getByRole("button", { name: "Enviar" }));
      await settle(8);
      expect(posted(state).at(-1)?.body).toBe(`> antiga 10\n— Walter · ${linkTo("h-10")}`);
    } finally {
      proto.scrollIntoView = before;
    }
  });

  test("a selection taller than the window keeps the bar inside it", async () => {
    const real = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () =>
      ({ left: 100, right: 300, top: -1312, bottom: 2060, width: 200, height: 3372, x: 100, y: -1312 }) as DOMRect;
    try {
      await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
      await settle(8);
      await selectIn("m-2", "Achei a causa");
      const top = Number.parseFloat((bar() as HTMLElement).style.top);
      expect(top).toBeGreaterThanOrEqual(8);
      expect(top).toBeLessThanOrEqual(window.innerHeight - 8);
    } finally {
      Range.prototype.getBoundingClientRect = real;
    }
  });

  test("a right click, or a press let go outside the window, doesn't stop a keyboard selection from showing the bar", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
    await settle(8);
    const node = textNode(words("m-2"), "Achei a causa");
    // The right click's mouseup never comes (its menu takes it).
    await act(async () => fireEvent.mouseDown(node.parentElement as HTMLElement, { button: 2 }));
    await selectByKeys(node, "Achei a causa");
    expect(bar()).toBeTruthy();

    // Let go outside the window: its mouseup lands elsewhere, the window's blur ends the press.
    await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
    await act(async () => {
      fireEvent.mouseDown(node.parentElement as HTMLElement, { button: 0 });
      fireEvent.blur(window);
    });
    await selectByKeys(node, "Achei");
    expect(bar()).toBeTruthy();
  });
});
