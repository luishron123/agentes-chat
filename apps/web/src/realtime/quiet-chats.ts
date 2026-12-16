import { type AgentConversations, keys, type RealtimeConnection } from "@agenteschat/client";
import type { QueryClient } from "@tanstack/react-query";

// A switch between two drafts need not read both histories on every click. Keep only the existing
// subscription, without running hidden screens, updating read marks or replaying streams into another chat.
const HOLD_MS = 15_000;
const MAX_HIDDEN = 2;
const held = new WeakMap<RealtimeConnection, Map<string, () => void>>();

/** The active screen has already opened its own reference and listener. */
export function takeQuietChat(connection: RealtimeConnection, qc: QueryClient, orgId: string, channelId: string) {
  const release = held.get(connection)?.get(channelId);
  if (!release) return;
  release();
  // The server may have withdrawn its acknowledgement just before this switch.
  if (!connection.isSubscribed(channelId)) {
    void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId] });
    void qc.invalidateQueries({ queryKey: keys.channelThreads(orgId, channelId, "all") });
  }
}

/** Hand off the last screen's close callback. The first hint of change closes it normally, making the next
 * showing read the server. An unconfirmed, interrupted, pending or failed read never gets this shortcut. */
export function holdQuietChat(
  connection: RealtimeConnection,
  qc: QueryClient,
  orgId: string,
  channelId: string,
  agentId: string,
  close: () => void,
) {
  const index = qc.getQueryData<AgentConversations>(keys.conversations(orgId));
  if (!index?.conversations.some((c) => c.agentId === agentId && c.state === "active")) return false;
  const room = index.conversations.find((c) => c.channelId === channelId);
  if (room && (room.agentId !== agentId || room.state !== "active")) return false;
  if (!connection.isSubscribed(channelId) || document.visibilityState === "hidden") return false;
  const latest = qc.getQueryState(keys.messages(orgId, channelId));
  if (latest?.status !== "success" || latest.fetchStatus !== "idle" || latest.isInvalidated) return false;

  const chats = held.get(connection) ?? new Map<string, () => void>();
  if (chats.has(channelId)) return false;
  held.set(connection, chats);
  const release = () => {
    if (chats.get(channelId) !== release) return;
    chats.delete(channelId);
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", release);
    for (const stop of stops) stop();
    close();
  };
  const timer = setTimeout(release, HOLD_MS);
  const stops = [
    connection.subscribe(channelId, (event) => {
      // markChannelRead is echoed on both topics for DMs. It often lands after the next
      // screen is on display. Neither the receipt nor a typing signal changes the history.
      if (event.type !== "channel.read" && event.type !== "user.typing") release();
    }),
    connection.onStatus(release),
    connection.onCatchUp(release),
    connection.onError((_code, id) => {
      if (!id || id === channelId) release();
    }),
    connection.onSubscribed((id) => {
      if (id === channelId) release();
    }),
    connection.onUserEvent((event) => {
      // A visit updates Recents separately. A real delivery has its own channel event
      // and activity signal, even for an oversized message without its body.
      if (event.type === "channel.read" || event.type === "place.visited" || event.type === "thread.read") return;
      if (event.type === "channels.changed" || ("channelId" in event && event.channelId === channelId)) release();
    }),
  ];
  document.addEventListener("visibilitychange", release);
  chats.set(channelId, release);
  // React hides the outgoing screen before the incoming one takes back its listener.
  // In a rotation through three chats the oldest hold is that incoming screen. Evicting
  // it mid-commit would drop its subscription, invalidate its page and start another read.
  if (chats.size > MAX_HIDDEN) {
    queueMicrotask(() => {
      if (chats.size > MAX_HIDDEN) chats.values().next().value?.();
    });
  }
  return true;
}
