/**
 * "Citar": a passage selected in a message or a document goes into the draft as Markdown quote lines at the caret,
 * with the caret on the line under it for the comment, and several accumulate in one draft. Where each passage came
 * from waits beside the draft (`rememberQuote`, per draft key, while the app runs) and goes with the message as
 * `meta.quotes` while its lines are still in the words (`draftQuotes`), so the agent reads each with its source.
 */

/** The most quotes one message carries (the server's limit too). */
export const MAX_QUOTES = 20;
/** The most characters of one quoted passage (the server's limit too). */
export const QUOTE_CHARS = 1000;

export type QuoteSource = { kind: "message"; messageId: string } | { kind: "file"; artifactId: string };

export interface DraftQuote {
  text: string;
  source: QuoteSource;
  /** The web composer: the invisible mark of its chip in the draft's text. */
  mark?: string;
}

/** The passage as quoted: trimmed, one blank line at most between its lines, cut at `QUOTE_CHARS`. */
export function quotePassage(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : text;
}

/** Markdown quote lines: each line after "> ", a blank one as ">". */
export const quoteLines = (passage: string) =>
  passage
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");

/**
 * The draft with the passage quoted at `caret`, on lines of its own (a blank line before it after other words), and
 * the caret at the start of the line under it.
 */
export function insertQuote(draft: string, caret: number, raw: string): { text: string; caret: number } {
  const passage = quotePassage(raw);
  if (!passage) return { text: draft, caret };
  const at = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, at);
  const after = draft.slice(at);
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const head = `${before}${lead}${quoteLines(passage)}\n`;
  // Words right after the caret start the line under the quote; a line break there would leave an empty one.
  return { text: `${head}${after.startsWith("\n") && after.length > 1 ? after.slice(1) : after}`, caret: head.length };
}

/** The remembered quotes whose lines are still in `body`, in the order they appear, at most `MAX_QUOTES`. */
export function quotesIn(body: string, remembered: readonly DraftQuote[]): DraftQuote[] {
  const found = new Map<number, DraftQuote>();
  for (const q of remembered) {
    const at = body.indexOf(quoteLines(q.text));
    if (at >= 0 && !found.has(at)) found.set(at, q);
  }
  return [...found.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, MAX_QUOTES)
    .map(([, q]) => q);
}

const remembered = new Map<string, DraftQuote[]>();

/** Keeps where a passage quoted into the draft `key` came from. */
export function rememberQuote(key: string, text: string, source: QuoteSource) {
  const passage = quotePassage(text);
  if (!passage) return;
  const list = remembered.get(key) ?? [];
  // ponytail: kept for the app's life per draft; a draft quoted and erased hundreds of times keeps only its last 100.
  remembered.set(key, [...list.filter((q) => q.text !== passage), { text: passage, source }].slice(-100));
}

/** The quotes the draft `key`'s words still hold, with their sources. */
export const draftQuotes = (key: string, body: string) => quotesIn(body, remembered.get(key) ?? []);

/** The draft was sent or dropped. */
export const forgetQuotes = (key: string) => {
  remembered.delete(key);
  read.add(key);
  setChips(key, []);
};

/**
 * The web composer's way: each passage is a chip in the draft's own text, where the caret was, as an invisible mark
 * (`inlineQuoteToken`, `@agenteschat/ui`). Here, per draft key, each mark's passage and where it came from, written
 * down with the draft (a reload finds each chip's passage again); the message goes with the passages in their places
 * (`expandInlineQuotes`) and these as `meta.quotes`, in the order their marks are in the text (`chipQuotesIn`).
 */
const chips = new Map<string, DraftQuote[]>();

/**
 * Where the passages of a draft's chips are written down with its text, so reloading keeps them as it keeps the
 * words: each app gives its own (the web, its browser's storage). Without one they last while the app runs.
 */
export interface WaitingQuotesKeeper {
  read(key: string): readonly DraftQuote[] | undefined;
  write(key: string, quotes: readonly DraftQuote[]): void;
}
let keeper: { owner: string; keep: WaitingQuotesKeeper } | null = null;
/** Draft keys read from the keeper since it was set: read once, then the memory holds them. */
const read = new Set<string>();

/** The keeper of `owner`'s drafts (a person's); another owner starts from nothing in memory. */
export function keepWaitingQuotes(owner: string, keep: WaitingQuotesKeeper) {
  if (keeper?.owner !== owner) {
    chips.clear();
    read.clear();
  }
  keeper = { owner, keep };
}

/**
 * Forgets every passage held in memory, of chips or remembered, and the keeper: signing out (whoever signs in next in
 * this tab, the same person too, starts from what is written down) and a reload in tests. What a keeper wrote stays.
 */
export function resetWaitingQuotes() {
  remembered.clear();
  chips.clear();
  read.clear();
  keeper = null;
}

function chipList(key: string): DraftQuote[] {
  if (keeper && !read.has(key)) {
    read.add(key);
    if (!chips.has(key)) {
      let saved: readonly DraftQuote[] | undefined;
      try {
        saved = keeper.keep.read(key);
      } catch {
        saved = undefined;
      }
      const list = (Array.isArray(saved) ? saved : []).slice(0, MAX_QUOTES);
      if (list.length) chips.set(key, [...list]);
    }
  }
  return chips.get(key) ?? [];
}

function setChips(key: string, list: DraftQuote[]) {
  if (list.length) chips.set(key, list);
  else chips.delete(key);
  try {
    keeper?.keep.write(key, list);
  } catch {
    // Storage unavailable: they still last while the app runs.
  }
}

/**
 * The passages of the draft `key`'s chips, by mark. One whose chip was taken out stays listed (Ctrl/Cmd+Z brings the
 * chip back) until the draft goes or room is needed. Passages saved before chips (waiting above the text, no mark)
 * come without one: `adoptLooseQuotes` gives them theirs.
 */
export const chipQuotes = (key: string): readonly DraftQuote[] => chipList(key);

/**
 * One more chip's passage in the draft `key`, its mark `mark`; false when it has no words or `text` (the draft as it
 * is) holds `MAX_QUOTES` chips. Passages of chips no longer in `text` make room.
 */
export function addChipQuote(key: string, text: string, raw: string, source: QuoteSource, mark: string): boolean {
  const passage = quotePassage(raw);
  if (!passage) return false;
  const list = chipList(key);
  const live = list.filter((q) => q.mark && text.includes(q.mark));
  if (live.length >= MAX_QUOTES) return false;
  const kept = list.length >= MAX_QUOTES ? live : list;
  setChips(key, [...kept.filter((q) => q.mark !== mark), { text: passage, source, mark }]);
  return true;
}

/**
 * Passages saved without a mark (from the box that held them above the text) as chips at the start of `text`, in
 * their order: the text with their marks first. `markFor` makes a new mark, given the text with the ones made so far.
 */
export function adoptLooseQuotes(
  key: string,
  text: string,
  markFor: (text: string, passage: string) => string | undefined,
): string {
  const list = chipList(key);
  if (!list.some((q) => !q.mark)) return text;
  let marks = "";
  const next = list.flatMap((q) => {
    if (q.mark) return [q];
    const mark = markFor(marks + text, q.text);
    if (!mark) return [];
    marks += mark;
    return [{ ...q, mark }];
  });
  setChips(key, next);
  if (!marks) return text;
  return text.trim() ? `${marks}\n${text}` : marks;
}

/** The passages of the chips in `text`, in the order their marks are there, at most `MAX_QUOTES`. */
export function chipQuotesIn(key: string, text: string): DraftQuote[] {
  return chipList(key)
    .flatMap((q) => {
      const at = q.mark ? text.indexOf(q.mark) : -1;
      return at >= 0 ? [{ at, q }] : [];
    })
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_QUOTES)
    .map(({ q }) => q);
}

/**
 * Each chip's passage in the draft `key` as `edit` leaves it (a key taken out, "Tirar do texto"); one left with
 * nothing but blanks goes (its mark, with no passage, then leaves the text: `dropLostQuotes`). Written down as the
 * others are.
 */
export function editChipQuotes(key: string, edit: (text: string) => string) {
  const list = chipList(key);
  const next = list.flatMap((q) => {
    const edited = edit(q.text);
    // One the edit left as it was stays the very passage quoted, so it still matches its message.
    if (edited === q.text) return [q];
    const text = edited
      .replace(/\r\n?/g, "\n")
      .replace(/^(?:[ \t]*\n)+/, "")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd();
    // Only blank left goes; symbols or code ("{ }", "};", "---") stay as they were in the passage.
    return text.trim() ? [{ ...q, text }] : [];
  });
  if (next.length !== list.length || next.some((q, i) => q !== list[i])) setChips(key, next);
}

/**
 * A command the server or the composer reads only at the start of the words: "/thread" (the answer in a thread) and
 * the mission ones.
 */
const LEADING_COMMAND = /^\/(?:thread|mission|stop|pause|resume|summary|plan)(?=\s|$)/i;

/**
 * The message as sent from the draft `typed` (`expand` turns it into the words and passages in their order): when
 * the words typed (`words`, the marks out) start with a command ("/thread …") and a passage comes before it, the
 * command goes first on a line of its own, so it still reads, the rest after it in its order.
 */
export function commandFirst(typed: string, words: string, expand: (text: string) => string): string {
  const body = expand(typed);
  const command = LEADING_COMMAND.exec(words.trim())?.[0];
  if (!command || LEADING_COMMAND.test(body)) return body;
  // Only marks and blanks come before it in the draft (the words start with it), and a mark holds no "/".
  const at = typed.indexOf(command);
  if (at < 0) return body;
  const rest = expand(`${typed.slice(0, at)}${typed.slice(at + command.length)}`).trim();
  return rest ? `${command}\n\n${rest}` : command;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `meta.quotes` of a message being sent, as `chat.post` takes it: the passage and its source's id. */
export function postedQuotes(
  meta: Record<string, unknown> | undefined,
): { text: string; messageId?: string; artifactId?: string }[] {
  const list = meta?.quotes;
  if (!Array.isArray(list)) return [];
  return list.flatMap((q: Partial<DraftQuote>) => {
    if (!q || typeof q.text !== "string" || !q.source) return [];
    const id = q.source.kind === "message" ? q.source.messageId : q.source.artifactId;
    // A message still on its way has no id the server knows.
    if (typeof id !== "string" || !UUID.test(id)) return [];
    return [q.source.kind === "message" ? { text: q.text, messageId: id } : { text: q.text, artifactId: id }];
  });
}
