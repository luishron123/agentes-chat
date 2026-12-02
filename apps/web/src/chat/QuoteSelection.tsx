import { cleanQuoteText } from "@agenteschat/client/lib/quotes";
import { Button } from "@agenteschat/ui";
import { createContext, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { FrameSelection } from "@/components/artifacts/HtmlFrame";

/**
 * Words that may be quoted: a saved message's body (`TimelineMessage`), or an interactive panel it carries
 * (`LiveBlockCard`, which also names itself with `QUOTE_SOURCE`).
 */
export const QUOTABLE = "msg-quotable";
/** On a quotable panel: its name, said after the author's ("Ana · Simulador de preço"). */
export const QUOTE_SOURCE = "data-quote-source";
/**
 * Whether what is drawn here is a saved message's, whose words "Citar" may take: `TimelineMessage` says so around the
 * files and panels it carries (never one on its way, nor where the conversation is read only).
 */
export const QuotableHere = createContext(false);
/**
 * On what holds quotable words outside a conversation's messages (a panel open beside it): the id its words quote as
 * from, where no message names them. `quotableSelection` takes it as the root it reads, as a conversation's own.
 */
export const QUOTE_ROOT = "data-quote-root";
const ROOTS = `.shell__main--chat, [${QUOTE_ROOT}]`;
/** Room kept between the bar and the selection, and from the window's edges. */
const GAP = 8;
/** Where a selection is the person's own typing, not words to quote: a panel's fields. */
const FIELDS = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

export interface QuotableSelection {
  messageId: string;
  text: string;
  /** The panel it was taken from, by its name. */
  source?: string;
  rect: { left: number; top: number; right: number; bottom: number };
}

const elementOf = (node: Node | null) => (node instanceof Element ? node : (node?.parentElement ?? null));
const bodyOf = (node: Node | null) => elementOf(node)?.closest(`.${QUOTABLE}`) ?? null;

/**
 * Whether the person can select `node`'s words: none under `user-select: none` (a message's name, time, reactions,
 * thread line, a hidden label) nor under `display: none`. The nearest element that sets `user-select` decides it.
 */
function selectable(node: Node): boolean {
  let decided = false;
  for (let el = elementOf(node); el; el = el.parentElement) {
    const style = window.getComputedStyle(el);
    if (style.display === "none") return false;
    if (decided) continue;
    const select =
      style.getPropertyValue("user-select") || style.getPropertyValue("-webkit-user-select") || style.userSelect;
    if (select === "none") return false;
    if (select && select !== "auto") decided = true;
  }
  return true;
}

/**
 * The words in `range` the person can select, as a selection reads them: a range's own text ignores CSS, so it holds
 * the names and times a triple click passes over (they are `user-select: none`) and the selection never takes.
 */
function selectableText(range: Range): string {
  const root = range.commonAncestorContainer;
  const nodes: Text[] = [];
  if (root instanceof Text) nodes.push(root);
  else {
    // From where the range starts, never from the conversation's top; stopped at the first text past its end.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const start = range.startContainer;
    if (start instanceof Text) nodes.push(start);
    walker.currentNode = start;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (range.intersectsNode(n)) nodes.push(n as Text);
      else if (nodes.length > 0 || range.comparePoint(n, 0) > 0) break;
    }
  }
  let text = "";
  for (const node of nodes) {
    if (!selectable(node)) continue;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.data.length;
    text += node.data.slice(from, to);
  }
  return text;
}

/**
 * The selected range held to one body: as it is when both its ends are in the same one; cut at the body's edge when
 * one end is past it with no words the person can select between (a paragraph taken with a triple click, its end put
 * at the start of what comes after: the next message, the composer; the message's name and time, which take no
 * selection, between). Null when it holds words of two bodies, or of none.
 */
function rangeInOneBody(range: Range): { body: Element; range: Range; trim?: (text: string) => string } | null {
  const first = bodyOf(range.startContainer);
  const last = bodyOf(range.endContainer);
  if (first && first === last) return { body: first, range };
  const body = first ?? last;
  if (!body) return null;
  const past = range.cloneRange();
  const held = range.cloneRange();
  if (body === first) {
    past.setStart(body, body.childNodes.length);
    held.setEnd(body, body.childNodes.length);
  } else {
    past.setEnd(body, 0);
    held.setStart(body, 0);
  }
  if (cleanQuoteText(selectableText(past))) return null;
  // A browser whose selection still reads the words it can't select (as a range does) gets them taken off its end.
  const skipped = past.toString();
  const trim = (text: string) => {
    if (!skipped) return text;
    if (body === first) return text.endsWith(skipped) ? text.slice(0, -skipped.length) : text;
    return text.startsWith(skipped) ? text.slice(skipped.length) : text;
  };
  return { body, range: held, trim };
}

/**
 * The text selected now, when it may be quoted from the conversation whose root is `root`: inside one message's words
 * or one panel of it (never across two messages, a name or a card; an end just past it, with no words the person
 * can select between, counts as its edge) and in this conversation, not in one nested in it (a thread's panel inside its
 * channel). Null otherwise, when nothing but spaces is selected, or when it is in a field (what a panel's text box
 * holds is the person's, and its own selection keeps the field's keys).
 */
export function quotableSelection(root: HTMLElement | null): QuotableSelection | null {
  if (!root || typeof window.getSelection !== "function") return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const held = rangeInOneBody(selection.getRangeAt(0));
  if (!held) return null;
  const { body, range, trim } = held;
  if (body.closest(ROOTS) !== root) return null;
  const focused = document.activeElement;
  if (focused?.matches(FIELDS) && body.contains(focused)) return null;
  if (elementOf(range.startContainer)?.closest(FIELDS) || elementOf(range.endContainer)?.closest(FIELDS)) return null;
  const messageId = body.closest("[data-message-id]")?.getAttribute("data-message-id") ?? root.getAttribute(QUOTE_ROOT);
  if (!messageId) return null;
  // The selection's own words keep its line breaks (a range's run paragraphs together); past the body it has none.
  const read = selection.toString();
  const text = cleanQuoteText(trim ? trim(read) : read);
  if (!text) return null;
  const source = body.getAttribute(QUOTE_SOURCE)?.trim() || undefined;
  const box = range.getBoundingClientRect();
  return { messageId, text, source, rect: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } };
}

/**
 * "Citar" in a small glass bar over text selected in a message of this conversation: pressed, the passage goes to
 * `onQuote` and the selection goes. Shown once the selection is made (the mouse let go, or a keyboard selection);
 * gone with Esc, a press elsewhere, an empty selection, a scroll or a resize.
 */
export function QuoteSelectionBar({
  root,
  enabled,
  onQuote,
}: {
  /** The conversation's own root (`.shell__main--chat`), or a panel's beside it (`QUOTE_ROOT`). */
  root: RefObject<HTMLElement | null>;
  /** Off where this conversation takes no message (read only, locked, adjusting a range). */
  enabled: boolean;
  onQuote: (quote: { messageId: string; text: string; source?: string }) => void;
}) {
  const [shown, setShown] = useState<QuotableSelection | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const showing = useRef(false);
  showing.current = Boolean(shown);

  useEffect(() => {
    if (!enabled) {
      setShown(null);
      return;
    }
    let pressing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => setShown(quotableSelection(root.current));
    const inBar = (target: EventTarget | null) => target instanceof Node && Boolean(bar.current?.contains(target));
    const onDown = (e: MouseEvent) => {
      if (inBar(e.target)) return;
      // Only the main button drags a selection: a right click opens a menu, and its mouseup may never reach the page.
      pressing = e.button === 0;
      setShown(null);
    };
    // A press that never ends here (let go outside the window, a drag, a menu): keyboard selections count again.
    const release = () => {
      pressing = false;
    };
    // Read after the browser settles the selection a click or a double click makes.
    const onUp = (e: MouseEvent) => {
      pressing = false;
      if (inBar(e.target)) return;
      clearTimeout(timer);
      timer = setTimeout(look, 0);
    };
    // A keyboard selection (Shift and the arrows), or the selection gone: never mid-drag, where it would follow the mouse.
    const onSelection = () => {
      if (!pressing) look();
    };
    const hide = () => {
      if (showing.current) setShown(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !showing.current) return;
      // Esc here is the bar's alone: not a panel's close nor the composer's stop.
      e.preventDefault();
      setShown(null);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("contextmenu", release, true);
    document.addEventListener("dragend", release, true);
    window.addEventListener("blur", release);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("contextmenu", release, true);
      document.removeEventListener("dragend", release, true);
      window.removeEventListener("blur", release);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [enabled, root]);

  if (!shown) return null;
  return (
    <QuoteBar
      barRef={bar}
      rect={shown.rect}
      onQuote={() => {
        const { messageId, text, source } = shown;
        setShown(null);
        window.getSelection()?.removeAllRanges();
        onQuote({ messageId, text, source });
      }}
    />
  );
}

/**
 * The glass bar with "Citar", centred over the words at `rect` (on screen), under them when the window has no room
 * above, inside the window's edges (words taller than the window keep the bar on screen, at its nearest edge).
 */
export function QuoteBar({
  rect,
  onQuote,
  barRef,
}: {
  rect: QuotableSelection["rect"];
  onQuote: () => void;
  barRef?: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const own = useRef<HTMLDivElement>(null);
  const bar = barRef ?? own;
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const { width, height } = { width: el.offsetWidth, height: el.offsetHeight };
    const middle = (rect.left + rect.right) / 2;
    const left = Math.max(GAP, Math.min(middle - width / 2, window.innerWidth - GAP - width));
    const over = rect.top - GAP - height;
    const top = over >= GAP ? over : rect.bottom + GAP;
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - GAP - height))}px`;
  }, [rect, bar]);
  return createPortal(
    <div
      ref={bar}
      className="ac-glass quote-bar"
      role="toolbar"
      aria-label={t("textQuotes.toolbar")}
      // Esc goes to the bar before any panel (`useEscClose`).
      data-esc-layer=""
      // Keeps the selection while the button is pressed.
      onMouseDown={(e) => e.preventDefault()}
    >
      <Button variant="ghost" size="sm" icon="quote" onClick={onQuote}>
        {t("textQuotes.quote")}
      </Button>
    </div>,
    document.body,
  );
}

/**
 * "Citar" over words selected in a page in a frame (`HtmlFrame`'s `onSelection`), which keeps its own selection and
 * keys: shown while the page says words are selected; gone with Esc (here or in the page), a press outside the page,
 * a scroll or a resize. Pressed, the words go to `onQuote` and the page drops its selection.
 */
export function FrameQuoteBar({
  selection,
  onQuote,
  onDismiss,
}: {
  selection: FrameSelection | null;
  onQuote: (text: string) => void;
  onDismiss: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const shown = Boolean(selection);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!shown) return;
    const hide = () => dismiss.current();
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Node && bar.current?.contains(e.target))) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc here is the bar's alone: not the open page's close.
      e.preventDefault();
      hide();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [shown]);
  if (!selection) return null;
  return (
    <QuoteBar
      barRef={bar}
      rect={selection.rect}
      onQuote={() => {
        selection.clear();
        onQuote(selection.text);
      }}
    />
  );
}
