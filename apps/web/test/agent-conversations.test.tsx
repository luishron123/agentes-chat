import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AgentConversation, ApiError, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { queryVisible } from "@/lib/activity-dom";
import { ADA_ID, createFakeApi, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

function fixture(size: number) {
  const state = seedState();
  const api = createFakeApi(state);
  const rooms: AgentConversation[] = Array.from({ length: size }, (_, i) => ({
    channelId: crypto.randomUUID(),
    agentId: ADA_ID,
    title: `Case ${i + 1}`,
    number: i + 1,
    revision: 0,
    state: "active",
    lastActivityAt: new Date(Date.now() - i * 60000).toISOString(),
    lastReadAt: null,
    unread: 0,
  }));
  const first = rooms[0];
  const last = rooms.at(-1);
  const user = state.me?.user;
  const sample = state.messages[0];
  if (!user || !first || !last || !sample) throw new Error("Incomplete seed");
  for (const room of rooms) {
    state.channelMembers[room.channelId] = [
      { type: "person", id: user.id },
      { type: "agent", id: ADA_ID },
    ];
    state.messages.push({
      ...sample,
      id: crypto.randomUUID(),
      channelId: room.channelId,
      body: `Context [${room.number}]`,
      mentionedAgentIds: [],
    });
  }
  let reads = 0;
  api.dms.conversations = async () => {
    reads++;
    return { enabled: true, conversations: rooms };
  };
  const histories = new Set<string>();
  const pages: string[] = [];
  const original = api.chat.messages;
  api.chat.messages = async (...args) => {
    pages.push(args[1]);
    histories.add(args[1]);
    return original(...args);
  };
  const open = async () => {
    const { router, sockets } = await renderApp(`/org/${ORG_ID}/c/${first.channelId}`, { api });
    await settle(8);
    const go = async (room: AgentConversation) => {
      await act(() =>
        router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: room.channelId } }),
      );
      await settle(6);
      expect(queryVisible(".channel__header[data-conversation]")?.getAttribute("data-conversation")).toBe(
        room.channelId,
      );
      expect(feed()).toContain(`Context [${room.number}]`);
    };
    const acknowledge = async (room: AgentConversation) => {
      await act(async () => sockets.last().push({ type: "subscribed", channelId: room.channelId }));
      await settle(5);
    };
    return { sockets, go, acknowledge };
  };
  return { api, state, first, last, rooms, histories, pages, reads: () => reads, open };
}

function composer() {
  const box = queryVisible<HTMLTextAreaElement>(".ac-composer textarea");
  if (!box) throw new Error("No visible composer");
  return box;
}
const feed = () => queryVisible(".channel__messages")?.textContent ?? "";
const typeDraft = (value: string) =>
  act(async () => {
    fireEvent.change(composer(), { target: { value } });
  });
const attachment = () => queryVisible('button[aria-label="Remover teste.png"]');

test("switching from a primary DM to a named chat and back keeps the agent's channel approval in the primary DM", async () => {
  const { api, state, first } = fixture(1);
  seedDm(state, { type: "agent", id: ADA_ID });
  const card = state.messages.find((m) => m.id === "msg-card");
  const approval = state.approvals.find((a) => a.id === "ap-merge");
  if (!card || !approval) throw new Error("Missing approval fixture");
  card.threadId = "m-1";
  approval.threadId = card.threadId;
  const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  const request = () => queryVisible('.channel__composer [data-approve="ap-merge"]');
  expect(request()).toBeTruthy();
  await act(() =>
    router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: first.channelId } }),
  );
  await settle(8);
  expect(feed()).toContain("Context [1]");
  expect(composer()).toBeTruthy();
  expect(request()).toBeNull();
  await act(async () => router.history.back());
  await settle(8);
  expect(request()).toBeTruthy();
  expect(approval.status).toBe("pending");
});

test("removing quick conversations leaves previous chats and drafts reachable through a single picker", async () => {
  const { api, open, first, last } = fixture(3);
  last.unread = 2;
  await api.orgs.editExtensions(ORG_ID, {
    expectedRevision: 0,
    command: { kind: "builtin", id: "conversations", state: "removed" },
  });
  const { go } = await open();
  expect(queryVisible(".chat-switch__add")).toBeNull();
  expect(queryVisible(".chat-switch__other")).toBeNull();
  expect(queryVisible(".chat-branch__toggle")).toBeNull();
  expect(document.querySelector(`[data-agent-row="${ADA_ID}"] [data-unread="true"]`)).toBeTruthy();
  expect(queryVisible(".chat-switch__dot")).toBeTruthy();
  await typeDraft("Draft for one conversation");
  const trigger = queryVisible<HTMLButtonElement>(".chat-switch__current");
  if (!trigger) throw new Error("Missing conversation picker");
  await act(async () => fireEvent.click(trigger));
  await settle(5);
  const picker = document.querySelector('[role="dialog"]');
  expect(picker?.textContent).toContain(last.title);
  expect(picker?.textContent).not.toContain("Nova conversa");
  await act(async () => fireEvent.keyDown(document, { key: "Escape" }));
  await settle(4);
  await go(last);
  expect(composer().value).toBe("");
  await go(first);
  expect(composer().value).toBe("Draft for one conversation");
});

test("an upload can finish after the first named chat left the six recent panes, without opening every history", async () => {
  const { api, state, first, last, rooms, histories, reads, open } = fixture(120);
  const upload = api.artifacts.upload;
  let finish = () => {};
  api.artifacts.upload = (...args) =>
    new Promise((resolve, reject) => {
      finish = () => void upload(...args).then(resolve, reject);
    });
  const { go } = await open();
  expect(histories.size).toBe(1);
  await typeDraft("First only");
  await act(async () => {
    fireEvent.paste(composer(), { clipboardData: { files: [new File(["png"], "teste.png", { type: "image/png" })] } });
  });
  await settle(2);
  expect(attachment()).not.toBeNull();
  for (const room of [...rooms.slice(1, 8), last]) {
    await go(room);
    expect(composer().value).toBe("");
    expect(attachment()).toBeNull();
    expect(document.querySelectorAll(".channel__header[data-conversation]").length).toBeLessThanOrEqual(6);
  }
  expect(document.querySelector(`.channel__header[data-conversation="${first.channelId}"]`)).toBeNull();
  await act(async () => finish());
  await settle(4);
  expect(attachment()).toBeNull();
  await typeDraft("Last only");
  await go(first);
  expect(composer().value).toBe("First only");
  expect(attachment()).not.toBeNull();
  await go(last);
  expect(composer().value).toBe("Last only");
  expect(attachment()).toBeNull();
  expect(reads()).toBe(1);
  expect(histories.size).toBe(9);
  expect(state.calls.filter((x) => x.method === "dms.open" || x.method === "chat.post")).toHaveLength(0);
}, 30000);

test("a reconnect retries the original chat and reversed replies from one agent stay in their own chats", async () => {
  const { first, last, state, open } = fixture(2);
  const { go, sockets } = await open();
  await act(async () => sockets.last().open());
  await settle(3);
  const emit = async ({ channelId }: AgentConversation, event: Record<string, unknown>) => {
    await act(async () => sockets.last().push({ type: "event", channelId, event: { channelId, ...event } }));
    await settle(2);
  };
  const status = () => queryVisible(".working-tail .ac-typing__text")?.textContent ?? "";
  const run = (room: AgentConversation) => ({ agentId: ADA_ID, threadId: null, runId: `work-${room.number}` });
  const reply = async (room: AgentConversation, body: string) => {
    const message: Message = {
      id: crypto.randomUUID(),
      channelId: room.channelId,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body,
      mentionedAgentIds: [],
      agentRunId: run(room).runId,
      createdAt: new Date().toISOString(),
    };
    state.messages.push(message);
    await emit(room, { type: "message.created", messageId: message.id, message });
    // An inactive screen no longer subscribes. Its user's activity event marks the history stale.
    await act(async () =>
      sockets.last().push({
        type: "event",
        scope: "user",
        event: {
          type: "channel.activity",
          channelId: message.channelId,
          threadId: null,
          dm: true,
          message: {
            id: message.id,
            createdAt: message.createdAt,
            counts: true,
            last: { authorType: "agent", authorId: ADA_ID, preview: body, body, meta: null, mediaKind: null },
          },
        },
      }),
    );
    await emit(room, { type: "agent.idle", ...run(room) });
  };
  const send = async (text: string) => {
    await typeDraft(text);
    await act(async () => {
      fireEvent.keyDown(composer(), { key: "Enter" });
    });
    await settle(5);
  };
  const posts = () =>
    state.calls
      .filter((c) => c.method === "chat.post")
      .map((c) => ({ id: c.args[1], clientId: (c.args[2] as { clientId: string }).clientId }));
  state.failPosts = new ApiError(502, "http_502", "Bad Gateway");
  await send("Request A");
  expect(feed()).toContain("Request A");
  await go(last);
  expect(feed()).not.toContain("Request A");
  state.failPosts = false;
  await act(async () => sockets.last().drop());
  await act(() => new Promise<void>((r) => setTimeout(r, 660)));
  await act(async () => sockets.last().open());
  await settle(6);
  const after = posts();
  expect(after).toHaveLength(2);
  expect(after[0]?.clientId).toBeTruthy();
  expect(after[0]).toEqual(after[1]);
  expect(after[0]?.id).toBe(first.channelId);
  expect(feed()).not.toContain("Request A");
  await send("Request B");
  expect(posts()[2]?.id).toBe(last.channelId);
  await emit(first, { type: "agent.typing", ...run(first) });
  await emit(last, { type: "agent.typing", ...run(last) });
  await emit(first, { type: "agent.delta", ...run(first), seq: 1, text: "Draft A" });
  expect(feed()).not.toContain("Draft A");
  await reply(last, "Delivery B");
  expect(feed()).toContain("Delivery B");
  expect(status()).toBe("");
  await reply(first, "Late delivery A");
  expect(feed()).not.toContain("Late delivery A");
  await go(first);
  expect(feed()).toContain("Late delivery A");
  expect(feed()).not.toContain("Delivery B");
  expect(feed().split("Request A")).toHaveLength(2);
  expect(status()).toBe("");
  await go(last);
  expect(feed().split("Delivery B")).toHaveLength(2);
  expect(feed()).not.toContain("Late delivery A");
  expect(state.calls.filter((x) => x.method === "dms.open")).toHaveLength(0);
}, 30000);

test("returning to the oldest of three acknowledged chats keeps its listener and its page", async () => {
  const { first, last, rooms, pages, open } = fixture(3);
  const middle = rooms[1];
  if (!middle) throw new Error("Incomplete seed");
  const { sockets, go, acknowledge } = await open();
  const socket = sockets.last();
  await act(async () => socket.open());
  await acknowledge(first);
  for (const room of [middle, last]) {
    await go(room);
    await acknowledge(room);
  }
  const loaded = pages.length;
  const sent = socket.sent.length;
  for (const room of [first, middle, last, first]) await go(room);
  expect(pages.slice(loaded)).toEqual([]);
  expect(socket.sent.slice(sent).filter((frame) => (frame as { type: string }).type === "unsubscribe")).toHaveLength(0);
}, 30000);

test("12 quiet switches reuse acknowledged pages, then an edit from another window forces a fresh read", async () => {
  const { first, last, pages, reads, state, open } = fixture(120);
  const { sockets, go, acknowledge } = await open();
  const socket = sockets.last();
  await act(async () => socket.open());
  await acknowledge(first);
  await go(last);
  await acknowledge(last);
  await go(first);
  expect(new Set(pages)).toEqual(new Set([first.channelId, last.channelId]));
  const loaded = pages.length;
  const sent = socket.sent.length;
  for (let i = 0; i < 12; i++) {
    const channelId = (i % 2 ? last : first).channelId;
    await go(i % 2 ? first : last);
    // The server echoes the previous screen's markChannelRead after navigation. Direct messages
    // carry a channel receipt, a user receipt and a recent-place update, independently.
    const at = new Date().toISOString();
    const event = { type: "channel.read", channelId, userId: state.me?.user.id, lastReadAt: at };
    await act(async () => {
      socket.push({ type: "event", channelId, event });
      socket.push({ type: "event", scope: "user", event });
      socket.push({ type: "event", scope: "user", event: { type: "place.visited", channelId, threadId: null, at } });
    });
    expect(feed()).not.toContain(i % 2 ? "Context [120]" : "Context [1]");
  }
  expect(reads()).toBe(1);
  expect(pages).toHaveLength(loaded);
  expect(socket.sent.slice(sent)).not.toContainEqual(expect.objectContaining({ type: "subscribe" }));

  const index = state.messages.findIndex((row) => row.channelId === last.channelId);
  const target = state.messages[index];
  if (!target) throw new Error("Missing chat");
  const edited = { ...target, body: `${target.body} corrected` };
  state.messages[index] = edited;
  await act(async () =>
    socket.push({
      type: "event",
      channelId: edited.channelId,
      event: {
        type: "message.created",
        channelId: edited.channelId,
        messageId: edited.id,
        message: edited,
        changed: true,
      },
    }),
  );
  expect(feed()).not.toContain("corrected");
  await go(last);
  expect(pages.slice(loaded)).toEqual([last.channelId]);
  expect(feed().split("corrected")).toHaveLength(2);
}, 30000);

test("hold only two previous chats, and catch up after unconfirmed reads, a late delivery and a lost socket", async () => {
  const { first, last, rooms, state, open, pages } = fixture(5);
  const { sockets, go, acknowledge } = await open();
  const socket = sockets.last();
  await act(async () => socket.open());
  await go(last);
  let previous = pages.length;
  // A socket that never acknowledged the first subscription gives no freshness guarantee.
  await go(first);
  expect(pages.slice(previous)).toEqual([first.channelId]);
  await acknowledge(first);
  for (const room of rooms.slice(1)) {
    await go(room);
    await acknowledge(room);
  }
  const held = new Set<string>();
  for (const frame of socket.sent as { type: string; channelId: string }[]) {
    if (!rooms.some((r) => r.channelId === frame.channelId)) continue;
    if (frame.type === "subscribe") held.add(frame.channelId);
    if (frame.type === "unsubscribe") held.delete(frame.channelId);
  }
  expect(held).toEqual(new Set(rooms.slice(-3).map((r) => r.channelId)));
  const other = rooms.at(-2);
  if (!other) throw new Error("Incomplete seed");
  const channelId = other.channelId;
  const marker = state.messages.find((m) => m.channelId === channelId);
  if (!marker) throw new Error("Missing chat");
  const delivery = { ...marker, id: crypto.randomUUID(), body: "Late delivery", createdAt: new Date().toISOString() };
  state.messages.push(delivery);
  previous = pages.length;
  // Omitted bodies (large messages) still invalidate the right page.
  await act(async () =>
    socket.push({
      type: "event",
      channelId,
      event: { type: "message.created", channelId, messageId: delivery.id },
    }),
  );
  expect(feed()).not.toContain("Late delivery");
  await go(other);
  expect(pages.slice(previous)).toEqual([channelId]);
  expect(feed().split("Late delivery")).toHaveLength(2);
  await acknowledge(other);
  await act(async () => socket.drop());
  previous = pages.length;
  await go(last);
  expect(pages.slice(previous)).toEqual([last.channelId]);
  expect(feed()).not.toContain("Late delivery");
}, 30000);

test("the bin and archive start closed and filtering cannot delete hidden items or another agent's bin", async () => {
  const { api, first, rooms, open, last } = fixture(5);
  const [, archive, old, duplicate] = rooms;
  if (!archive || !old || !duplicate) throw new Error("Missing samples");
  archive.state = "archived";
  old.state = "trash";
  old.revision = 3;
  duplicate.state = "trash";
  duplicate.title = old.title;
  last.state = "trash";
  last.agentId = crypto.randomUUID();
  const sent: unknown[] = [];
  api.dms.emptyConversationTrash = async (orgId, input) => {
    sent.push([orgId, input]);
    return { removed: input.rooms.map((r) => r.channelId) };
  };
  await open();
  const find = (s: string) => {
    const el = queryVisible<HTMLElement>(s);
    if (!el) throw new Error(`Not visible: ${s}`);
    return el;
  };
  const click = async (selector: string) => {
    await act(async () => {
      fireEvent.click(find(selector));
    });
    await settle(3);
  };
  expect(find(".chat-switch__selected .chat-actions").getAttribute("aria-label")).toContain(first.title);
  expect(find(".chat-switch__selected .chat-actions").closest("a")).toBeNull();
  await click(".chat-switch__current");
  const trash = '.chat-picker [data-section="trash"]';
  const archived = '.chat-picker [data-section="archived"]';
  const fold = (root: string) => `${root} [aria-expanded]`;
  for (const root of [trash, archived]) {
    expect(find(fold(root)).getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(`${root} [data-conversation-id]`)).toBeNull();
  }
  expect(find(`${trash} .chat-picker__count`).textContent).toBe("2");
  const search = async (value: string) => {
    await act(async () => {
      fireEvent.change(find('.chat-picker input[type="search"]'), { target: { value } });
    });
    await settle(2);
  };
  await search("Case");
  expect(find(trash).textContent).toContain(old.title);
  expect(find(archived).textContent).toContain(archive.title);
  expect(document.querySelector(".chat-picker__empty")).toBeNull();
  await search("");
  await click(fold(trash));
  await click(".chat-picker__empty");
  expect(document.querySelectorAll(".chat-picker__confirmed li")).toHaveLength(2);
  expect(document.activeElement?.textContent).toBe("Cancelar");
  expect(sent).toHaveLength(0);
  await click('.ac-dialog__foot button:not([type="submit"])');
  expect(sent).toHaveLength(0);
  await click(".chat-picker__empty");
  await click('.ac-dialog__foot button[type="submit"]');
  expect(sent).toEqual([
    [
      ORG_ID,
      { agentId: first.agentId, rooms: [old, duplicate].map(({ channelId, revision }) => ({ channelId, revision })) },
    ],
  ]);
  expect(feed()).toContain("Context [1]");
}, 30000);

test("the menu on a neighboring shortcut cannot switch the chat or move its unsent draft", async () => {
  const { api, first, last, open } = fixture(2);
  const changes: unknown[] = [];
  api.dms.changeConversation = async (orgId, channelId, input) => {
    changes.push([orgId, channelId, input]);
    return { ...last, state: "archived", revision: last.revision + 1 };
  };
  await open();
  await typeDraft("Keep typing here");
  const menu = queryVisible(".chat-switch__other .chat-actions");
  if (!menu) throw new Error("Missing adjacent shortcut");
  expect(menu.closest("a")).toBeNull();
  await act(async () => {
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.keyUp(menu, { key: "Enter" });
  });
  await settle(3);
  const archive = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
    el.textContent?.includes("Arquivar"),
  );
  if (!archive) throw new Error("Archive action unavailable");
  await act(async () => {
    fireEvent.click(archive);
  });
  await settle(4);
  const form = queryVisible(".chat-picker form");
  if (!form) throw new Error("Archive confirmation unavailable");
  expect(form.textContent).toContain(last.title);
  expect(changes).toEqual([]);
  await act(async () => {
    fireEvent.submit(form);
  });
  await settle(5);
  expect(changes).toEqual([[ORG_ID, last.channelId, { revision: 0, action: "archive" }]]);
  expect(queryVisible(".channel__header[data-conversation]")?.getAttribute("data-conversation")).toBe(first.channelId);
  expect(composer().value).toBe("Keep typing here");
  expect(feed()).toContain("Context [1]");
  expect(queryVisible(".chat-switch__other .chat-actions")).toBeNull();
}, 30000);
