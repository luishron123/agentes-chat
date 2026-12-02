import { useArtifact } from "@agenteschat/client";
import { useMatchMedia } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { nearerEsc } from "@/hooks/useEscClose";
import type { FilePanelPlace } from "@/lib/open-param";
import { LIVE_TALK_DOCKED, SIDE_DOCK, TalkGrip } from "./FileConversation";
import { BlockBeside, PageBeside, WaitBeside } from "./FilePanelBodies";
import { LiveFilePage, type LiveFileSearch } from "./LiveFilePage";
import type { LivePanelControls } from "./LiveHeader";
import { cachedKind } from "./open";
import "@/components/threads/threads.css";
import "./talk-grip.css";

/**
 * A live file opened from a preview in a conversation (a channel's, a DM's, a thread's over it), in a panel beside
 * that conversation instead of on its own page, so the person keeps their place there. On a wide window it docks the
 * way the file's own conversation docks beside its page: a card hung from the work area, the conversation still in use
 * beside it, about 60% of the width and sized by the same handle (`SIDE_DOCK`). Narrower, it is the wide side panel
 * over the conversation. The file's own conversation opens inside it, ↗ opens the file's page, Esc or × closes it.
 * What the editor writes in the address (a sheet, a slide) stays the panel's own. An interactive panel or an agent's
 * page opens in it too, under a bar of its own (`FilePanelBodies`), ↗ opening its window. "Citar" on words in any of
 * them goes to the conversation beside (`onQuote`), where there is one to write in.
 */
export function FilePanel({
  place,
  onClose,
  onQuote,
}: {
  place: FilePanelPlace;
  onClose: () => void;
  onQuote?: LivePanelControls["onQuote"];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const wide = useMatchMedia(LIVE_TALK_DOCKED);
  const qc = useQueryClient();
  const query = useArtifact(org.id, place.fileId);
  const title = query.data?.title;
  // Its kind as the card that opened it knew it, else once it loads: a live file, a panel or a page.
  const kind = query.data?.kind ?? cachedKind(qc, org.id, place.fileId);
  const [search, setSearch] = useState<LiveFileSearch>(() => (place.version ? { v: place.version } : {}));
  const onSearch = useCallback((patch: Partial<LiveFileSearch>) => setSearch((s) => ({ ...s, ...patch })), []);
  const controls = useMemo<LivePanelControls>(
    () => ({
      onClose,
      ...(onQuote ? { onQuote } : {}),
      onExpand: () =>
        void navigate({
          to: "/org/$orgId/drive/$fileId",
          params: { orgId: org.id, fileId: place.fileId },
          search: { ...search, present: undefined },
        }),
    }),
    [onClose, onQuote, navigate, org.id, place.fileId, search],
  );
  // From the header or the panel itself. Esc while working in the file (writing, a cell, a shape) is the editor's: its
  // own keys run first (a cell's typing undone), then it only leaves the editor's keyboard, the panel taking it; the
  // next Esc closes the panel. A document's text is the one exception to "taken already": its editor (ProseMirror)
  // prevents every Esc's default, using none. The file's conversation closes itself first.
  const docked = useRef<HTMLElement>(null);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest(".lf-talk-inline")) return;
    if (target?.closest(".lf-editor")) {
      if (e.defaultPrevented && !target.classList.contains("ProseMirror")) return;
      e.preventDefault();
      target.blur();
      (wide ? docked.current : sheet.current)?.focus({ preventScroll: true });
      return;
    }
    if (e.defaultPrevented || nearerEsc(e.nativeEvent)) return;
    e.preventDefault();
    onClose();
  };
  // The sheet takes the focus itself when it opens (`useModalSheet`), and a click on its blank parts gives it back:
  // a key there is outside the content's `onKeyDown`.
  const sheet = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const el = sheet.current;
    if (wide || !el) return;
    const onSelf = (e: globalThis.KeyboardEvent) => {
      if (e.target !== el || e.key !== "Escape" || e.defaultPrevented || nearerEsc(e)) return;
      e.preventDefault();
      closeRef.current();
    };
    el.addEventListener("keydown", onSelf);
    return () => el.removeEventListener("keydown", onSelf);
  }, [wide]);
  const label = title ?? t("shell.drive");
  const page =
    kind === "block" ? (
      <BlockBeside fileId={place.fileId} version={place.version} controls={controls} />
    ) : kind === "html" ? (
      <PageBeside fileId={place.fileId} version={place.version} controls={controls} />
    ) : !kind && query.isPending && query.errorUpdateCount === 0 ? (
      // Only until it first loads or fails: a file that failed is the live page's to say so (it asks again).
      <WaitBeside title={label} controls={controls} />
    ) : (
      <LiveFilePage fileId={place.fileId} search={search} onSearch={onSearch} panel={controls} />
    );
  if (!wide) {
    return (
      <SidePanel label={label} className="thread-panel--wide" panelRef={sheet} inAddress onClose={onClose}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc only, for the panel it fills */}
        <div className="lf-side__in" onKeyDown={onKey}>
          {page}
        </div>
      </SidePanel>
    );
  }
  // Hung from the work area, as the file's docked conversation is: the work area keeps its width on its right.
  const work = document.querySelector<HTMLElement>(".shell__work");
  return createPortal(
    <>
      {work && <TalkGrip work={work} dock={SIDE_DOCK} className="lf-talk-grip--side" />}
      <aside ref={docked} className="thread-panel lf-side" aria-label={label} tabIndex={-1} onKeyDown={onKey}>
        {page}
      </aside>
    </>,
    work ?? document.body,
  );
}
