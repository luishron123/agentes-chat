import { Button, Icon } from "@agenteschat/ui";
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
  return (
    <blockquote
      className={composer ? "quote-box quote-box--composer" : "quote-box"}
      data-folded={long && !open ? "" : undefined}
    >
      {composer && (
        <span className="quote-box__icon">
          <Icon name="quote" size={14} />
        </span>
      )}
      <span className="quote-box__text">{children}</span>
      {long && (
        <Button variant="link" className="quote-box__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? t("channel.quoteFold") : t("channel.quoteUnfold")}
        </Button>
      )}
      {onRemove && (
        <Button
          variant="ghost"
          size="sm"
          icon="close"
          iconOnly
          className="quote-box__remove"
          aria-label={t("channel.quoteRemove")}
          title={t("channel.quoteRemove")}
          onClick={onRemove}
        />
      )}
    </blockquote>
  );
}
