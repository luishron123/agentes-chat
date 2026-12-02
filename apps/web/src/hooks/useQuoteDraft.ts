import type { TextQuote } from "@agenteschat/client/lib/quotes";
import { useCallback, useState } from "react";

/**
 * The passages waiting in each conversation's composer ("Citar"), kept in this tab's memory by person and
 * conversation (`draftKeyOf`): switching conversations and coming back finds them, as the typed text is found. Not
 * written to storage: they name messages and people, and a reload starts without them.
 */
const kept = new Map<string, TextQuote[]>();

/** Forgets every waiting passage (signing out, tests). */
export function forgetQuoteDrafts() {
  kept.clear();
}

export function useQuoteDraft(userId: string, key: string) {
  const name = `${userId}:${key}`;
  const [quotes, setQuotes] = useState<TextQuote[]>(() => kept.get(name) ?? []);
  const set = useCallback(
    (next: TextQuote[] | ((old: TextQuote[]) => TextQuote[])) => {
      setQuotes((old) => {
        const value = typeof next === "function" ? next(old) : next;
        if (value.length > 0) kept.set(name, value);
        else kept.delete(name);
        return value;
      });
    },
    [name],
  );
  return [quotes, set] as const;
}
