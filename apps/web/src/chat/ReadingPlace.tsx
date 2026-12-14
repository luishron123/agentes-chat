import { OPEN_LAYER } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Component, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useOpenConversation } from "@/hooks/useOpenConversation";
import { queryVisible } from "@/lib/activity-dom";
import type { AgentPanelPlace, FilePanelPlace, ThreadPanel } from "@/lib/open-param";
import { listMover } from "./anchor";

export interface ReadingPoint {
  id: string;
  offset: number;
}

const rowsOf = (list: HTMLElement) => list.querySelectorAll<HTMLElement>(".ac-msg[data-message-id]");

/** One stable row and its neighbours. Binary search avoids laying out the whole backlog on each prepend. */
export function visiblePoints(list: HTMLElement): ReadingPoint[] {
  const rows = rowsOf(list);
  const top = list.getBoundingClientRect().top;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((rows[mid]?.getBoundingClientRect().bottom ?? top) <= top) lo = mid + 1;
    else hi = mid;
  }
  const result: ReadingPoint[] = [];
  for (const index of [lo, lo + 1, lo - 1]) {
    const row = rows[index];
    if (!row?.dataset.messageId) continue;
    const box = row.getBoundingClientRect();
    if (box.height > 0 && box.bottom > top && (box.top <= top || box.top < top + list.clientHeight))
      result.push({ id: row.dataset.messageId, offset: box.top - top });
  }
  return result;
}

function findRow(rows: NodeListOf<HTMLElement>, id: string) {
  for (const item of rows) if (item.dataset.messageId === id) return item;
  return undefined;
}

/** The browser might have covered all, some or none of the displacement already. Move by the residual only. */
function alignPoint(list: HTMLElement, row: HTMLElement, point: ReadingPoint) {
  const residual = row.getBoundingClientRect().top - list.getBoundingClientRect().top - point.offset;
  if (Math.abs(residual) > 0.5) listMover(list).by(residual);
}

export function restorePoints(list: HTMLElement, points: readonly ReadingPoint[]): boolean {
  if (!points.length) return false;
  const rows = rowsOf(list);
  for (const point of points) {
    const row = findRow(rows, point.id);
    if (!row) continue;
    alignPoint(list, row, point);
    return true;
  }
  return false;
}

/**
 * A deep return first lays out skipped neighbours at 56px. The first animation callback still sees
 * those estimates: content-visibility draws the real rows AFTER it. Allow the target to anchor from
 * the start, check again across a paint, then let the list's existing resize observer report any
 * further changes. No polling. A gesture or a different destination releases the row immediately.
 */
export function landAtPoint(list: HTMLElement, point: ReadingPoint) {
  let row = findRow(rowsOf(list), point.id);
  if (!row) return;
  let released = false;
  const align = () => {
    if (released || !list.isConnected) return;
    if (!row || !list.contains(row)) {
      if (row) delete row.dataset.readingAnchor;
      row = findRow(rowsOf(list), point.id);
    }
    if (!row) return;
    if (row.dataset.readingAnchor === undefined) row.dataset.readingAnchor = "";
    alignPoint(list, row, point);
  };
  align();
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(align);
  });
  return {
    align,
    release() {
      released = true;
      cancelAnimationFrame(frame);
      if (row) delete row.dataset.readingAnchor;
    },
  };
}

interface HistoryProps {
  list: RefObject<HTMLElement | null>;
  pinned: RefObject<boolean>;
  page: readonly unknown[];
  full: boolean;
  children: ReactNode;
}

/**
 * React may spend many frames preparing older rows in a transition. Sample the old DOM just before it changes,
 * after any intervening user scroll. A layout effect on its own can only see the new DOM.
 */
export class HoldHistory extends Component<HistoryProps, unknown, ReadingPoint[]> {
  getSnapshotBeforeUpdate(prev: HistoryProps) {
    const { list, page, full, pinned } = this.props;
    return list.current && !pinned.current && (page !== prev.page || full !== prev.full)
      ? visiblePoints(list.current)
      : [];
  }
  componentDidUpdate(_prev: HistoryProps, _state: unknown, points?: ReadingPoint[]) {
    const list = this.props.list.current;
    if (list && points?.length && !this.props.pinned.current) restorePoints(list, points);
  }
  render() {
    return this.props.children;
  }
}

export interface Dock {
  thread: ThreadPanel | null;
  agent: AgentPanelPlace | null;
  file: FilePanelPlace | null;
}
interface Place extends Dock {
  point?: ReadingPoint;
  lastKey?: string;
}

/** Session cache only. No message body, draft, file content or signed URL. */
export function useReadingPlace(input: {
  user: string;
  org: string;
  channel: string;
  topic?: string;
  allowed: boolean;
  directed: boolean;
  dock: Dock;
}) {
  const { user, org, channel, topic, allowed, directed, dock } = input;
  const qc = useQueryClient();
  const router = useRouter();
  const [path] = useState(() => router.state.location.pathname);
  const [key] = useState(() => ["org", org, "reading-place", user, channel, topic ?? ""]);
  const [saved] = useState(() => (allowed && !directed ? qc.getQueryData<Place>(key) : undefined));
  // An Activity may hide and show this component several times without remounting it.
  // Keep its last real departure separate from the initial position used to open the page.
  const latest = useRef(saved);
  const current = useRef({ allowed, directed, dock });
  useLayoutEffect(() => {
    // Search params change before the old Activity disappears. Do not replace this
    // conversation's dock with the one from the next URL during that transition.
    if (allowed && router.state.location.pathname !== path) return;
    current.current = { allowed, directed, dock };
    if (!allowed || directed) latest.current = undefined;
    if (!allowed) qc.removeQueries({ queryKey: key, exact: true });
  });
  const open = useOpenConversation();
  useEffect(() => {
    if (!allowed || topic) return;
    const pair = ["org", org, "reading-pair", user];
    const previous = qc.getQueryData<string[]>(pair) ?? [];
    if (previous[0] !== channel) qc.setQueryData(pair, [channel, ...previous.filter((c) => c !== channel).slice(0, 1)]);
    const swap = (e: KeyboardEvent) => {
      if (
        !e.altKey ||
        !e.shiftKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.code !== "KeyJ" ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing
      )
        return;
      if (queryVisible(OPEN_LAYER)) return;
      const [active, other] = qc.getQueryData<string[]>(pair) ?? [];
      if (active !== channel || !other) return;
      e.preventDefault();
      open({ channelId: other });
    };
    window.addEventListener("keydown", swap);
    return () => window.removeEventListener("keydown", swap);
  }, [qc, org, user, channel, topic, allowed, open]);
  return {
    saved,
    latest,
    snapshot(list: HTMLElement, atEnd: boolean, lastKey?: string) {
      const now = current.current;
      if (!now.allowed || now.directed || list.clientHeight === 0) return;
      const point = atEnd ? undefined : visiblePoints(list)[0];
      if (!atEnd && !point) return;
      const place: Place = {
        ...now.dock,
        thread: now.dock.thread ? { id: now.dock.thread.id, reply: false } : null,
        ...(point ? { point, lastKey } : {}),
      };
      // Publish only after the old view actually leaves. A pending transition may
      // be interrupted and must never reopen the dock on the next route.
      return () => {
        if (current.current.allowed && !current.current.directed) latest.current = qc.setQueryData<Place>(key, place);
      };
    },
  };
}
