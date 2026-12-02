import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { QUOTE_SHIM, withShim } from "@/components/artifacts/HtmlFrame";

/**
 * "Selecionar bloco" inside an agent's page: the quoting shim itself, run on a page here, with a stand-in for the app
 * around the frame (`parent`). What a click on a part of the page sends back is the block the person picked.
 */

const sent: { agentesHtml?: string; text?: string }[] = [];
const app = { postMessage: (message: { agentesHtml?: string }) => sent.push(message) };

/** The page's quoting script, as `withShim` puts it in a page whose words may be quoted. */
function quotingScript(): string {
  const scripts = [...withShim("", QUOTE_SHIM).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] as string);
  const script = scripts.find((s) => s.includes('agentesHtml:"block"'));
  if (!script) throw new Error("no quoting script in the page");
  return script;
}

const tell = (data: object) => window.dispatchEvent(new MessageEvent("message", { data, source: app as never }));

/** Turns "Selecionar bloco" off again; kept from when the page is here (the window is gone by `afterAll`'s turn). */
let pickOff = () => {};
beforeAll(() => {
  new Function("parent", quotingScript())(app);
  tell({ agentesHtml: "pick", on: true });
  const win = window;
  const Message = MessageEvent;
  pickOff = () =>
    win.dispatchEvent(new Message("message", { data: { agentesHtml: "pick", on: false }, source: app as never }));
});
// Its listeners stay on the window every DOM test shares: on, they would hold the clicks and keys of the files after.
afterAll(() => pickOff());
beforeEach(() => {
  sent.length = 0;
});

/** Clicks `selector` in a page of `html`, and gives back the words its block sent to the conversation. */
function pick(html: string, selector: string): string | undefined {
  document.body.innerHTML = html;
  const target = document.querySelector(selector) as Element;
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  return sent.filter((m) => m.agentesHtml === "block").at(-1)?.text;
}

describe("a click on a drawing inside the page picks what the drawing belongs to", () => {
  test("an icon button: the button and its name, not the shape inside it", () => {
    const page = `<button aria-label="Salvar"><svg viewBox="0 0 24 24"><g><path d="M1 1h22"/></g></svg></button>`;
    expect(pick(page, "path")).toBe("Salvar");
  });

  test("a link with an icon and words: the link's words", () => {
    const page = `<p>Antes</p><a href="#mais"><svg><circle r="4"/></svg> Ver mais</a>`;
    expect(pick(page, "circle")).toBe("Ver mais");
  });

  test("a chart on its own: the whole drawing, from its outermost svg, by its name", () => {
    const page = `<figure><svg aria-label="Horas por semana"><svg><rect width="4" height="4"/></svg></svg></figure>`;
    expect(pick(page, "rect")).toBe("Horas por semana");
  });

  test("anything else is picked as it was", () => {
    expect(pick(`<section><p>Reunião de revisão às 10h</p></section>`, "p")).toBe("Reunião de revisão às 10h");
  });
});
