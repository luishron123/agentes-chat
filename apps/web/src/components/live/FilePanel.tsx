import { useArtifact } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { nearerEsc } from "@/hooks/useEscClose";
import type { FilePanelPlace } from "@/lib/open-param";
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
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest(".lf-talk-inline")) return;
    if (target?.closest(".lf-editor")) {
      if (e.defaultPrevented && !target.classList.contains("ProseMirror")) return;
      e.preventDefault();
      target.blur();
      sheet.current?.focus({ preventScroll: true });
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
    if (!el) return;
    const onSelf = (e: globalThis.KeyboardEvent) => {
      if (e.target !== el || e.key !== "Escape" || e.defaultPrevented || nearerEsc(e)) return;
      e.preventDefault();
      closeRef.current();
    };
    el.addEventListener("keydown", onSelf);
    return () => el.removeEventListener("keydown", onSelf);
  }, []);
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
