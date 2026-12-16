import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AgentConversation, ApiError, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { queryVisible } from "@/lib/activity-dom";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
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
  const original = api.chat.messages;
  api.chat.messages = async (...args) => {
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
    return { sockets, go };
  };
  return { api, state, first, last, rooms, histories, reads: () => reads, open };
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
