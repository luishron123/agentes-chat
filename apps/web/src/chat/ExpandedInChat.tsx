import { type Artifact, useArtifact } from "@agenteschat/client";
import { Button, Menu, MenuItem, Spinner } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameQuoteBar, QUOTABLE, QUOTE_SOURCE, QuotableHere } from "@/chat/QuoteSelection";
import { useArtifactDownload } from "@/components/artifacts/ArtifactActions";
import { type FrameSelection, HtmlFrame } from "@/components/artifacts/HtmlFrame";
import { useArtifactViewer } from "@/components/artifacts/viewer-context";
import { LiveBlock } from "@/components/blocks/LiveBlock";
import { SpecBlock } from "@/components/blocks/SpecBlock";
import { openLivePage } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { layerOpen, useEscClose } from "@/hooks/useEscClose";
import type { ExpandableFileKind, ExpandedItem } from "./expand";
import "./expanded.css";

// The editors load only when a file opens large here.
const ExpandedFile = lazy(() => import("./ExpandedFile"));

/**
 * What a message carries, opened large in its conversation (`ExpandInChatContext`): over the messages' area alone, the
 * conversation's header and composer free around it, the list kept under it as it was. Esc closes it too, after
 * "Citar"'s bar and before a thread's panel it is in. An interactive panel (its bar: the title, "…" to open it in a
 * window, see its versions or download it, and ×): its words quote into this conversation's composer, as from its
 * message (`data-message-id`). A live file (a document, a spreadsheet): edited live there, its bar "Abrir no Drive" and ×; its own
 * "Citar" goes to this conversation's composer through `onQuoteFile`, and Esc while writing in it stays the file's. An
 * agent's page: its bar as a panel's, its words' "Citar" to the composer through `onQuoteFile` too.
 */
export function ExpandedInChat({
  item,
  onClose,
  onQuoteFile,
}: {
  item: ExpandedItem;
  onClose: () => void;
  /** "Citar" on words of an open file: a chip in this conversation's composer, named for the file and linking it. */
  onQuoteFile: (file: Pick<Artifact, "id" | "title">, text: string) => void;
}) {
  if (item.kind === "file") return <ExpandedFileShell item={item} onClose={onClose} onQuote={onQuoteFile} />;
  if (item.kind === "page") return <ExpandedPage item={item} onClose={onClose} onQuote={onQuoteFile} />;
  return <ExpandedBlock item={item} onClose={onClose} />;
}

/** The frame both share: the bar (the title, then `acts`) over the body, on the message it came from. */
function Shell({
  title,
  messageId,
  acts,
  children,
  section,
}: {
  title: string;
  messageId: string;
  acts: ReactNode;
  children: ReactNode;
  section?: { ref: React.RefObject<HTMLElement | null>; kind: string };
}) {
  return (
    <section
      ref={section?.ref}
      className="chat-expanded"
      data-message-id={messageId}
      data-kind={section?.kind}
      aria-label={title}
      tabIndex={-1}
    >
      <header className="chat-expanded__bar">
        <b className="chat-expanded__title" title={title}>
          {title}
        </b>
        <span className="ac-acts">{acts}</span>
      </header>
      {children}
    </section>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      icon="close"
      aria-label={t("blocks.closeBig")}
      title={t("blocks.closeBig")}
      onClick={onClose}
    />
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div className="chat-expanded__wait" aria-busy="true">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

function ExpandedBlock({ item, onClose }: { item: Extract<ExpandedItem, { kind: "block" }>; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const viewer = useArtifactViewer();
  const downloads = useArtifactDownload();
  const query = useArtifact(org.id, item.id, item.version);
  useEscClose(onClose);
  const a = query.data;
  const block = a?.content.kind === "block" ? a.content : null;
  const title = a?.title ?? t("blocks.building");
  // A panel drawn by the app gives its words to "Citar"; a page of its own (a frame) keeps them.
  const quotable = item.quotable && Boolean(block?.spec);
  const formats = a ? downloads.formats(a.kind) : [];
  return (
    <Shell
      title={title}
      messageId={item.messageId}
      acts={
        <>
          {a && (
            <Menu
              align="end"
              label={t("blocks.more")}
              trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={t("blocks.more")} />}
            >
              <MenuItem
                icon="external"
                onSelect={() => {
                  onClose();
                  viewer.open(a.id, item.version);
                }}
              >
                {t("blocks.openWindow")}
              </MenuItem>
              {/* The window shows its versions beside it. */}
              {a.versioned !== false && (
                <MenuItem icon="waiting" onSelect={() => viewer.open(a.id, item.version)}>
                  {t("artifacts.seeVersions")}
                </MenuItem>
              )}
              {formats.map((f) => (
                <MenuItem
                  key={f.key}
                  icon={f.icon}
                  onSelect={() => void downloads.save(a, f.format, a.shownVersion, a.content)}
                >
                  {formats.length === 1 ? t("artifacts.downloadMenu") : t("blocks.downloadAs", { format: f.label })}
                </MenuItem>
              ))}
            </Menu>
          )}
          <CloseButton onClose={onClose} />
        </>
      }
    >
      <div className="chat-expanded__body">
        {!a || !block ? (
          <div className="live-block live-block--loading chat-expanded__card" aria-busy="true">
            <Spinner />
            <span>{t("blocks.building")}</span>
          </div>
        ) : (
          <QuotableHere.Provider value={quotable}>
            <div
              className={quotable ? `live-block chat-expanded__card ${QUOTABLE}` : "live-block chat-expanded__card"}
              {...(quotable ? { [QUOTE_SOURCE]: a.title } : {})}
            >
              {block.spec ? (
                <SpecBlock id={a.id} version={a.shownVersion} spec={block.spec} agentId={a.createdBy.id} big />
              ) : (
                <LiveBlock
                  id={a.id}
                  version={a.shownVersion}
                  title={a.title}
                  html={block.html ?? ""}
                  agentId={a.createdBy.id}
                  big
                />
              )}
            </div>
          </QuotableHere.Provider>
        )}
      </div>
    </Shell>
  );
}

/**
 * An agent's page, large: its bar the title, "Selecionar bloco", "…" (open it in a window, see its versions, download
 * it) and ×; the page fills the room under it, isolated as everywhere (`HtmlFrame`). Words selected in it get "Citar",
 * to this conversation's composer through `onQuote`, as a live file's do; with "Selecionar bloco" on, a click on one of
 * its blocks quotes that block the same way, one after another, and the page's own links and buttons do nothing. Esc
 * goes to "Citar"'s bar, then turns "Selecionar bloco" off, then closes the page (then the thread it is in).
 */
function ExpandedPage({
  item,
  onClose,
  onQuote,
}: {
  item: Extract<ExpandedItem, { kind: "page" }>;
  onClose: () => void;
  onQuote: (file: Pick<Artifact, "id" | "title">, text: string) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const viewer = useArtifactViewer();
  const downloads = useArtifactDownload();
  const a = useArtifact(org.id, item.id, item.version).data;
  const [selection, setSelection] = useState<FrameSelection | null>(null);
  const [picking, setPicking] = useState(false);
  const stopPicking = () => setPicking(false);
  useEscClose(picking ? stopPicking : onClose);
  // On, Esc turns it off wherever the focus is: in the composer too, where a picked block's chip has just gone.
  useEffect(() => {
    if (!picking) return;
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || layerOpen()) return;
      e.preventDefault();
      setPicking(false);
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [picking]);
  const page = a?.content.kind === "html" ? a.content.html : null;
  const title = a?.title || t("live.conversation.untitled");
  const formats = a ? downloads.formats(a.kind) : [];
  const dismiss = () => {
    selection?.clear();
    setSelection(null);
  };
  return (
    <Shell
      title={title}
      messageId={item.messageId}
      acts={
        <>
          {a && page !== null && (
            <Button
              variant="ghost"
              size="sm"
              icon="pointerTool"
              aria-pressed={picking}
              title={t("blocks.pickBlockHint")}
              onClick={() => {
                if (!picking) dismiss();
                setPicking(!picking);
              }}
            >
              {t("blocks.pickBlock")}
            </Button>
          )}
          {a && (
            <Menu
              align="end"
              label={t("blocks.more")}
              trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={t("blocks.more")} />}
            >
              <MenuItem
                icon="external"
                onSelect={() => {
                  onClose();
                  viewer.open(a.id, item.version);
                }}
              >
                {t("blocks.openWindow")}
              </MenuItem>
              {a.versioned !== false && (
                <MenuItem icon="waiting" onSelect={() => viewer.open(a.id, item.version)}>
                  {t("artifacts.seeVersions")}
                </MenuItem>
              )}
              {formats.map((f) => (
                <MenuItem
                  key={f.key}
                  icon={f.icon}
                  onSelect={() => void downloads.save(a, f.format, a.shownVersion, a.content)}
                >
                  {formats.length === 1 ? t("artifacts.downloadMenu") : t("blocks.downloadAs", { format: f.label })}
                </MenuItem>
              ))}
            </Menu>
          )}
          <CloseButton onClose={onClose} />
        </>
      }
    >
      <div className="chat-expanded__page">
        {a && page !== null ? (
          <HtmlFrame
            html={page}
            title={t("artifacts.htmlFrame", { title })}
            className="chat-expanded__page-frame"
            // Picking, the page selects nothing: no "Citar" bar over it.
            onSelection={(s) => setSelection(picking ? null : s)}
            pick={picking}
            onBlock={(text) => onQuote(a, text)}
            onPickOff={stopPicking}
          />
        ) : (
          <Loading label={t("live.shell.loading")} />
        )}
      </div>
      {a && (
        <FrameQuoteBar
          selection={selection}
          onDismiss={dismiss}
          onQuote={(text) => {
            setSelection(null);
            onQuote(a, text);
          }}
        />
      )}
    </Shell>
  );
}

function ExpandedFileShell({
  item,
  onClose,
  onQuote,
}: {
  item: Extract<ExpandedItem, { kind: "file" }>;
  onClose: () => void;
  onQuote: (file: Pick<Artifact, "id" | "title">, text: string) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const section = useRef<HTMLElement | null>(null);
  // The file as it is now (ADR 0196 §7), whichever version the message named.
  const a = useArtifact(org.id, item.id).data;
  useEscClose(onClose);
  const title = a?.title || t("live.conversation.untitled");
  // Esc while working in the file (writing, a cell, its toolbar) is the file's: its own keys run first (a cell's typing
  // undone, a title's edit put back), then it only leaves the file's keyboard; the next Esc closes the file. A document's
  // text is the one exception to "taken already": its editor (ProseMirror) prevents every Esc's default, using none.
  const leaveWriting = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || !(e.target instanceof HTMLElement)) return;
    if (e.defaultPrevented && !e.target.classList.contains("ProseMirror")) return;
    e.target.blur();
    section.current?.focus({ preventScroll: true });
  };
  return (
    <Shell
      title={title}
      messageId={item.messageId}
      section={{ ref: section, kind: item.fileKind }}
      acts={
        <>
          <Button
            variant="ghost"
            size="sm"
            icon="external"
            onClick={() => {
              onClose();
              openLivePage(navigate, org.id, item.id);
            }}
          >
            {t("blocks.openInDrive")}
          </Button>
          <CloseButton onClose={onClose} />
        </>
      }
    >
      {/* Esc inside the file (writing, a cell) never closes it: `data-esc-own`. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc bubbling up from the editor's own fields */}
      <div className="chat-expanded__file" data-esc-own="" onKeyDown={leaveWriting}>
        {a ? (
          <Suspense fallback={<Loading label={t("live.shell.loading")} />}>
            <ExpandedFile
              artifact={a}
              kind={item.fileKind as ExpandableFileKind}
              onQuote={(text) => onQuote(a, text)}
            />
          </Suspense>
        ) : (
          <Loading label={t("live.shell.loading")} />
        )}
      </div>
    </Shell>
  );
}
