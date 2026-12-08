import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** "/thread" in a channel's composer: the agents answer the message in the thread under it (the server reads it). */

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const type = (el: Element, value: string) =>
  act(async () =>
    fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } }),
  );

test("a channel's '/' commands offer /thread, which starts the message with it", async () => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(8);
  const composer = screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
  await type(composer, "/thr");
  const menu = screen().getByRole("listbox", { name: "Comandos" });
  const options = within(menu).getAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining("/thread")]);
  expect(options[0]?.textContent).toContain("responder numa thread");
  await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
  expect(composer.value).toBe("/thread ");
});
