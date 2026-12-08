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
  setWaiting(key, []);
};

/**
 * The web composer's way: each passage waits beside the draft `key` (a compact box above the text, the text box left
 * alone), in the order taken, and goes with the message as its quote block before the words (`withQuotes`).
 */
const waiting = new Map<string, DraftQuote[]>();

/**
 * Where the passages waiting beside a draft are written down with its text, so reloading keeps them as it keeps the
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
    waiting.clear();
    read.clear();
  }
  keeper = { owner, keep };
}

/**
 * Forgets every passage held in memory, waiting or remembered, and the keeper: signing out (whoever signs in next in
 * this tab, the same person too, starts from what is written down) and a reload in tests. What a keeper wrote stays.
 */
export function resetWaitingQuotes() {
  remembered.clear();
  waiting.clear();
  read.clear();
  keeper = null;
}

function waitingList(key: string): DraftQuote[] {
  if (keeper && !read.has(key)) {
    read.add(key);
    if (!waiting.has(key)) {
      let saved: readonly DraftQuote[] | undefined;
      try {
        saved = keeper.keep.read(key);
      } catch {
        saved = undefined;
      }
      const list = (Array.isArray(saved) ? saved : []).slice(0, MAX_QUOTES);
      if (list.length) waiting.set(key, [...list]);
    }
  }
  return waiting.get(key) ?? [];
}

function setWaiting(key: string, list: DraftQuote[]) {
  if (list.length) waiting.set(key, list);
  else waiting.delete(key);
  try {
    keeper?.keep.write(key, list);
  } catch {
    // Storage unavailable: they still wait while the app runs.
  }
}

/** The passages waiting beside the draft `key`, in order. */
export const waitingQuotes = (key: string): readonly DraftQuote[] => waitingList(key);

/**
 * One more passage beside the draft `key`; false when it has no words, waits there already, or the draft holds
 * `MAX_QUOTES`.
 */
export function addWaitingQuote(key: string, raw: string, source: QuoteSource): boolean {
  const text = quotePassage(raw);
  const list = waitingList(key);
  if (!text || list.length >= MAX_QUOTES || list.some((q) => q.text === text)) return false;
  setWaiting(key, [...list, { text, source }]);
  return true;
}

/** The passage at `index` taken out of the draft `key`. */
export function dropWaitingQuote(key: string, index: number) {
  setWaiting(
    key,
    waitingList(key).filter((_, i) => i !== index),
  );
}

/**
 * Each passage waiting beside the draft `key` as `edit` leaves it (a key taken out, "Tirar do texto"); one left with
 * nothing but blanks goes. Written down as the others are.
 */
export function editWaitingQuotes(key: string, edit: (text: string) => string) {
  const list = waitingList(key);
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
  if (next.length !== list.length || next.some((q, i) => q !== list[i])) setWaiting(key, next);
}

/**
 * A command the server or the composer reads only at the start of the words: "/thread" (the answer in a thread) and
 * the mission ones. Typed first, it stays first, the passages after it.
 */
const LEADING_COMMAND = /^\/(?:thread|mission|stop|pause|resume|summary|plan)(?=\s|$)/i;

/**
 * The message's words: each passage as its Markdown quote block, in order, then what was typed. Words typed starting
 * with a command ("/thread …") go first, whole, the passages after them, so the command still reads; with no passage
 * the words go exactly as typed.
 */
export function withQuotes(quotes: readonly DraftQuote[], text: string): string {
  const typed = text.trim();
  if (quotes.length === 0) return typed;
  const blocks = quotes.map((q) => quoteLines(q.text));
  return (LEADING_COMMAND.test(typed) ? [typed, ...blocks] : [...blocks, typed]).filter(Boolean).join("\n\n");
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
