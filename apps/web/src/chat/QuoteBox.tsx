import { Button, CloseButton, Icon } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

/** A passage past this many characters, or of more than two lines, starts folded to its first lines. */
const FOLD_CHARS = 140;

/** Whether `text` reads longer than the folded box shows. */
export const foldsQuote = (text: string) => text.length > FOLD_CHARS || text.split("\n").length > 2;

/**
 * A quoted passage ("Citar") as a compact box: its first two lines, cut with "…" (layout.css `.quote-box`), and a
 * toggle that shows all of it and folds it again. The words are all in the page, folded or not: a selection, a copy
 * or a screen reader gets the whole passage. `onRemove`: the composer's ×, which takes it out of the draft.
 */
export function QuoteBox({
  children,
  long,
  onRemove,
  composer,
}: {
  children: ReactNode;
  long: boolean;
  onRemove?: () => void;
  composer?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const text = <span className="quote-box__text">{children}</span>;
  const toggle = long && (
    <Button variant="link" className="quote-box__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
      {open ? t("channel.quoteFold") : t("channel.quoteUnfold")}
    </Button>
  );
  const folded = long && !open ? "" : undefined;
  if (!composer)
    return (
      <blockquote className="quote-box" data-folded={folded}>
        {text}
        {toggle}
      </blockquote>
    );
  // In the composer: the quote bar's row (`.composer-quote`'s look), its icon on the first line by `.ac-iconline`, and
  // the kit's one close at the end, out of that line so the row centres it.
  return (
    <blockquote className="quote-box quote-box--composer" data-folded={folded}>
      <span className="quote-box__line ac-iconline">
        <Icon name="quote" size={14} />
        <span className="quote-box__body">
          {text}
          {toggle}
        </span>
      </span>
      {onRemove && <CloseButton className="quote-box__remove" label={t("channel.quoteRemove")} onClick={onRemove} />}
    </blockquote>
  );
}
