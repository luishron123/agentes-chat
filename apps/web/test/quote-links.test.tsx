import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { forgetQuotes } from "@agenteschat/client/lib/quotes";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { quotedLink } from "@/chat/quote-links";
import { drafted } from "./composer-quotes";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const desktop = () => window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
afterEach(async () => {
  await act(async () => window.getSelection()?.removeAllRanges());
  cleanup();
  forgetQuotes(draftKeyOf(ENG_ID));
  delete desktop().__agentesDesktop;
  delete desktop().__TAURI_INTERNALS__;
});

const URL_OF = `/org/${ORG_ID}/c/${ENG_ID}`;
const SITE = "https://example.com/guias/primeiro-passo";
const LABELED = "https://example.com/Guia(Rev)?a=1#fim";

/** Ada's answer: a bare address (a pill) between words and a phone, then a link with a label. */
const withLinks = () => {
  const state = seedState();
  state.messages.unshift({
    id: "l-1",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: `Antes ${SITE} depois 91234-5678.\n\nVeja o [Guia curto](${LABELED.replace("(", "%28").replace(")", "%29")}) hoje.`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 3 * 60 * 60_000).toISOString(),
  } as Message);
  return state;
};

const paragraph = (n: number) => document.querySelectorAll(`[data-message-id="l-1"] .ac-msg__text p`)[n] as HTMLElement;

const textNode = (el: Node, text: string): Text => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(text)) return n as Text;
  throw new Error(`no text "${text}"`);
};

const select = async (start: [Node, number], end: [Node, number]) => {
  await act(async () => {
    window.getSelection()?.setBaseAndExtent(start[0], start[1], end[0], end[1]);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await settle(2);
};

const citar = () => screen().queryByRole("button", { name: /Citar/ });
const composer = () =>
  Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea[role='combobox']")).find(
    (box) => !box.closest(".thread-panel"),
  ) as HTMLTextAreaElement;
const quoteShown = async () => {
  await act(async () => fireEvent.click(citar() as HTMLElement));
  await settle(2);
  return drafted(composer());
};

describe("Citar across a link keeps where it goes", () => {
  test("dragged over a pill, the quote holds the full address, written once", async () => {
    await renderApp(URL_OF, { api: createFakeApi(withLinks()) });
    await settle(8);
    const p = paragraph(0);
    const pill = p.querySelector("a.link-pill") as HTMLAnchorElement;
    expect(pill.textContent).not.toBe(SITE);
    const before = textNode(p, "Antes");
    const after = textNode(p, "depois");
    await select([before, 0], [after, after.data.indexOf("depois") + "depois".length]);
    expect(await quoteShown()).toBe(`> Antes ${SITE} depois`);
  });

  test("dragged over a link's label, the quote is a Markdown link with the label once", async () => {
    await renderApp(URL_OF, { api: createFakeApi(withLinks()) });
    await settle(8);
    const p = paragraph(1);
    const a = p.querySelector("a.ac-link") as HTMLAnchorElement;
    const href = a.getAttribute("href") ?? "";
    const before = textNode(p, "Veja");
    const after = textNode(p, "hoje");
    await select([before, 0], [after, after.data.indexOf("hoje") + 4]);
    const quote = await quoteShown();
    expect(quote).toBe(`> Veja o [Guia curto](${href.replace("(", "%28").replace(")", "%29")}) hoje`);
    expect(quote.split("Guia curto").length).toBe(2);
  });

  test("the right click's Citar keeps the address after the menu took the selection away", async () => {
    desktop().__agentesDesktop = { version: "0.6.0" };
    desktop().__TAURI_INTERNALS__ = { invoke: async (cmd: string) => (cmd === "this_mac" ? { orgs: [] } : {}) };
    await renderApp(URL_OF, { api: createFakeApi(withLinks()) });
    await settle(8);
    const p = paragraph(0);
    const before = textNode(p, "Antes");
    const after = textNode(p, "91234");
    await select([before, 0], [after, after.data.length]);
    // In the Mac app (WebKit), where a right click on the pill opens our menu.
    const pill = p.querySelector("a.link-pill") as HTMLAnchorElement;
    await act(async () => fireEvent.contextMenu(pill, { clientX: 40, clientY: 60 }));
    await settle(2);
    // What Safari does on the menu's click: the selection is gone by the time the item runs.
    await act(async () => window.getSelection()?.removeAllRanges());
    const menu = screen().getByRole("menu");
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "Citar" })));
    await settle(2);
    expect(drafted(composer())).toBe(`> Antes ${SITE} depois 91234-5678`);
  });

  test("a triple click stopped at the pill takes the whole paragraph, the address in it", async () => {
    await renderApp(URL_OF, { api: createFakeApi(withLinks()) });
    await settle(8);
    const p = paragraph(0);
    const before = textNode(p, "Antes");
    // What Chrome and Safari select: the words before the pill, its icon taken for the paragraph's edge.
    await select([before, 0], [before, before.data.length]);
    await act(async () => fireEvent.click(before.parentElement as HTMLElement, { detail: 3 }));
    await settle(2);
    expect(await quoteShown()).toBe(`> Antes ${SITE} depois 91234-5678.`);
  });

  test("a link's words: the address alone when they are it, brackets kept out of the label", () => {
    expect(quotedLink("ex.com/a", "https://ex.com/a", true, true)).toBe("https://ex.com/a");
    expect(quotedLink(" ex.com", "https://ex.com/a", false, true)).toBe(" [ex.com](https://ex.com/a)");
    expect(quotedLink("https://x.io", "https://x.io", true, false)).toBe("https://x.io");
    expect(quotedLink("a [b]", "https://x.io/(c) d", true, false)).toBe("a [b]: https://x.io/(c) d");
    expect(quotedLink("Guia", "https://x.io/(c) d", true, false)).toBe("[Guia](https://x.io/%28c%29%20d)");
  });
});
