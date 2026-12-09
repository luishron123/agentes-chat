import { useArtifact } from "@agenteschat/client";
import { useMatchMedia } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { opensAsPage } from "@/components/artifacts/FileView";
import { useOrg } from "@/components/org-context";
import { PanelGrip } from "@/components/PanelGrip";
import { SidePanel } from "@/components/SidePanel";
import { nearerEsc } from "@/hooks/useEscClose";
import type { FilePanelPlace } from "@/lib/open-param";
import { LIVE_TALK_DOCKED, SIDE_DOCK } from "./FileConversation";
import { BlockBeside, PageBeside, WaitBeside } from "./FilePanelBodies";
import { LiveFilePage, type LiveFileSearch } from "./LiveFilePage";
import type { LivePanelControls } from "./LiveHeader";
import { cachedKind } from "./open";
import "@/components/threads/threads.css";

/**
 * A live file opened from a preview in a conversation (a channel's, a DM's, a thread's), instead of on its own page,
 * so the person keeps their place there: centered over the conversation in the viewer's frame, as a picture, a video
 * or a PDF opens (`lf-sheet`, ADR 0196 addendum of 2026-12-05), its own conversation the column on its right with the
 * viewer's handle. Never a column docked beside the conversation (with the file's conversation open that made three
 * columns). It is a sheet, not the Radix dialog the viewer is: what the editor hangs from the page (a formula's
 * suggestions) stays in reach. ↗ opens the file's page, Esc or × closes it. What the editor writes in the address (a
 * sheet, a slide) stays the sheet's own. `over`: opened from inside the viewer (a document in a video's comments), it
 * is the side panel floating over the viewer, inside its dialog: closing it shows the video again.
 * An interactive panel or an agent's page opens in it too, under a bar of its own (`FilePanelBodies`), ↗ opening
 * its window. "Citar" on words in any of them goes to the conversation's composer under the sheet (`onQuote`), where
 * there is one to write in.
 * On a wide window (`LIVE_TALK_DOCKED`), this fork docks it beside the conversation instead, as it did up to
 * 0.1.26: a card hung from the work area, the conversation it came from still in sight and in use beside it (its
 * context, its composer for notes and Citar), about 60% of the width until the person drags its handle (`SIDE_DOCK`),
 * the width kept. Narrower, and opened from the viewer, it is the official one.
 */
export function FilePanel({
  place,
  onClose,
  over,
  onQuote,
}: {
  place: FilePanelPlace;
  onClose: () => void;
  over?: Element | undefined;
  onQuote?: LivePanelControls["onQuote"];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const wide = useMatchMedia(LIVE_TALK_DOCKED);
  const docked = wide && !over;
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
  const dock = useRef<HTMLElement>(null);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest(".lf-talk-inline")) return;
    if (target?.closest(".lf-editor")) {
      if (e.defaultPrevented && !target.classList.contains("ProseMirror")) return;
      e.preventDefault();
      target.blur();
      (docked ? dock.current : sheet.current)?.focus({ preventScroll: true });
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
    if (docked || !el) return;
    const onSelf = (e: globalThis.KeyboardEvent) => {
      if (e.target !== el || e.key !== "Escape" || e.defaultPrevented || nearerEsc(e)) return;
      e.preventDefault();
      closeRef.current();
    };
    el.addEventListener("keydown", onSelf);
    return () => el.removeEventListener("keydown", onSelf);
  }, [docked]);
  const label = title ?? t("shell.drive");
  const page =
    kind === "block" ? (
      <BlockBeside fileId={place.fileId} version={place.version} controls={controls} />
    ) : kind === "html" || (query.data && opensAsPage(query.data.content)) ? (
      <PageBeside fileId={place.fileId} version={place.version} controls={controls} />
    ) : (!kind || kind === "file") && query.isPending && query.errorUpdateCount === 0 ? (
      // Only until it first loads or fails: a file that failed is the live page's to say so (it asks again). A file
      // waits too until its details say whether it is a page (fork): never the live editor flashing first.
      <WaitBeside title={label} controls={controls} />
    ) : (
      <LiveFilePage fileId={place.fileId} search={search} onSearch={onSearch} panel={controls} />
    );
  if (docked) {
    // Hung from the work area, as the file's docked conversation is: the work area keeps its width on its right. The
    // URL holds it open (`?file=`), as the official sheet's `inAddress` says: a history Back moves the URL, never an Esc
    // of the Back hold (`holdBackForOverlays`), whose close would push an entry and leave Forward nothing to reopen.
    const work = document.querySelector<HTMLElement>(".shell__work");
    return createPortal(
      <>
        {work && (
          <PanelGrip
            work={work}
            dock={SIDE_DOCK}
            label={t("live.conversation.resize")}
            hint={t("live.conversation.resizeHint")}
            className="lf-talk-grip--side"
          />
        )}
        <aside
          ref={dock}
          className="thread-panel lf-side"
          aria-label={label}
          tabIndex={-1}
          data-in-address=""
          onKeyDown={onKey}
        >
          {page}
        </aside>
      </>,
      work ?? document.body,
    );
  }
  return (
    <SidePanel
      label={label}
      className={over ? "thread-panel--wide" : "lf-sheet"}
      panelRef={sheet}
      inAddress={!over}
      container={over}
      onClose={onClose}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc only, for the panel it fills */}
      <div className="lf-side__in" onKeyDown={onKey}>
        {page}
      </div>
    </SidePanel>
  );
}
