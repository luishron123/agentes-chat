import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/** A thread panel's narrowest width, and how much of the conversation it always leaves beside it. */
export const THREAD_MIN = 360;
export const THREAD_ROOM = 200;
/** The panel's gap from the window's right edge (`.thread-panel` in threads.css). */
const GAP = 10;
/** An arrow key's step. */
const STEP = 16;
/** The custom properties the widths go in (threads.css and expanded.css read them, the defaults standing without). */
const VAR = { thread: "--thread-panel-w", wide: "--thread-panel-wide-w" } as const;
type Mode = keyof typeof VAR;

/** The widest a panel goes now: the conversation's first `THREAD_ROOM` px stay in sight, right of the sidebar. */
export function threadMax() {
  const start = document.querySelector(".sidebar")?.getBoundingClientRect().right ?? 0;
  return Math.max(THREAD_MIN, Math.round(window.innerWidth - GAP - Math.max(0, start) - THREAD_ROOM));
}
export const clampThread = (width: number) => Math.round(Math.min(threadMax(), Math.max(THREAD_MIN, width)));

const readWidth = (raw: string | null) => {
  const n = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};
/** Sets a width on the page (`<html>`: the panel's own inline style would take it off the geometry guard), or drops it. */
function showWidth(mode: Mode, width: number | null) {
  const root = document.documentElement.style;
  if (width === null) root.removeProperty(VAR[mode]);
  else root.setProperty(VAR[mode], `${width}px`);
}
/**
 * Marks the page while a drag goes on (threads.css): frames let the pointer through, so one crossed on the way (an
 * agent's page open large in the thread) doesn't take its moves and its release and leave the drag stuck.
 */
function markResizing(on: boolean) {
  if (on) document.documentElement.dataset.threadResizing = "";
  else delete document.documentElement.dataset.threadResizing;
}
/** The panel a handle sizes, and its width on screen now. */
const panelOf = (grip: HTMLElement | null) => grip?.closest<HTMLElement>(".thread-panel") ?? null;
const widthOf = (grip: HTMLElement | null) => Math.round(panelOf(grip)?.getBoundingClientRect().width ?? THREAD_MIN);

/**
 * The handle on a thread panel's left edge (`SidePanel`'s `resizable`), as the docked conversation's (`TalkGrip`, ADR
 * 0199): dragged, the panel takes that width as it moves; ←/→ change it a step, Home and End go to the narrowest and
 * the widest, a double click gives back the default. Two widths, each the person's, kept per person and workspace in
 * this browser: the thread's, and the one while something is open large in it (`ExpandedInChat`, wider by default), so
 * a document widened to read doesn't leave every thread that wide, and closing it gives back the thread's own width.
 * Computer only: under 861px the panel is the whole screen, and a finger has no edge to find (threads.css).
 */
export function ThreadGrip() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const keys = {
    thread: `${STORAGE_KEYS.threadWidth}.${me.user.id}.${org.id}`,
    wide: `${STORAGE_KEYS.threadWideWidth}.${me.user.id}.${org.id}`,
  };
  const [saved, setSaved] = useState(() => ({
    thread: readWidth(storage.get(keys.thread)),
    wide: readWidth(storage.get(keys.wide)),
  }));
  const [shown, setShown] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; from: number; to: number; mode: Mode } | null>(null);
  const frame = useRef(0);
  // Which width the panel shows now: the wide one while a panel, a file or a page is open large in it.
  const modeNow = (): Mode => (panelOf(ref.current)?.querySelector(".chat-expanded") ? "wide" : "thread");
  const now = () => widthOf(ref.current);

  // The person's widths before the first paint (no jump from the default), within what the window allows now and again
  // as it resizes; the defaults once the panel goes.
  useLayoutEffect(() => {
    const apply = () => {
      if (drag.current) return;
      for (const mode of ["thread", "wide"] as const) {
        const width = saved[mode];
        showWidth(mode, width === null ? null : clampThread(width));
      }
      setShown(widthOf(ref.current));
    };
    apply();
    window.addEventListener("resize", apply);
    return () => {
      window.removeEventListener("resize", apply);
      cancelAnimationFrame(frame.current);
      if (drag.current) markResizing(false);
      // The panel's ghost playing its exit (`leaveAnimated`) keeps the width it closed at.
      for (const ghost of document.querySelectorAll<HTMLElement>(".thread-panel[data-leaving]"))
        ghost.style.width = `${ghost.getBoundingClientRect().width}px`;
      showWidth("thread", null);
      showWidth("wide", null);
    };
  }, [saved]);

  const save = (mode: Mode, width: number | null) => {
    if (width === null) storage.remove(keys[mode]);
    else storage.set(keys[mode], String(width));
    setSaved((s) => ({ ...s, [mode]: width }));
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const from = now();
    drag.current = { pointer: e.pointerId, x: e.clientX, from, to: from, mode: modeNow() };
    e.currentTarget.dataset.active = "";
    markResizing(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    // The handle is the panel's left edge: leftwards widens it.
    const to = clampThread(d.from + d.x - e.clientX);
    if (to === d.to) return;
    d.to = to;
    e.currentTarget.setAttribute("aria-valuenow", String(to));
    // One layout a frame, however fast the pointer reports.
    cancelAnimationFrame(frame.current);
    const mode = d.mode;
    frame.current = requestAnimationFrame(() => showWidth(mode, to));
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    delete e.currentTarget.dataset.active;
    markResizing(false);
    cancelAnimationFrame(frame.current);
    if (d.to === d.from) return;
    showWidth(d.mode, d.to);
    save(d.mode, d.to);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next =
      e.key === "ArrowLeft"
        ? now() + STEP
        : e.key === "ArrowRight"
          ? now() - STEP
          : e.key === "Home"
            ? THREAD_MIN
            : e.key === "End"
              ? threadMax()
              : null;
    if (next === null) return;
    e.preventDefault();
    const mode = modeNow();
    const width = clampThread(next);
    showWidth(mode, width);
    e.currentTarget.setAttribute("aria-valuenow", String(width));
    save(mode, width);
  };
  const onDoubleClick = () => {
    const mode = modeNow();
    showWidth(mode, null);
    save(mode, null);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator that moves is a control with a value, which `hr` is not.
    <div
      ref={ref}
      className="thread-grip"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("threads.side.resize")}
      aria-valuenow={shown ?? THREAD_MIN}
      aria-valuemin={THREAD_MIN}
      title={t("threads.side.resizeHint")}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    />
  );
}
