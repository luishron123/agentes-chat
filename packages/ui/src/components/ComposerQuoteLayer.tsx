import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { QuoteRange } from "../composer-quotes";
import { Icon } from "../icons/Icon";

/** What a laid out text box copies to the hidden twin it is measured with (all that moves a character). */
const COPIED = [
  "boxSizing",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "fontFeatureSettings",
  "fontKerning",
  "fontSizeAdjust",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textIndent",
  "textRendering",
  "tabSize",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "direction",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
] as const;

/** Room left on each side of a chip inside its mark, and its height (fits the box's line). */
const INSET = 2;
const CHIP_H = 20;

interface Place {
  token: string;
  left: number;
  top: number;
  width: number;
}

/**
 * Where each mark is drawn in `field`, from a hidden twin of the box laid out the same way: the same text, styles
 * and width, each mark in a span of its own. Read in the box's own coordinates, before its scroll.
 */
function measure(field: HTMLTextAreaElement, value: string, ranges: readonly QuoteRange[]): Place[] {
  const parent = field.parentElement;
  // A box not laid out (hidden): its chips wait, with no room to show in (the layer is as small as the box).
  if (!parent || !field.clientWidth) return ranges.map((r) => ({ token: r.token, left: 0, top: 0, width: 0 }));
  const style = getComputedStyle(field);
  const twin = document.createElement("div");
  for (const key of COPIED) twin.style[key] = style[key];
  Object.assign(twin.style, {
    position: "absolute",
    visibility: "hidden",
    pointerEvents: "none",
    top: "0",
    left: "0",
    overflow: "hidden",
    height: "auto",
    // The box's width without its scroll bar: its lines wrap there.
    boxSizing: "content-box",
    borderStyle: "solid",
    borderColor: "transparent",
    width: `${Math.max(0, field.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0))}px`,
    borderRightWidth: `${Math.max(0, field.offsetWidth - field.clientWidth - (Number.parseFloat(style.borderLeftWidth) || 0))}px`,
  });
  if (!twin.style.whiteSpace || twin.style.whiteSpace === "normal") twin.style.whiteSpace = "pre-wrap";
  const spans: HTMLSpanElement[] = [];
  let at = 0;
  for (const r of ranges) {
    // The mark's first character (a zero width space) stays with the word before it when the line wraps there: only
    // the rest, which never breaks, is the chip's room.
    twin.append(value.slice(at, r.start + 1));
    const span = document.createElement("span");
    span.textContent = r.token.slice(1);
    twin.append(span);
    spans.push(span);
    at = r.end;
  }
  // The rest, and a last empty line kept as the box keeps it.
  twin.append(`${value.slice(at)}\u200B`);
  parent.append(twin);
  try {
    const origin = twin.getBoundingClientRect();
    return spans.map((span, i) => {
      const token = ranges[i]?.token ?? "";
      // A mark wider than the line (the box narrowed after it was put) is cut by the box's own wrapping: the chip
      // takes its first line, never the lines after it.
      const first = span.getClientRects()[0];
      if (first && first.width > 0) {
        return {
          token,
          left: Math.round(first.left - origin.left - twin.clientLeft) + INSET,
          top: Math.round(first.top - origin.top - twin.clientTop + (first.height - CHIP_H) / 2),
          width: Math.max(0, Math.round(first.width) - INSET * 2),
        };
      }
      return {
        token,
        left: span.offsetLeft + INSET,
        top: span.offsetTop + Math.round((span.offsetHeight - CHIP_H) / 2),
        width: Math.max(0, span.offsetWidth - INSET * 2),
      };
    });
  } finally {
    twin.remove();
  }
}

/**
 * The chips of the passages waiting in the box, over the room each mark takes: the start of the passage, all of it on
 * hover; a click puts the caret right after it, × takes it out. Seen only: a screen reader hears the passages from
 * the box's description, in the draft's order, and the keyboard takes a chip out with Backspace or Delete.
 */
export function ComposerQuoteLayer({
  field,
  value,
  ranges,
  removeLabel,
  onPick,
  onRemove,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  ranges: readonly QuoteRange[];
  removeLabel: string;
  onPick: (token: string) => void;
  onRemove: (token: string) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [tick, setTick] = useState(0);
  const tokens = ranges.map((r) => r.token).join("|");
  // A touch has no hover: a tap on a chip shows all of its passage over the box, until the next tap elsewhere.
  const [shown, setShown] = useState<string | null>(null);
  const touch = useRef(false);
  useEffect(() => {
    if (!shown) return;
    const away = (e: PointerEvent) => {
      const chip = e.target instanceof Element ? e.target.closest("[data-quote]") : null;
      if (chip?.getAttribute("data-quote") !== shown) setShown(null);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [shown]);

  // Laid over the box (its place in the text area, its size), the sheet moved by the box's scroll.
  const follow = () => {
    const el = field.current;
    const box = layer.current;
    if (!el || !box) return;
    // Inside the box's border, where its text and the twin's spans are measured from.
    box.style.left = `${el.offsetLeft + el.clientLeft}px`;
    box.style.top = `${el.offsetTop + el.clientTop}px`;
    box.style.width = `${el.clientWidth}px`;
    box.style.height = `${el.clientHeight}px`;
    if (sheet.current) sheet.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the text, the marks or the box's size change
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    setPlaces(measure(el, value, ranges));
    follow();
  }, [value, tokens, tick]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: set up once per box
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const again = () => setTick((n) => n + 1);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(again);
    observer?.observe(el);
    el.addEventListener("scroll", follow);
    // A web font arriving changes every width.
    void document.fonts?.ready.then(again);
    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", follow);
    };
  }, []);

  const byToken = new Map(ranges.map((r) => [r.token, r.quote]));
  const full = shown ? byToken.get(shown)?.full : undefined;
  return (
    <>
      <div ref={layer} className="ac-composer__quotes" aria-hidden="true">
        <div ref={sheet} className="ac-composer__quotes-sheet">
          {places.map((p) => {
            const quote = byToken.get(p.token);
            if (!quote) return null;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: a pointer's way to the caret; the keyboard is in the box
              <span
                key={p.token}
                className="ac-composer__pill ac-composer__quote"
                style={{ left: p.left, top: p.top, width: p.width }}
                title={quote.full}
                data-quote={p.token}
                onPointerDown={(e) => {
                  touch.current = e.pointerType === "touch" || e.pointerType === "pen";
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (!touch.current) onPick(p.token);
                }}
                onPointerUp={(e) => {
                  if (touch.current && !(e.target instanceof Element && e.target.closest("button")))
                    setShown((now) => (now === p.token ? null : p.token));
                }}
              >
                <Icon name="quote" size={14} />
                <span className="ac-composer__pill-text">{quote.preview}</span>
                <button
                  type="button"
                  tabIndex={-1}
                  className="ac-composer__quote-x"
                  aria-label={removeLabel}
                  title={removeLabel}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(p.token);
                  }}
                >
                  <Icon name="close" size={14} />
                </button>
              </span>
            );
          })}
        </div>
      </div>
      {full !== undefined && <div className="ac-composer__quote-full">{full}</div>}
    </>
  );
}
