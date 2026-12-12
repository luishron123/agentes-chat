import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(5);
};
test("a personal mark returns to its exact message, preserves the review filter, and survives opening it", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const before = state.messages.length;
  let version = 1;
  api.chat.reviewItems = async (_org, ids) =>
    ids.map((id) => ({
      channelId: ENG_ID,
      sourceId: id,
      messageId: id,
      threadId: null,
      sourceThreadId: null,
      agentId: ADA_ID,
      at: new Date().toISOString(),
      text: `Ficha técnica v${version}`,
      working: false,
      fileId: null,
      runId: null,
    }));
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  const go = async () => {
    await act(async () => router.navigate({ to: "/org/$orgId/reviews", params: { orgId: ORG_ID } }));
    await settle(10);
  };
  await settle(10);
  const block = document.querySelector('[data-message-id="m-2"]') as HTMLElement;
  await act(async () =>
    fireEvent.contextMenu(block.querySelector(".ac-msg__text p") ?? block, { button: 2, clientX: 50, clientY: 70 }),
  );
  await settle(2);
  await click(screen().getByRole("menuitem", { name: "Marcar para revisar" }));
  await go();
  const ready = () => screen().getByRole("radio", { name: /Pronto para revisar/ });
  await click(ready());
  const first = screen().getByText("Ficha técnica v1").closest("li") as HTMLElement;
  await click(within(first).getByRole("button", { name: "Abrir" }));
  await settle(8);
  expect(router.state.location.search).toMatchObject({ m: "m-2" });
  expect(document.querySelector('[data-message-id="m-2"]')).toBeTruthy();
  version++;
  await go();
  expect(ready().getAttribute("aria-checked")).toBe("true");
  expect(screen().getByText("Ficha técnica v2")).toBeTruthy();
  await click(screen().getByRole("button", { name: "Remover marca de revisão" }));
  expect(screen().queryByText("Ficha técnica v2")).toBeNull();
  expect(state.messages).toHaveLength(before);
}, 15000);
