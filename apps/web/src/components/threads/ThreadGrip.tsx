import { useTranslation } from "react-i18next";
import { TalkGrip, THREAD_DOCK } from "@/components/live/FileConversation";

/** Gives a `SidePanel` the class its width and its handle go by (`THREAD_DOCK`, threads.css). */
export const THREAD_SIZED = "thread-panel--sized";

/**
 * The handle on a thread's side panel's left edge (put it in a `SidePanel` of class `THREAD_SIZED`), the same as the
 * docked conversation's (`TalkGrip`, ADR 0199): dragged, the panel takes that width as it moves; ←/→ change it a step,
 * Home and End go to the narrowest and the widest, a double click gives back the default. The width is the person's,
 * kept per person and workspace in this browser. Computer only: under 861px the panel is the whole screen, and a
 * finger has no edge to find (threads.css).
 */
export function ThreadGrip() {
  const { t } = useTranslation();
  return (
    <TalkGrip
      work={document.body}
      dock={THREAD_DOCK}
      className="thread-grip"
      label={t("threads.side.resize")}
      hint={t("threads.side.resizeHint")}
    />
  );
}
