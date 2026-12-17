import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * An agent's message in a channel's or a DM's timeline: "Responder" answers it right here, linked to it (the server
 * gives it to that agent with no @), and "Responder em thread" opens its thread in the panel.
 */

const win = () => window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
/** The desktop app around the site: its right click is our menu (the browser keeps its own). */
beforeEach(() => {
  win().__agentesDesktop = { version: "0.6.0" };
  win().__TAURI_INTERNALS__ = { invoke: async (cmd: string) => (cmd === "this_mac" ? { orgs: [] } : {}) };
});
afterEach(() => {
  cleanup();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const article = (id: string) => document.querySelector(`[data-message-id="${id}"]`) as HTMLElement;
/** The right click's menu on the message `id`. */
const moreOf = async (id: string) => {
  await act(async () => fireEvent.contextMenu(article(id), { clientX: 40, clientY: 60 }));
  await settle(2);
  return screen().getByRole("menu", { name: "Ações" });
};
/** The menu's Responder items, in order. */
const replies = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent ?? "")
    .filter((text) => text.startsWith("Responder"));
/** The conversation's own composer (not a thread panel's). */
const mainBox = () =>
  screen()
    .getAllByRole("combobox")
    .find((b) => (b.getAttribute("aria-label") ?? "").startsWith("Mensagem para")) as HTMLTextAreaElement;
const panel = () => screen().getByRole("complementary", { name: "Thread" });

describe("Responder on an agent's message", () => {
  test("a browser Control-click on the words keeps both replies while an unrelated pane scrolls", async () => {
    delete win().__agentesDesktop;
    delete win().__TAURI_INTERNALS__;
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const words = article("m-2").querySelector(".ac-msg__text p") ?? article("m-2");
    await act(async () => fireEvent.contextMenu(words, { button: 0, ctrlKey: true, clientX: 30, clientY: 80 }));
    await settle(2);
    const other = document.createElement("aside");
    document.body.append(other);
    try {
      await act(async () => fireEvent.scroll(other));
      expect(replies(screen().getByRole("menu", { name: "Ações" }))).toEqual(["Responder", "Responder em thread"]);
    } finally {
      other.remove();
    }
  });
  test("without the shortcuts an agent message keeps the normal reply", async () => {
    const api = createFakeApi(seedState());
    await api.orgs.editExtensions(ORG_ID, {
      expectedRevision: 0,
      command: { kind: "builtin", id: "replies", state: "disabled" },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const menu = await moreOf("m-2");
    expect(replies(menu)).toEqual(["Responder"]);
    await click(within(menu).getByRole("menuitem", { name: "Responder" }));
    await settle(6);
    expect(within(panel()).getByRole("combobox", { name: "Responder na thread" })).toBeTruthy();
  });

  test("in a channel: Responder and Responder em thread; a person's message keeps its one Responder", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    expect(replies(await moreOf("m-2"))).toEqual(["Responder", "Responder em thread"]);
    await act(async () => fireEvent.keyDown(screen().getByRole("menu"), { key: "Escape" }));
    await settle(1);
    expect(replies(await moreOf("m-1"))).toEqual(["Responder"]);
  });

  test("in a channel: Responder links the whole message to the composer and the send answers it here", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await click(within(await moreOf("m-2")).getByRole("menuitem", { name: "Responder" }));
    await settle(2);
    // No thread opens: the reply is in the conversation's own composer.
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    const box = mainBox();
    expect(document.activeElement).toBe(box);
    expect(document.querySelector(".composer-quote")?.textContent).toContain("Respondendo a Ada");
    await act(async () => fireEvent.change(box, { target: { value: "e em produção?" } }));
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    const sent = state.calls.find((c) => c.method === "chat.post");
    expect(sent?.args[1]).toBe(ENG_ID);
    expect(sent?.args[2]).toMatchObject({ body: "e em produção?", replyTo: "m-2" });
    expect((sent?.args[2] as { threadId?: string | null } | undefined)?.threadId ?? null).toBeNull();
    expect(state.messages.find((m) => m.body === "e em produção?")?.meta?.replyTo).toMatchObject({
      messageId: "m-2",
      author: { type: "agent", id: ADA_ID },
    });
  });

  test("in a channel: Responder em thread opens the message's thread, the one it already has", async () => {
    const state = seedState();
    state.messages.push({
      id: "t-ada",
      channelId: ENG_ID,
      threadId: "m-2",
      author: { type: "person", id: "u-joao" },
      body: "e o refresh do token?",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    } as Message);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await click(within(await moreOf("m-2")).getByRole("menuitem", { name: "Responder em thread" }));
    await settle(6);
    expect(panel().textContent).toContain("Achei a causa");
    expect(panel().textContent).toContain("e o refresh do token?");
    expect(within(panel()).getByRole("combobox", { name: "Responder na thread" })).toBeTruthy();
  });

  test("in a DM with the agent: both, Responder answering it in the DM and Responder em thread opening its thread", async () => {
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID }, { body: "Terminei o relatório." });
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
    await settle(10);
    const id = `m-${dm}`;
    const menu = await moreOf(id);
    expect(replies(menu)).toEqual(["Responder", "Responder em thread"]);
    await click(within(menu).getByRole("menuitem", { name: "Responder" }));
    await settle(2);
    expect(document.querySelector(".composer-quote")?.textContent).toContain("Respondendo a Ada");
    await act(async () => fireEvent.change(mainBox(), { target: { value: "manda o resumo" } }));
    await click(screen().getByRole("button", { name: "Enviar" }));
    await settle(8);
    const sent = state.calls.find((c) => c.method === "chat.post");
    expect(sent?.args[1]).toBe(dm);
    expect(sent?.args[2]).toMatchObject({ body: "manda o resumo", replyTo: id });

    await click(within(await moreOf(id)).getByRole("menuitem", { name: "Responder em thread" }));
    await settle(6);
    expect(panel().textContent).toContain("Terminei o relatório.");
    expect(within(panel()).getByRole("combobox", { name: "Responder na thread" })).toBeTruthy();
  });
});
