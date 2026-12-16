import type { TFunction } from "i18next";
import type { AgentConversation } from "../api/types";

export const roomName = (t: TFunction, room?: Pick<AgentConversation, "number" | "title">) =>
  room ? room.title || t("conversation.defaultName", { number: room.number }) : t("conversation.main");

/** Keep the selection in view without moving the row just clicked. */
export function recentConversations(rooms: readonly AgentConversation[], count: number, selected?: string) {
  const active = rooms
    .filter((c) => c.state === "active")
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || b.number - a.number);
  if (count <= 0) return [];
  const recent = active.slice(0, count);
  if (selected && recent.length === count && !recent.some((c) => c.channelId === selected)) {
    const chosen = active.find((c) => c.channelId === selected);
    if (chosen) recent[count - 1] = chosen;
  }
  return recent;
}

export function roomsByAgent(rooms?: readonly AgentConversation[]) {
  const grouped = new Map<string, AgentConversation[]>();
  for (const room of rooms ?? []) {
    const agent = grouped.get(room.agentId);
    if (agent) agent.push(room);
    else grouped.set(room.agentId, [room]);
  }
  return grouped;
}
