import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { STORAGE_KEYS, storage, storedStrings } from "@/lib/storage";

type Marks = { ids: string[]; change: (ids: string[], keep: boolean) => void };
const context = createContext<Marks>({ ids: [], change: () => {} });
export const useReviewMarks = () => useContext(context);

/** Personal, per account and workspace. No names, excerpts, titles or file data ever go to disk. */
export function ReviewMarksProvider({ org, user, children }: { org: string; user: string; children: ReactNode }) {
  const key = STORAGE_KEYS.reviewMarks + JSON.stringify([org, user]);
  const [ids, setIds] = useState(() => storedStrings(key));
  useEffect(() => {
    function otherTab(e: StorageEvent) {
      if (!e.key || e.key === key) setIds(storedStrings(key));
    }
    window.addEventListener("storage", otherTab);
    return () => window.removeEventListener("storage", otherTab);
  }, [key]);
  const change = useCallback(
    (selected: string[], keep: boolean) => {
      const next = Array.from(new Set([...(keep ? selected : []), ...ids.filter((id) => !selected.includes(id))]));
      if (next.length) storage.set(key, JSON.stringify(next));
      else storage.remove(key);
      setIds(next);
    },
    [ids, key],
  );
  const value = useMemo(() => ({ ids, change }), [ids, change]);
  return <context.Provider value={value}>{children}</context.Provider>;
}
