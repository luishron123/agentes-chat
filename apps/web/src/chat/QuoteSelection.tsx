import { cleanQuoteText, quoteChipText, type TextQuote } from "@agenteschat/client/lib/quotes";
import { Button, Icon } from "@agenteschat/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

/** A message's words that may be quoted (`TimelineMessage` marks a saved message's body with it). */
export const QUOTABLE = "msg-quotable";
/** Room kept between the bar and the selection, and from the window's edges. */
const GAP = 8;

export interface QuotableSelection {
  messageId: string;
  text: string;
  rect: { left: number; top: number; right: number; bottom: number };
}

const bodyOf = (node: Node | null) =>
  (node instanceof Element ? node : (node?.parentElement ?? null))?.closest(`.${QUOTABLE}`) ?? null;

/**
 * The text selected now, when it may be quoted from the conversation whose root is `root`: inside one message's words
 * (both ends in the same body, never across two messages, a name or a card) and in this conversation, not in one
 * nested in it (a thread's panel inside its channel). Null otherwise, or when nothing but spaces is selected.
 */
export function quotableSelection(root: HTMLElement | null): QuotableSelection | null {
  if (!root || typeof window.getSelection !== "function") return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const body = bodyOf(selection.anchorNode);
  if (!body || body !== bodyOf(selection.focusNode)) return null;
  if (body.closest(".shell__main--chat") !== root) return null;
  const messageId = body.closest("[data-message-id]")?.getAttribute("data-message-id");
  if (!messageId) return null;
  const text = cleanQuoteText(selection.toString());
  if (!text) return null;
  const box = selection.getRangeAt(0).getBoundingClientRect();
  return { messageId, text, rect: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } };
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
  /** The conversation's own root (`.shell__main--chat`). */
  root: RefObject<HTMLElement | null>;
  /** Off where this conversation takes no message (read only, locked, adjusting a range). */
  enabled: boolean;
  onQuote: (quote: { messageId: string; text: string }) => void;
}) {
  const { t } = useTranslation();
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

  // Centred over the selection, under it when the window has no room above, inside the window's edges (a selection
  // taller than the window keeps the bar on screen, at its nearest edge).
  useLayoutEffect(() => {
    const el = bar.current;
    if (!shown || !el) return;
    const { width, height } = { width: el.offsetWidth, height: el.offsetHeight };
    const middle = (shown.rect.left + shown.rect.right) / 2;
    const left = Math.max(GAP, Math.min(middle - width / 2, window.innerWidth - GAP - width));
    const over = shown.rect.top - GAP - height;
    const top = over >= GAP ? over : shown.rect.bottom + GAP;
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - GAP - height))}px`;
  }, [shown]);

  if (!shown) return null;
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
      <Button
        variant="ghost"
        size="sm"
        icon="quote"
        onClick={() => {
          const { messageId, text } = shown;
          setShown(null);
          window.getSelection()?.removeAllRanges();
          onQuote({ messageId, text });
        }}
      >
        {t("textQuotes.quote")}
      </Button>
    </div>,
    document.body,
  );
}

/** The passages waiting in the composer, as chips in its pill line: the start of each, all of it on hover, × drops it. */
export function QuoteChips({ quotes, onRemove }: { quotes: readonly TextQuote[]; onRemove: (key: string) => void }) {
  const { t } = useTranslation();
  return (
    <>
      {quotes.map((q) => (
        <span key={q.key} className="ac-composer__pill composer-reply composer-cite" title={q.text} data-quote={q.key}>
          <Icon name="quote" size={14} />
          <span className="ac-composer__pill-text" aria-hidden="true">
            {quoteChipText(q.text)}
          </span>
          {/* Read out whole, with who wrote it (the chip shows only its start). */}
          <span className="ac-visually-hidden">
            {q.authorName
              ? t("textQuotes.chipOf", { name: q.authorName, text: q.text })
              : t("textQuotes.chip", { text: q.text })}
          </span>
          <button
            type="button"
            className="composer-reply__close"
            aria-label={t("textQuotes.remove")}
            onClick={() => onRemove(q.key)}
          >
            <Icon name="close" size={14} />
          </button>
        </span>
      ))}
    </>
  );
}
