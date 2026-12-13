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
    // A task can join two entries already present (a decision on its issue and a bookmark on its
    // original message). Preserve every bookmark and keep all of their ids pointing to the same work.
    const links = [next.id, ...anchors.filter((a): a is string => !!a)];
    const matches = new Set(links.flatMap((a) => ties.get(a) ?? []));
    const id = matches.values().next().value ?? next.id;
    if (matches.size > 1) {
      for (const [key, old] of ties) if (matches.has(old)) ties.set(key, id);
    }
    for (const a of links) ties.set(a, id);
    let best = next;
    const sources = new Set(next.sources);
    let original = next.original;
    for (const old of matches) {
      const prev = rows.get(old);
      if (!prev) continue;
      if (
        REVIEW_FILTERS.indexOf(prev.group) < REVIEW_FILTERS.indexOf(best.group) ||
        (prev.group === best.group && prev.at >= best.at)
      )
        best = prev;
      for (const source of prev.sources) sources.add(source);
      original ??= prev.original;
      if (old !== id) rows.delete(old);
    }
    rows.set(id, { ...best, id, sources: [...sources], ...(original ? { original: best.original ?? original } : {}) });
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
