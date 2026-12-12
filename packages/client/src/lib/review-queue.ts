import type { Issue, Mission, ReviewItem, WaitingItem, WorkingRun } from "../api/types";

export const REVIEW_FILTERS = ["needsMe", "ready", "working"] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];
export type ReviewDestination =
  | { kind: "notice"; item: WaitingItem }
  | { kind: "issue"; number: number }
  | { kind: "chat"; channelId: string; threadId?: string | null; messageId?: string | null };

export interface ReviewRow {
  id: string;
  group: ReviewFilter;
  title: string;
  agentId: string | null;
  at: string;
  to: ReviewDestination;
  sources: string[];
  original?: ReviewDestination;
}

export function reviewQueue(input: {
  user: string;
  waiting: readonly WaitingItem[];
  missions: readonly Mission[];
  issues: readonly Issue[];
  marked: readonly ReviewItem[];
  working: readonly WorkingRun[];
}) {
  const rows = new Map<string, ReviewRow>();
  const ties = new Map<string, string>();
  const add = (next: ReviewRow, anchors: (string | null | undefined)[] = []) => {
    const alias = anchors.find((a) => a && ties.has(a));
    const id = (alias && ties.get(alias)) || next.id;
    for (const a of anchors) if (a) ties.set(a, id);
    const prev = rows.get(id);
    const best =
      !prev ||
      REVIEW_FILTERS.indexOf(next.group) < REVIEW_FILTERS.indexOf(prev.group) ||
      (next.group === prev.group && next.at > prev.at)
        ? next
        : prev;
    const sources = Array.from(new Set([...(prev?.sources ?? []), ...next.sources]));
    const original = best.original ?? prev?.original ?? next.original;
    rows.set(id, { ...best, id, sources, ...(original ? { original } : {}) });
  };
  for (const m of input.missions) {
    if (!m.canAct || m.status === "done" || m.status === "canceled") continue;
    const ready = m.pending.reviews || m.pending.deliveries || m.status === "awaiting_close";
    const need = m.pending.decisions || m.pending.commands || m.pending.joinRequests || m.openQuestion;
    if (!ready && !need) continue;
    add(
      {
        id: `mission:${m.id}`,
        group: need ? "needsMe" : "ready",
        title: m.openQuestion || m.title,
        agentId: m.agentId,
        at: m.startedAt ?? m.createdAt,
        sources: [],
        to: { kind: "chat", channelId: m.channelId, threadId: m.threadId },
      },
      [m.id],
    );
  }
  for (const item of input.waiting) {
    if (!["agent_question", "approval", "change_request", "dashboard_proposal", "proposal_waiting"].includes(item.kind))
      continue;
    const s = item.source;
    add(
      {
        id: `notice:${item.id}`,
        group: "needsMe",
        title: item.question,
        agentId: item.asker?.type === "agent" ? item.asker.id : (s.agentId ?? null),
        at: item.since,
        sources: [],
        to: { kind: "notice", item },
      },
      [s.missionId, s.issueId, s.messageId, s.approvalId],
    );
  }
  for (const issue of input.issues) {
    if (issue.status !== "in_review") continue;
    const mine = (a: { type: string; id: string }) => a.type === "person" && a.id === input.user;
    if (!mine(issue.createdBy) && !issue.assignees.some(mine)) continue;
    add(
      {
        id: `issue:${issue.id}`,
        group: "ready",
        title: issue.title,
        agentId: issue.assignees.find((a) => a.type === "agent")?.id ?? null,
        at: issue.updatedAt,
        sources: [],
        to: { kind: "issue", number: issue.number },
      },
      [issue.id, issue.source.type === "message" ? issue.source.messageId : null],
    );
  }
  for (const item of input.marked) {
    const { channelId, threadId, messageId, sourceId, agentId, runId, fileId } = item;
    const id = fileId ? [channelId, threadId, fileId].join("/") : (runId ?? messageId);
    add(
      {
        id: `mark:${id}`,
        group: item.working ? "working" : "ready",
        title: item.text,
        agentId,
        at: item.at,
        sources: [sourceId],
        to: { kind: "chat", channelId, threadId, messageId },
        ...(sourceId !== messageId
          ? { original: { kind: "chat" as const, channelId, threadId: item.sourceThreadId, messageId: sourceId } }
          : {}),
      },
      [sourceId, messageId, runId],
    );
  }
  for (const run of input.working) {
    if (run.status !== "running" && run.status !== "queued") continue;
    add(
      {
        id: `run:${run.runId}`,
        group: "working",
        agentId: run.agentId,
        title: run.work?.title || run.label || "",
        at: run.startedAt ?? run.createdAt,
        sources: [],
        to: { kind: "chat", channelId: run.channelId, threadId: run.threadId, messageId: run.anchorMessageId },
      },
      [run.runId, run.anchorMessageId, ...(run.pendingMessageIds ?? [])],
    );
  }
  const list = Array.from(rows.values()).sort((a, b) => b.at.localeCompare(a.at));
  return { list, count: list.filter((r) => r.group !== "working").length };
}
