import type { QuoteSource } from "@agenteschat/client/lib/quotes";
import { Button } from "@agenteschat/ui";
import { type CSSProperties, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { withLinkTargets } from "@/chat/quote-links";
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

const elementOf = (node: Node | null) => (node instanceof Element ? node : (node?.parentElement ?? null));
const rowOf = (node: Node | null) => elementOf(node)?.closest<HTMLElement>("[data-message-id]") ?? null;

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

/**
 * The selected words as Citar quotes them (`text`, as the selection reads them): each link in them still opens where it
 * went, as its address or as `[words](address)`, never only the few words a pill or a label shows.
 */
export function quotedWords(text: string): string {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return text;
  const range = selection.getRangeAt(0);
  return withLinkTargets(range, text, rowOf(range.commonAncestorContainer) ?? document).trim();
}

/** What a pill draws out of the line (its icon), which ends a paragraph for a triple click before the pill or after it. */
const PILLS = ".link-pill, .id-ref, .file-ref";

/**
 * After a triple click at `node`, inside `within`: the whole paragraph selected when a pill in it stopped the
 * browser's own at the pill (Chrome and Safari take an icon drawn out of the line for a paragraph's edge).
 */
function wholeParagraph(node: Node, within: HTMLElement) {
  const at = elementOf(node);
  let el = at?.closest("a")?.parentElement ?? at;
  for (; el && within.contains(el) && el !== within; el = el.parentElement) {
    if (window.getComputedStyle(el).display.startsWith("inline")) continue;
    if (!el.querySelector(PILLS)) return;
    window.getSelection()?.selectAllChildren(el);
    return;
  }
}

/**
 * Whether the person can select `node`'s words: none under `display: none` nor `user-select: none` (a message's name,
 * time, reactions, thread line, a hidden label). The nearest element that sets `user-select` decides it.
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
 * the names and times a triple click passes over (they are `user-select: none`), which the selection never takes.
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
 * The selected range held to one message: as it is when both its ends are in the same one; cut at the message's edge
 * when one end is past it with no words the person can select between. A triple click on a message's last paragraph
 * (or its only one) puts its end at the start of what follows: the next message's words or the composer, past the
 * names, times and reactions between, which take no selection. Null when it holds words of two messages, or of none.
 */
function heldInOneMessage(range: Range): { row: HTMLElement; range: Range; trim: (text: string) => string } | null {
  const first = rowOf(range.startContainer);
  const last = rowOf(range.endContainer);
  if (first && first === last) return { row: first, range, trim: (text) => text };
  const row = first ?? last;
  if (!row) return null;
  const past = range.cloneRange();
  const held = range.cloneRange();
  if (row === first) {
    past.setStart(row, row.childNodes.length);
    held.setEnd(row, row.childNodes.length);
  } else {
    past.setEnd(row, 0);
    held.setStart(row, 0);
  }
  if (selectableText(past).trim()) return null;
  // A browser whose selection still reads the words it can't select (as a range does) gets them taken off.
  const skipped = past.toString();
  const trim = (text: string) => {
    if (!skipped) return text;
    if (row === first) return text.endsWith(skipped) ? text.slice(0, -skipped.length) : text;
    return text.startsWith(skipped) ? text.slice(skipped.length) : text;
  };
  return { row, range: held, trim };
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
  const text = withLinkTargets(range, selection.toString(), scope).trim();
  if (!text) return null;
  return { text, source: { kind: "file", artifactId }, ...placeAt(range.getBoundingClientRect()) };
}

/** The words selected inside one message of `scope` (none across messages, in a field or elsewhere). */
function pickedIn(scope: HTMLElement | null): Picked | null {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!scope || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const held = heldInOneMessage(selection.getRangeAt(0));
  if (!held) return null;
  const { row, range, trim } = held;
  const el = elementOf(range.commonAncestorContainer);
  // This conversation's own list: a thread's panel beside it has its own.
  if (!el || row.closest(".channel__messages") !== scope || inTextField(el)) return null;
  const text = withLinkTargets(range, trim(selection.toString()), row).trim();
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
    const onTriple = (e: MouseEvent) => {
      const at = scope.current;
      if (e.detail !== 3 || !(e.target instanceof Node) || !at?.contains(e.target)) return;
      const within = file ? at : rowOf(e.target);
      if (within) wholeParagraph(e.target, within);
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("click", onTriple, true);
    window.addEventListener("scroll", read, true);
    window.addEventListener("resize", read);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("click", onTriple, true);
      window.removeEventListener("scroll", read, true);
      window.removeEventListener("resize", read);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [scope, file, quote]);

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
