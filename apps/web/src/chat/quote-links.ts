import { selectedWords, withPillAddresses } from "./link-pill-copy";

const WEB = /^https?:\/\//i;

/** A destination as a Markdown link's: no parenthesis, space or angle bracket to end it early. */
const destination = (href: string) =>
  href.replace(/[()<>\s]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)));

/**
 * A link's selected `words` as a quote writes them, so the quote still opens it: a whole address pill (or words that
 * are the address) as the bare address, the way the message had it; other words as `[words](address)`. Spaces around
 * the words stay outside the link.
 */
export function quotedLink(words: string, href: string, whole: boolean, pill: boolean): string {
  const core = words.trim();
  const lead = words.slice(0, words.indexOf(core));
  const trail = words.slice(lead.length + core.length);
  if ((pill && whole) || core === href) return `${lead}${href}${trail}`;
  // A label with brackets can't be a Markdown link's: the address follows it.
  if (/[[\]]/.test(core)) return `${lead}${core}: ${href}${trail}`;
  return `${lead}[${core}](${destination(href)})${trail}`;
}

/**
 * `text` (the selection's words, as the browser reads them) with each web link `range` holds, under `root`, written so
 * the quote keeps where it goes: a pill reads a few words of its address and a link its label, never the address.
 */
export function withLinkTargets(range: Range, text: string, root: ParentNode): string {
  const gap = range.cloneRange();
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a.link-pill, a.ac-link")).flatMap((a) => {
    const href = a.getAttribute("href") ?? "";
    if (!WEB.test(href) || !range.intersectsNode(a)) return [];
    const words = selectedWords(a, range);
    if (!words.trim()) return [];
    gap.setEndBefore(a);
    const skip = gap.toString().split(words).length - 1;
    gap.setStartAfter(a);
    gap.setEnd(range.endContainer, range.endOffset);
    const whole = words === a.textContent;
    return [{ text: words, href: quotedLink(words, href, whole, a.classList.contains("link-pill")), skip }];
  });
  return links.length > 0 ? withPillAddresses(text, links) : text;
}
