import { expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { createHttpApi } from "../src/api/http-client";
import { keys } from "../src/api/keys";
import { outbox } from "../src/api/outbox";
import {
  applyUnreadEvent,
  cacheAgentConversation,
  conversationsQuery,
  dropAgentConversations,
  hasPendingConversationSend,
  postMessageMutation,
} from "../src/api/queries";
import type { AgentConversation, AgentConversations } from "../src/api/types";
import { recentConversations, roomsByAgent } from "../src/lib/agent-conversations";
import { unreadTotal } from "../src/lib/unread";

const org = "org";
function make(number: number, state: AgentConversation["state"] = "active"): AgentConversation {
  return {
    agentId: "author",
    channelId: `chat-${number}`,
    number,
    title: "Same name",
    state,
    revision: 0,
    lastActivityAt: new Date(2026, 1, number).toISOString(),
    lastReadAt: null,
    unread: 0,
  };
}

test("the selected chat remains accessible through a stable id even with duplicate names, archived and other bots' chats", () => {
  const others = { ...make(9), agentId: "editor" };
  const source = [make(1), make(2), make(3), make(4, "archived"), make(5, "trash"), others];
  const catalog = roomsByAgent(source);
  const group = catalog.get("author") ?? [];
  expect(catalog.get("editor")).toEqual([others]);
  expect(recentConversations(group, 2).map((c) => c.number)).toEqual([3, 2]);
  expect(recentConversations(group, 2, "chat-1").map((c) => c.number)).toEqual([3, 1]);
  expect(source[0]?.number).toBe(1);
  expect(recentConversations(group, 3, "chat-5").map((c) => c.number)).toEqual([3, 2, 1]);
});

test("no chat open requests or extra history reads to switch, activity never goes to the neighboring chat", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const urls: string[] = [];
  const api = createHttpApi({
    fetch: async (url) => {
      urls.push(url);
      return Response.json({ enabled: true, conversations: [make(1), make(2)] });
    },
  });
  const catalog = () => qc.getQueryData<AgentConversations>(keys.conversations(org))?.conversations;
  const options = conversationsQuery(api, org);
  await Promise.all([qc.fetchQuery(options), qc.fetchQuery(options)]);
  for (let i = 0; i < 20; i++) await qc.fetchQuery(options);
  expect(urls).toEqual(["/api/app/organizations/org/agent-conversations"]);
  const a = make(1);
  const b = make(2);
  const line = { id: "01910000-0000-7000-b000-000000000000", createdAt: "2026-04-12T18:00:00.000Z", counts: true };
  const activity = { type: "channel.activity", dm: true, channelId: a.channelId, threadId: null, message: line };
  applyUnreadEvent(qc, org, activity);
  applyUnreadEvent(qc, org, activity);
  expect(catalog()?.find((c) => c.channelId === a.channelId)?.unread).toBe(1);
  expect(catalog()?.find((c) => c.channelId === b.channelId)?.unread).toBe(0);
  expect(unreadTotal([], [], undefined, catalog())).toBe(1);
  applyUnreadEvent(qc, org, { type: "channel.read", channelId: b.channelId, lastReadAt: line.createdAt } as never);
  expect(unreadTotal([], [], undefined, catalog())).toBe(1);
  applyUnreadEvent(qc, org, { type: "channel.read", channelId: a.channelId, lastReadAt: line.createdAt } as never);
  expect(unreadTotal([], [], undefined, catalog())).toBe(0);
  expect(qc.getQueryData(keys.dms(org))).toBeUndefined();
  cacheAgentConversation(qc, org, { ...a, revision: 3, state: "active" });
  cacheAgentConversation(qc, org, { ...a, revision: 2, state: "trash" });
  expect(catalog()?.find((c) => c.channelId === a.channelId)?.state).toBe("active");
  expect(catalog()).toHaveLength(2);
  qc.clear();
});

test("a pending send, including a thread offline, only prevents closing its own conversation", async () => {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const api = createHttpApi({
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const observer = new MutationObserver(qc, postMessageMutation(api, qc, org, "a", { me: { id: "u" } }));
  const clientId = crypto.randomUUID();
  try {
    const attempt = observer.mutate({ body: "delayed", threadId: "topic", clientId }).catch(() => {});
    expect(hasPendingConversationSend(qc, org, "a")).toBe(true);
    expect(hasPendingConversationSend(qc, org, "b")).toBe(false);
    await attempt;
    expect(outbox.has(clientId)).toBe(true);
    expect(hasPendingConversationSend(qc, org, "a")).toBe(true);
    expect(hasPendingConversationSend(qc, "another", "a")).toBe(false);
    expect(hasPendingConversationSend(qc, org, "b")).toBe(false);
  } finally {
    outbox.remove(clientId);
    qc.clear();
  }
  expect(hasPendingConversationSend(qc, org, "a")).toBe(false);
});

test("emptying trash drops only returned room histories, even when a stale listing arrives later", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const key = keys.conversations(org);
  const removed = make(1, "trash");
  const kept = make(2, "trash");
  const old = { enabled: true, conversations: [removed, kept] };
  qc.setQueryData(key, old);
  const first = removed.channelId;
  for (const id of [first, kept.channelId]) {
    qc.setQueryData(keys.messages(org, id), ["messages"]);
    qc.setQueryData(keys.olderPages(org, id), ["older"]);
    qc.setQueryData(keys.thread(org, id, "root"), ["replies"]);
    qc.setQueryData(keys.messages("other", id), ["other"]);
  }
  let finish = () => {};
  const read = qc
    .fetchQuery({
      queryKey: key,
      queryFn: () =>
        new Promise<typeof old>((resolve) => {
          finish = () => resolve(old);
        }),
    })
    .catch(() => null);
  dropAgentConversations(qc, org, [first]);
  finish();
  await read;
  expect(qc.getQueryData(key)).toEqual({ enabled: true, conversations: [kept] });
  for (const k of [keys.messages(org, first), keys.olderPages(org, first), keys.thread(org, first, "root")]) {
    expect(qc.getQueryData(k)).toBeUndefined();
  }
  expect(qc.getQueryData(keys.messages("other", first))).toEqual(["other"]);
  expect(qc.getQueryData(keys.messages(org, kept.channelId))).toEqual(["messages"]);
  qc.clear();
});
