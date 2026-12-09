import { Button } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

/** A passage past this many characters, or of more than two lines, starts folded to its first lines. */
const FOLD_CHARS = 140;

/** Whether `text` reads longer than the folded box shows. */
export const foldsQuote = (text: string) => text.length > FOLD_CHARS || text.split("\n").length > 2;

/**
 * A quoted passage ("Citar") as a compact box: its first two lines, cut with "…" (layout.css `.quote-box`), and a
 * toggle that shows all of it and folds it again. The words are all in the page, folded or not: a selection, a copy
 * or a screen reader gets the whole passage.
 */
export function QuoteBox({ children, long }: { children: ReactNode; long: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const text = <span className="quote-box__text">{children}</span>;
  const toggle = long && (
    <Button variant="link" className="quote-box__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
      {open ? t("channel.quoteFold") : t("channel.quoteUnfold")}
    </Button>
  );
  const folded = long && !open ? "" : undefined;
  return (
    <blockquote className="quote-box" data-folded={folded}>
      {text}
      {toggle}
    </blockquote>
  );
}
