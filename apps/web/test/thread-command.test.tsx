import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * "/thread" in a channel's composer, or a DM's with an agent: the agents answer the message in the thread under it (the
 * server reads it). Not in a DM between people.
 */

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const type = (el: Element, value: string) =>
  act(async () =>
    fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } }),
  );

test("disabling the extra reply menu hides the optional thread command only", async () => {
  const api = createFakeApi(seedState());
  await api.orgs.editExtensions(ORG_ID, {
    expectedRevision: 0,
    command: { kind: "builtin", id: "replies", state: "disabled" },
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  await type(screen().getByRole("combobox", { name: "Mensagem para #eng" }), "/");
  const menu = screen().getByRole("listbox", { name: "Comandos" });
  expect(menu.textContent).not.toContain("/thread");
  expect(menu.textContent).toContain("/mission");
});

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

test("a DM with an agent offers /thread too: the agent works on it in the thread under it", async () => {
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(seedState()) });
  await settle(8);
  const composer = screen().getByRole("combobox", { name: "Mensagem para Ada" }) as HTMLTextAreaElement;
  await type(composer, "/thr");
  const menu = screen().getByRole("listbox", { name: "Comandos" });
  const options = within(menu).getAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining("/thread")]);
  await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
  expect(composer.value).toBe("/thread ");
});

test("a DM between people doesn't offer /thread", async () => {
  await renderApp(`/org/${ORG_ID}/dm/person/u-joao`, { api: createFakeApi(seedState()) });
  await settle(8);
  const composer = screen().getByRole("combobox", { name: "Mensagem para João" }) as HTMLTextAreaElement;
  await type(composer, "/thr");
  const menu = screen().queryByRole("listbox", { name: "Comandos" });
  const offered = menu
    ? within(menu)
        .queryAllByRole("option")
        .map((o) => o.textContent)
    : [];
  expect(offered.some((text) => text?.includes("/thread"))).toBe(false);
});
