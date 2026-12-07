import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * Pictures in an interactive panel (an `image` part): drawn from the workspace's own file at its version, through
 * its thumbnail (its whole file when it has none); pressed, opened in the viewer; a picture that can't be drawn
 * says so in its place.
 */

afterEach(() => cleanup());

const PICTURE = "0f9e8d7c-6b5a-4321-8fed-cba987654321";

async function withPanel(parts: unknown[]) {
  const state = seedState();
  const api = createFakeApi(state);
  const panel = await state.drive?.create(ORG_ID, {
    title: "Comparativo de caixas",
    channelId: ENG_ID,
    content: { kind: "block", spec: { parts } },
  });
  if (!panel) throw new Error("no panel");
  state.messages.push({
    id: "p-1",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Comparei as duas",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    meta: { artifacts: [{ id: panel.id, version: 1 }] },
  } as Message);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(4);
  return document.querySelector(".live-block[aria-label='Comparativo de caixas']") as HTMLElement;
}

describe("a picture in a panel", () => {
  test("side by side in cards, from the file's thumbnail at its version, with its caption", async () => {
    const card = await withPanel([
      {
        type: "row",
        parts: [
          {
            type: "card",
            label: "Caixa A",
            parts: [{ type: "image", file: PICTURE, version: 3, alt: "Caixa azul", caption: "R$ 12 a unidade" }],
          },
          { type: "card", label: "Caixa B", parts: [{ type: "text", text: "Sem foto" }] },
        ],
      },
    ]);
    const img = card.querySelector(".spec-block__image img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(`/api/app/organizations/${ORG_ID}/artifacts/${PICTURE}/thumb?version=3&w=960`);
    expect(img.getAttribute("srcset")).toContain("w=480 480w");
    expect(img.getAttribute("alt")).toBe("Caixa azul");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(card.querySelector(".spec-block__image-caption")?.textContent).toBe("R$ 12 a unidade");
    // Pressed, it opens in the viewer.
    const open = within(card).getByRole("button", { name: "Ver a imagem: Caixa azul" });
    await act(async () => fireEvent.click(open));
    await settle(4);
    expect(screen().queryByRole("dialog")).not.toBeNull();
  });

  test("one the server doesn't make small (a GIF) shows its whole file, still opening in the viewer", async () => {
    const card = await withPanel([{ type: "image", file: PICTURE, version: 2, alt: "Caixa animada" }]);
    const thumb = card.querySelector(".spec-block__image img") as HTMLImageElement;
    expect(thumb.getAttribute("src")).toContain("/thumb?");
    await act(async () => fireEvent.error(thumb));
    const img = card.querySelector(".spec-block__image img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(`/api/app/organizations/${ORG_ID}/artifacts/${PICTURE}/file?version=2`);
    expect(img.getAttribute("srcset")).toBeNull();
    expect(img.getAttribute("alt")).toBe("Caixa animada");
    expect(card.querySelector(".spec-block__image[data-missing]")).toBeNull();
    expect(within(card).queryByText("Esta imagem não carregou")).toBeNull();
    expect(within(card).getByRole("button", { name: "Ver a imagem: Caixa animada" })).not.toBeNull();
  });

  test("one that doesn't load, or was never brought in, says so in its place", async () => {
    const card = await withPanel([
      { type: "image", file: PICTURE, version: 1, alt: "Caixa azul" },
      { type: "image", url: "https://loja.example.com/b.png", caption: "Caixa B" },
    ]);
    // Neither its small copy nor its whole file.
    await act(async () => fireEvent.error(card.querySelector(".spec-block__image img") as HTMLImageElement));
    await act(async () => fireEvent.error(card.querySelector(".spec-block__image img") as HTMLImageElement));
    const missing = card.querySelectorAll(".spec-block__image[data-missing]");
    expect(missing).toHaveLength(2);
    expect(within(card).getAllByText("Esta imagem não carregou")).toHaveLength(2);
    // Nothing from the web is ever drawn: the browser reaches only the workspace's files.
    expect(card.querySelector("img[src^='https://']")).toBeNull();
    expect(missing[1]?.querySelector("figcaption")?.textContent).toBe("Caixa B");
  });
});
