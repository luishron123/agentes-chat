import { Component, type ReactNode, type RefObject } from "react";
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

interface HistoryProps {
  list: RefObject<HTMLElement | null>;
  pinned: RefObject<boolean>;
  page: readonly unknown[];
  from: number;
  children: ReactNode;
}

/**
 * React may spend many frames preparing older rows in a transition. Sample the old DOM just before it changes,
 * after any intervening user scroll. A layout effect on its own can only see the new DOM.
 */
export class HoldHistory extends Component<HistoryProps, unknown, ReadingPoint[]> {
  getSnapshotBeforeUpdate(prev: HistoryProps) {
    const { list, page, from, pinned } = this.props;
    return list.current && !pinned.current && (page !== prev.page || from < prev.from)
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
