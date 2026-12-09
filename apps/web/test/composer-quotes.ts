import { quoteLines } from "@agenteschat/client/lib/quotes";
import { type ComposerQuotes, expandInlineQuotes } from "@agenteschat/ui";

const chipsOf = (box: HTMLTextAreaElement) =>
  Array.from(
    (box.closest(".ac-composer") ?? document).querySelectorAll<HTMLElement>(".ac-composer__quote[data-quote]"),
  );

/** The passages of the chips in `box`'s text ("Citar"), each whole, in the text's order. */
export const quotedIn = (box: HTMLTextAreaElement) => chipsOf(box).map((el) => el.title);

/** The draft in `box` as it goes: the words and each chip's passage as its quote lines, in the text's order. */
export const drafted = (box: HTMLTextAreaElement) => {
  const quotes: ComposerQuotes = Object.fromEntries(
    chipsOf(box).map((el) => [
      el.dataset.quote ?? "",
      { markdown: quoteLines(el.title), preview: el.title, full: el.title, spoken: el.title },
    ]),
  );
  return expandInlineQuotes(box.value, quotes).trim();
};
