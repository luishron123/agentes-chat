import type { QuoteSource } from "@agenteschat/client/lib/quotes";
import { Button } from "@agenteschat/ui";
import { type CSSProperties, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { FrameSelection } from "@/components/artifacts/HtmlFrame";
import { matchesNow, TOUCH } from "@/hooks/useMatchMedia";
import { inTextField } from "@/lib/context-menu";
import { typingInField } from "@/lib/keys";
import "./quote-selection.css";

/** How near the window's edges the button's middle may come (half its width, about). */
const EDGE = 64;

interface Picked {
  text: string;
  source: QuoteSource;
  x: number;
  y: number;
  below: boolean;
}

/** On a file a message carries whose words may be quoted (an interactive panel): its id, the quote's source. */
export const QUOTE_FILE = "data-quote-file";

/** On a message's row that holds nobody's words: nothing in it is quoted. */
export const NO_QUOTE = "data-no-quote";

const elementOf = (node: Node | null) => (node instanceof Element ? node : (node?.parentElement ?? null));

/**
 * Where words selected at `el`, in message `messageId`, come from: a panel the message carries (its words are the
 * panel's, not the message's), else the message.
 */
export function quoteSourceAt(el: Element | null, messageId: string): QuoteSource {
  const artifactId = el?.closest(`[${QUOTE_FILE}]`)?.getAttribute(QUOTE_FILE);
  return artifactId ? { kind: "file", artifactId } : { kind: "message", messageId };
}

/** Where the words selected now come from, when they are in message `messageId` (its right click's "Citar"). */
export function selectionSource(messageId: string): QuoteSource {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  const node = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).commonAncestorContainer : null;
  return quoteSourceAt(elementOf(node), messageId);
}

/** Where the button goes for words at `box` (on screen): over them; under them on touch or at the window's top. */
function placeAt(box: { left: number; right: number; top: number; bottom: number }): Omit<Picked, "text" | "source"> {
  // On touch the system's own selection menu sits above the words, and at the window's top there is no room: under them.
  const below = matchesNow(TOUCH) || box.top < EDGE;
  const x = Math.min(Math.max((box.left + box.right) / 2, EDGE), window.innerWidth - EDGE);
  // Words taller than the window: under them would be past its bottom, so the button stays inside it.
  const y = below ? Math.min(box.bottom, window.innerHeight - EDGE) : box.top;
  return { x, y, below };
}

/** The words selected inside `scope`, a file's own (a panel open beside the conversation): quoted from that file. */
function pickedInFile(scope: HTMLElement | null, artifactId: string): Picked | null {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!scope || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!scope.contains(range.startContainer) || !scope.contains(range.endContainer)) return null;
  const el = elementOf(range.commonAncestorContainer);
  if (!el || inTextField(el)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  return { text, source: { kind: "file", artifactId }, ...placeAt(range.getBoundingClientRect()) };
}

/** The words selected inside one message of `scope` (none across messages, in a field or elsewhere). */
function pickedIn(scope: HTMLElement | null): Picked | null {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!scope || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = elementOf(node);
  const row = el?.closest<HTMLElement>("[data-message-id]");
  // This conversation's own list: a thread's panel beside it has its own.
  if (!el || !row || row.closest(".channel__messages") !== scope || inTextField(el) || row.hasAttribute(NO_QUOTE))
    return null;
  const text = selection.toString().trim();
  const messageId = row.dataset.messageId;
  if (!text || !messageId) return null;
  return { text, source: quoteSourceAt(el, messageId), ...placeAt(range.getBoundingClientRect()) };
}

/**
 * "Citar" by words selected in a message of this conversation (`scope`, its `.channel__messages`): a small button over
 * them, and the Q key while they stay selected (outside any field), put them in the composer as a quote. With `file`,
 * `scope` holds that file's words instead (a panel open beside the conversation): any of them, quoted from the file,
 * and Esc drops the selection before it reaches the panel.
 */
export function QuoteSelection({
  scope,
  file,
  onQuote,
}: {
  scope: RefObject<HTMLElement | null>;
  file?: string;
  onQuote: (text: string, source: QuoteSource) => void;
}) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const latest = useRef({ picked, onQuote });
  latest.current = { picked, onQuote };
  const quote = useCallback((now: Picked) => {
    latest.current.onQuote(now.text, now.source);
    window.getSelection()?.removeAllRanges();
    setPicked(null);
  }, []);

  useEffect(() => {
    const read = () => setPicked(file ? pickedInFile(scope.current, file) : pickedIn(scope.current));
    document.addEventListener("selectionchange", read);
    return () => {
      document.removeEventListener("selectionchange", read);
    };
  }, [scope, file]);

  // Attach scroll/resize/keydown listeners ONLY while a selection is active so normal scrolling has zero overhead.
  const hasPicked = picked !== null;
  useEffect(() => {
    if (!hasPicked) return;
    let raf = 0;
    const scheduleRead = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setPicked(file ? pickedInFile(scope.current, file) : pickedIn(scope.current));
      });
    };
    // Before the conversation's own keys (a printable key outside a field goes into the composer).
    const onKey = (e: KeyboardEvent) => {
      const now = latest.current.picked;
      if (!now || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (file && e.key === "Escape") {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        setPicked(null);
        return;
      }
      if (e.key.toLowerCase() !== "q" || typingInField(e.target)) return;
      e.preventDefault();
      quote(now);
    };
    const scrollOpts = { capture: true, passive: true } as const;
    window.addEventListener("scroll", scheduleRead, scrollOpts);
    window.addEventListener("resize", scheduleRead, { passive: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", scheduleRead, scrollOpts);
      window.removeEventListener("resize", scheduleRead);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [hasPicked, scope, file, quote]);

  if (!picked) return null;
  return <QuoteButton at={picked} kbd={!picked.below} onPress={() => quote(picked)} />;
}

/**
 * "Citar" over words selected in a page in a frame (`HtmlFrame`'s `onSelection`), which keeps its own selection and
 * keys: shown while the page says words are selected; gone with Esc (here or in the page), a press outside the page,
 * a scroll or a resize. Pressed, the words go to `onQuote` and the page drops its selection.
 */
export function FrameQuoteSelection({
  selection,
  onQuote,
  onDismiss,
}: {
  selection: FrameSelection | null;
  onQuote: (text: string) => void;
  onDismiss: () => void;
}) {
  const pick = useRef<HTMLDivElement>(null);
  const shown = Boolean(selection);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!shown) return;
    const hide = () => dismiss.current();
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Node && pick.current?.contains(e.target))) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc here is the button's alone: not the open page's close.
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
    <QuoteButton
      at={placeAt(selection.rect)}
      kbd={false}
      pickRef={pick}
      onPress={() => {
        selection.clear();
        onQuote(selection.text);
      }}
    />
  );
}

/** The small glass button with "Citar", at `at` on screen (over the words, or under them). */
function QuoteButton({
  at,
  kbd,
  onPress,
  pickRef,
}: {
  at: Omit<Picked, "text" | "source">;
  kbd: boolean;
  onPress: () => void;
  pickRef?: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  return createPortal(
    <div
      ref={pickRef}
      className="quote-pick ac-glass"
      data-below={at.below ? "" : undefined}
      style={{ left: at.x, top: at.y } as CSSProperties}
    >
      <Button
        size="sm"
        variant="ghost"
        icon="quote"
        kbd={kbd ? ["Q"] : undefined}
        // The selection stays until the click is done.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onPress}
      >
        {t("contextMenu.quote")}
      </Button>
    </div>,
    document.body,
  );
}
