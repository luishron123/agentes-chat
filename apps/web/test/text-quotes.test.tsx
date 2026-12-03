import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
/** The passages in the composer, as a screen reader hears them, in the draft's order. */
const chips = (root: HTMLElement = document.body) =>
  Array.from(root.querySelectorAll<HTMLElement>(".ac-composer__quote-said")).map((c) =>
    (c.textContent ?? "").trim().replace(/\.$/, ""),
  );
/** The chip drawn over a passage, by the start of its words. */
const chip = (title: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(".ac-composer__quote")).find(
    (c) => c.title === title,
  ) as HTMLElement;
/** The main composer's text box. */
const composerBox = () =>
  screen()
    .getAllByRole("combobox")
    .find((el) => el.tagName === "TEXTAREA") as HTMLTextAreaElement;
/** Types `value` in `box`, the caret at `caret` (its end when not given), as the box sees a person's typing. */
const type = async (box: HTMLTextAreaElement, value: string, caret = value.length) => {
  await act(async () => fireEvent.change(box, { target: { value } }));
  await act(async () => {
    box.focus();
    box.setSelectionRange(caret, caret);
  });
};
/** Quotes `text` of message `id` with the bar's Citar. */
const quote = async (id: string, text: string, root: ParentNode = document) => {
  await selectIn(id, text, root);
  await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
  await settle(2);
};
/** The invisible marks of the passages in a box's text, in order. */
const marksIn = (value: string) => value.match(/\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003)+\u200B/g) ?? [];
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
    expect(marksIn(box.value)).toHaveLength(3);
    expect(box.value.replace(/\u200B|\u2003|\u2060|[\uFE00-\uFE0F]/g, "")).toBe("");
    await click(chip("o refresh").querySelector(".ac-composer__quote-x") as HTMLElement);
    expect(chips()).toEqual(["Citação de Ada: Achei a causa", "Citação de João: o login está devolvendo 401"]);
    expect(marksIn(box.value)).toHaveLength(2);

    await type(box, `${box.value}  vale olhar isso  `);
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

    const box = composerBox();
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

describe("Citar where the caret is", () => {
  const ADA = (text: string) => `> ${text}\n— Ada · ${linkTo("m-2")}`;
  const JOAO = (text: string) => `> ${text}\n— João · ${linkTo("m-1")}`;
  const send = async () => {
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
  };

  test("a passage goes in the middle, at the start or at the end, and is sent where it was", async () => {
    const state = seedState();
    await renderApp(URL_OF(), { api: createFakeApi(state) });
    await settle(8);
    const box = composerBox();

    await type(box, "olha isso aqui", 5);
    await quote("m-2", "Achei a causa");
    const [mark] = marksIn(box.value);
    expect(box.value).toBe(`olha ${mark}isso aqui`);
    // The caret right after it, to go on writing.
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([5 + (mark?.length ?? 0), 5 + (mark?.length ?? 0)]);
    await send();
    expect(posted(state).at(-1)?.body).toBe(`olha\n\n${ADA("Achei a causa")}\n\nisso aqui`);
    expect(box.value).toBe("");

    await type(box, "comentário", 0);
    await quote("m-2", "Achei a causa");
    await send();
    expect(posted(state).at(-1)?.body).toBe(`${ADA("Achei a causa")}\n\ncomentário`);

    await type(box, "comentário");
    await quote("m-2", "Achei a causa");
    await send();
    expect(posted(state).at(-1)?.body).toBe(`comentário\n\n${ADA("Achei a causa")}`);
  });

  test("two passages on one line with words between them: sent in the draft's order, heard in it too", async () => {
    const state = seedState();
    await renderApp(URL_OF(), { api: createFakeApi(state) });
    await settle(8);
    const box = composerBox();

    await quote("m-2", "Achei a causa");
    await type(box, `${box.value} continuo escrevendo `);
    await quote("m-1", "o login está devolvendo 401");
    await type(box, `${box.value}, `);
    await quote("m-2", "o refresh");
    expect(marksIn(box.value)).toHaveLength(3);
    expect(box.value.includes("\n")).toBe(false);
    expect(chips()).toEqual([
      "Citação de Ada: Achei a causa",
      "Citação de João: o login está devolvendo 401",
      "Citação de Ada: o refresh",
    ]);
    // A passage put between two others goes there, not at the end.
    const second = box.value.indexOf(marksIn(box.value)[1] ?? "");
    await act(async () => box.setSelectionRange(second, second));
    await quote("m-2", "Achei");
    expect(chips()[1]).toBe("Citação de Ada: Achei");

    await send();
    expect(posted(state).at(-1)?.body).toBe(
      `${ADA("Achei a causa")}\n\ncontinuo escrevendo\n\n${ADA("Achei")}\n\n${JOAO("o login está devolvendo 401")}\n\n,\n\n${ADA("o refresh")}`,
    );
  });

  test("a chip goes whole: Backspace and Delete take all of it, the arrows step over it, a part never stays", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
    await settle(8);
    const box = composerBox();
    await type(box, "ab", 1);
    await quote("m-2", "Achei a causa");
    const mark = marksIn(box.value)[0] ?? "";
    const end = 1 + mark.length;
    const key = (k: string, shift = false) => act(async () => fireEvent.keyDown(box, { key: k, shiftKey: shift }));

    await act(async () => box.setSelectionRange(end, end));
    await key("ArrowLeft");
    expect([box.selectionStart, box.selectionEnd]).toEqual([1, 1]);
    await key("ArrowRight");
    expect([box.selectionStart, box.selectionEnd]).toEqual([end, end]);
    await key("ArrowLeft", true);
    expect([box.selectionStart, box.selectionEnd]).toEqual([1, end]);

    // Backspace right after it selects all of it, and the browser's own delete takes that.
    await act(async () => box.setSelectionRange(end, end));
    await key("Backspace");
    expect([box.selectionStart, box.selectionEnd]).toEqual([1, end]);
    await act(async () => box.setSelectionRange(1, 1));
    await key("Delete");
    expect([box.selectionStart, box.selectionEnd]).toEqual([1, end]);
    await act(async () => fireEvent.change(box, { target: { value: "ab" } }));
    expect(chips()).toEqual([]);

    // A keyboard that deletes one character of it (a phone's): all of it goes, the words stay.
    await type(box, "ab", 1);
    await quote("m-2", "Achei a causa");
    const again = marksIn(box.value)[0] ?? "";
    await act(async () => fireEvent.change(box, { target: { value: `a${again.slice(0, -1)}b` } }));
    expect(box.value).toBe("ab");
    expect(chips()).toEqual([]);
  });

  test("copying words with a chip gives the passage as a quote, nothing invisible", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
    await settle(8);
    const box = composerBox();
    await type(box, "olha  aqui", 5);
    await quote("m-2", "Achei a causa");
    let copied = "";
    await act(async () => {
      box.setSelectionRange(0, box.value.length);
      fireEvent.copy(box, { clipboardData: { setData: (_: string, text: string) => (copied = text) } });
    });
    expect(copied).toBe(`olha\n\n${ADA("Achei a causa")}\n\naqui`);
  });

  test("at most 10 passages in a message: the 11th is left out, and I'm told", async () => {
    await renderApp(URL_OF(), { api: createFakeApi(seedState()) });
    await settle(8);
    for (let i = 0; i < 11; i++) await quote("m-2", "Achei a causa");
    expect(chips()).toHaveLength(10);
    expect(marksIn(composerBox().value)).toHaveLength(10);
    expect(screen().getByText("Dá para citar até 10 trechos numa mensagem.")).toBeTruthy();
  });
});

describe("Citar in a panel", () => {
  test("words of a panel are quoted with its name; its fields keep their own selection and typing", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const panel = await state.drive?.create(ORG_ID, {
      title: "Painel de margem",
      channelId: ENG_ID,
      content: {
        kind: "block",
        spec: {
          parts: [
            { type: "text", text: "Margem de 30% no plano anual" },
            { type: "field", name: "nota", label: "Nota", value: "rascunho da nota" },
          ],
        },
      },
    });
    state.messages.push({
      id: "p-1",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Montei o painel",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
      meta: { artifacts: [{ id: panel?.id, version: 1 }] },
    } as Message);
    await renderApp(URL_OF(), { api });
    await settle(12);
    const card = document.querySelector('[data-quote-source="Painel de margem"]') as HTMLElement;
    expect(card).toBeTruthy();

    // Its field: selecting its words is the field's, typing in it still works.
    const field = within(card).getByRole("textbox") as HTMLInputElement;
    await act(async () => {
      field.focus();
      field.setSelectionRange(0, 8);
      fireEvent.mouseUp(field);
    });
    await settle(3);
    expect(bar()).toBeNull();
    await act(async () => fireEvent.change(field, { target: { value: "outra nota" } }));
    expect(field.value).toBe("outra nota");

    // A press on its text takes the focus out of the field, as a browser does.
    await act(async () => field.blur());
    const node = textNode(card, "Margem de 30%");
    const at = node.data.indexOf("Margem de 30%");
    await select([node, at], [node, at + "Margem de 30%".length]);
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips()).toEqual(["Citação de Ada · Painel de margem: Margem de 30%"]);
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    expect(posted(state).at(-1)?.body).toBe(`> Margem de 30%\n— Ada · Painel de margem · ${linkTo("p-1")}`);
  });
  test("a panel past a message's first six files is quoted too, once '+ N arquivos' shows it", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const ids: string[] = [];
    for (let i = 1; i <= 6; i++)
      ids.push((await api.artifacts.upload(ORG_ID, new File([new Uint8Array([1])], `notas-${i}.txt`))).id);
    const panel = await state.drive?.create(ORG_ID, {
      title: "Painel do fim",
      channelId: ENG_ID,
      content: { kind: "block", spec: { parts: [{ type: "text", text: "Prazo de entrega em 5 dias" }] } },
    });
    state.messages.push({
      id: "p-7",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Sete arquivos",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
      meta: { artifacts: [...ids, panel?.id].map((id) => ({ id, version: 1 })) },
    } as Message);
    await renderApp(URL_OF(), { api });
    await settle(12);
    expect(document.querySelector('[data-quote-source="Painel do fim"]')).toBeNull();
    const row = document.querySelector('[data-message-id="p-7"]') as HTMLElement;
    await click(within(row).getByRole("button", { name: "+ 1 arquivo" }));
    await settle(8);
    const card = document.querySelector('[data-quote-source="Painel do fim"]') as HTMLElement;
    expect(card).toBeTruthy();
    const node = textNode(card, "Prazo de entrega");
    const at = node.data.indexOf("Prazo de entrega");
    await select([node, at], [node, at + "Prazo de entrega".length]);
    await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
    await settle(2);
    expect(chips()).toEqual(["Citação de Ada · Painel do fim: Prazo de entrega"]);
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

  describe("a whole paragraph, taken with a triple click", () => {
    /** Ada's answer in three paragraphs, before the rest of #eng. */
    const withPlan = () => {
      const state = seedState();
      state.messages.unshift({
        id: "g-1",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "Primeiro parágrafo do plano.\n\nParágrafo do meio, com o prazo.\n\nÚltimo parágrafo, com a decisão.",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(NOW.getTime() - 3 * 60 * 60_000).toISOString(),
      } as Message);
      return state;
    };
    const paragraph = (id: string, n: number) => words(id).querySelectorAll("p")[n] as HTMLElement;
    /** Where a triple click puts the selection's end: the start of what comes after `el` (often past the message). */
    const pastEnd = (el: Element): [Node, number] => {
      let at: Element | null = el;
      while (at && !at.nextElementSibling) at = at.parentElement;
      const next = at?.nextElementSibling;
      return next ? [next, 0] : [document.body, document.body.childNodes.length];
    };
    /** A triple click on `el`: from its first word to the start of what follows it. */
    const tripleClick = (el: Element) => select([textNode(el, ""), 0], pastEnd(el));
    const quoteShown = async () => {
      await click(within(bar() as HTMLElement).getByRole("button", { name: "Citar" }));
      await settle(2);
      return chips();
    };

    test("the last paragraph, the only one, and one in the middle all show the bar, and quote just their words", async () => {
      await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
      await settle(8);

      await tripleClick(paragraph("g-1", 2));
      expect(bar()).toBeTruthy();
      expect(await quoteShown()).toEqual(["Citação de Ada: Último parágrafo, com a decisão."]);

      await tripleClick(paragraph("g-1", 1));
      expect(bar()).toBeTruthy();
      expect((await quoteShown()).at(-1)).toBe("Citação de Ada: Parágrafo do meio, com o prazo.");

      // A message of one paragraph: its end lands past it too.
      await tripleClick(words("m-2"));
      expect(bar()).toBeTruthy();
      expect((await quoteShown()).at(-1)).toBe(
        "Citação de Ada: Achei a causa: o refresh compara expires_at em segundos com milissegundos.",
      );

      // A double click, on one word, as before.
      await selectIn("g-1", "decisão");
      expect((await quoteShown()).at(-1)).toBe("Citação de Ada: decisão");
    });

    test("made from the bottom up, or starting just before the words, it is quoted too", async () => {
      await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
      await settle(8);
      const last = paragraph("g-1", 2);
      const [after, at] = pastEnd(last);
      await act(async () => {
        window.getSelection()?.setBaseAndExtent(after, at, textNode(last, ""), 0);
        fireEvent.mouseUp(last);
      });
      await settle(3);
      expect(bar()).toBeTruthy();
      expect(await quoteShown()).toEqual(["Citação de Ada: Último parágrafo, com a decisão."]);

      const body = words("g-1");
      const parent = body.parentElement as HTMLElement;
      const first = textNode(paragraph("g-1", 0), "");
      await select([parent, Array.from(parent.childNodes).indexOf(body)], [first, "Primeiro parágrafo".length]);
      expect(bar()).toBeTruthy();
      expect((await quoteShown()).at(-1)).toBe("Citação de Ada: Primeiro parágrafo");
    });

    test("words of the next message, or its author's name, still keep the bar away", async () => {
      await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
      await settle(8);
      const last = paragraph("g-1", 2);
      await select([textNode(last, ""), 0], [textNode(words("m-1"), "login"), 3]);
      expect(bar()).toBeNull();
      // From the bottom up, the same.
      await act(async () => {
        window.getSelection()?.setBaseAndExtent(textNode(words("m-1"), "login"), 3, textNode(last, ""), 0);
        fireEvent.mouseUp(last);
      });
      await settle(3);
      expect(bar()).toBeNull();
      // From the message's top (its author's name) into its words.
      const message = document.querySelector('[data-message-id="g-1"]') as HTMLElement;
      await select([message, 0], [textNode(last, ""), 6]);
      expect(bar()).toBeNull();
    });

    describe("with a message's chrome taking no selection, as the app's CSS has it", () => {
      /** The rows' chrome the app's CSS keeps out of a selection (components.css and looks.css). */
      const CHROME = `.ac-msg__avatar, .ac-msg__gutter, .ac-msg__reply, .ac-msg__head, .ac-msg__aside, .ac-msg__foot,
        .ac-msg__actions, .ac-msg .ac-visually-hidden, .ac-msg .ac-reacts, .ac-msg .ac-receipt, .ac-msg .thread-line,
        .ac-msg__own-time, .ac-msg__bubble-head, .ac-msg__stamp, .ac-msg__clock { user-select: none; }`;
      let style: HTMLStyleElement;
      beforeEach(() => {
        style = document.createElement("style");
        style.textContent = CHROME;
        document.head.append(style);
      });
      afterEach(() => style.remove());

      /** Where Chrome puts a triple click's end: past the name and time it can't select, at the next words' start. */
      const nextWords = (id: string): [Node, number] => [words(id).querySelector("p") ?? words(id), 0];

      test("the last paragraph, its end at the next message's words past its name and time, shows the bar", async () => {
        await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
        await settle(8);
        const head = document.querySelector(
          '[data-message-id="m-1"] .ac-msg__head, [data-message-id="m-1"] .ac-msg__clock',
        );
        // The next message's name or time sits between them, as in the app.
        expect(head?.textContent?.trim()).toBeTruthy();

        await select([textNode(paragraph("g-1", 2), ""), 0], nextWords("m-1"));
        expect(bar()).toBeTruthy();
        expect(await quoteShown()).toEqual(["Citação de Ada: Último parágrafo, com a decisão."]);

        // The one paragraph of a message, its end at the next one's words, past Ada's name and time.
        const only = words("m-1");
        await select([only.querySelector("p") ?? only, 0], nextWords("m-2"));
        expect(bar()).toBeTruthy();
        expect((await quoteShown()).at(-1)).toBe(
          "Citação de João: @Ada o login está devolvendo 401 desde o deploy das 9h. Consegue olhar?",
        );
      });

      test("words of the next message still keep the bar away", async () => {
        await renderApp(URL_OF(), { api: createFakeApi(withPlan()) });
        await settle(8);
        await select([textNode(paragraph("g-1", 2), ""), 0], [textNode(words("m-1"), "login"), 3]);
        expect(bar()).toBeNull();
      });
    });

    test("a panel whose last part is words: a triple click on them shows the bar", async () => {
      const state = seedState();
      const api = createFakeApi(state);
      const panel = await state.drive?.create(ORG_ID, {
        title: "Painel de margem",
        channelId: ENG_ID,
        content: { kind: "block", spec: { parts: [{ type: "text", text: "Margem de 30% no plano anual" }] } },
      });
      state.messages.push({
        id: "p-1",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "Montei o painel",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
        meta: { artifacts: [{ id: panel?.id, version: 1 }] },
      } as Message);
      await renderApp(URL_OF(), { api });
      await settle(12);
      const card = document.querySelector('[data-quote-source="Painel de margem"]') as HTMLElement;
      const node = textNode(card, "Margem de 30%");
      await select([node, 0], pastEnd(card));
      expect(bar()).toBeTruthy();
      expect(await quoteShown()).toEqual(["Citação de Ada · Painel de margem: Margem de 30% no plano anual"]);
    });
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
