import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ThreadInfo } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * The channel's Threads button: its number counts only the threads where an agent is working or waiting on someone,
 * and its list shows those first, then the other open ones, with the closed ones folded under "Fechadas (N)".
 */

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 8, 12, minutes)).toISOString();
const thread = (id: string, title: string, minutes: number, more: Partial<ThreadInfo> = {}): ThreadInfo => ({
  id,
  channelId: ENG_ID,
  channelName: "eng",
  channelKind: "channel",
  title,
  rootText: title,
  rootAuthor: { type: "person", id: "u-joao" },
  state: "open",
  openedByReplyAt: null,
  createdBy: null,
  closedBy: null,
  closedAt: null,
  archivedBy: null,
  archivedAt: null,
  context: null,
  replyCount: 2,
  lastActivityAt: at(minutes),
  lastMessage: null,
  participants: [],
  working: false,
  needsYou: false,
  suggestedResolved: false,
  canManage: true,
  following: false,
  mission: null,
  createdAt: at(0),
  ...more,
});

async function openChannel(threads: ThreadInfo[]) {
  const api = createFakeApi(seedState());
  // Newest activity first, as the server lists them.
  const sorted = [...threads].sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1));
  api.threads = {
    ...api.threads,
    inChannel: async (_org, _channel, filters) => ({
      threads: filters?.tab === "archived" ? [] : sorted,
      nextCursor: null,
    }),
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
}

const button = () => screen().getAllByRole("button", { name: /^Threads: / })[0] as HTMLElement;
const titles = (root: Element) => [...root.querySelectorAll(".thread-pop__row b")].map((b) => b.textContent);

test("the number counts only threads in progress; the list puts them first and folds the closed ones", async () => {
  await openChannel([
    thread("t-idle-new", "Ideia solta", 50),
    thread("t-closed", "Relatório de outubro", 40, { state: "closed", closedAt: at(41) }),
    thread("t-working", "Migrar a cobrança", 10, { working: true }),
    thread("t-asks", "Subir a versão", 5, { needsYou: true }),
    thread("t-queued", "Revisar o texto", 3, { wait: "queued" } as Partial<ThreadInfo>),
    thread("t-idle-old", "Fechamento de novembro", 1),
  ]);

  const trigger = button();
  expect(trigger.getAttribute("aria-label")).toBe("Threads: 3 em andamento neste canal");
  expect(trigger.getAttribute("title")).toBe(
    "Threads. O número conta as que têm um agente trabalhando ou esperando alguém",
  );
  expect(trigger.querySelector(".channel__icon-count")?.textContent).toBe("3");

  await click(trigger);
  await settle(2);
  const list = screen().getByRole("dialog", { name: "Threads em #eng" });
  expect(titles(list)).toEqual([
    "Migrar a cobrança",
    "Subir a versão",
    "Revisar o texto",
    "Ideia solta",
    "Fechamento de novembro",
    "Relatório de outubro",
  ]);
  const fold = list.querySelector("details.thread-pop__closed") as HTMLDetailsElement;
  expect(fold.open).toBe(false);
  expect(fold.querySelector("summary")?.textContent).toContain("Fechadas (1)");
  expect(titles(fold)).toEqual(["Relatório de outubro"]);
});

test("nothing in progress: no number on the button, and its name says so", async () => {
  await openChannel([
    thread("t-idle", "Ideia solta", 20),
    thread("t-closed", "Relatório de outubro", 10, { state: "closed", closedAt: at(11) }),
    // A closed thread never counts, whatever is left on it.
    thread("t-closed-busy", "Antigo", 5, { state: "closed", closedAt: at(6), working: true }),
  ]);

  const trigger = button();
  expect(trigger.getAttribute("aria-label")).toBe("Threads: nada em andamento neste canal");
  expect(trigger.querySelector(".channel__icon-count")).toBeNull();

  await click(trigger);
  await settle(2);
  const list = screen().getByRole("dialog", { name: "Threads em #eng" });
  expect(list.querySelector("details.thread-pop__closed summary")?.textContent).toContain("Fechadas (2)");
});

test("no closed thread: no fold", async () => {
  await openChannel([thread("t-working", "Migrar a cobrança", 10, { working: true })]);
  await click(button());
  await settle(2);
  const list = screen().getByRole("dialog", { name: "Threads em #eng" });
  expect(titles(list)).toEqual(["Migrar a cobrança"]);
  expect(list.querySelector("details.thread-pop__closed")).toBeNull();
});
