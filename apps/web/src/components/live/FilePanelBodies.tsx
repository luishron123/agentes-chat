import { type ArtifactDetail, type ArtifactFileContent, useArtifact } from "@agenteschat/client";
import { Button, CloseButton, MenuItem, MoreMenu, Spinner } from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useArtifactDownload } from "@/components/artifacts/ArtifactActions";
import { usePageText } from "@/components/artifacts/FileView";
import { type FrameSelection, HtmlFrame } from "@/components/artifacts/HtmlFrame";
import { useArtifactViewer } from "@/components/artifacts/viewer-context";
import { LiveBlock } from "@/components/blocks/LiveBlock";
import { SpecBlock } from "@/components/blocks/SpecBlock";
import { useOrg } from "@/components/org-context";
import { FrameQuoteSelection, QuoteSelection } from "@/components/QuoteSelection";
import { layerOpen } from "@/hooks/useEscClose";
import type { LivePanelControls } from "./LiveHeader";
import "./file-panel.css";

/**
 * What else opens in the sheet over a conversation (`FilePanel`) besides a live file: an interactive panel
 * (`BlockBeside`) and an agent's page (`PageBeside`), each under a bar of its own (the title, "…" for its versions and
 * downloads, ↗ for its window, ×). Words in them get "Citar" to that conversation (`LivePanelControls.onQuote`),
 * the file their source, as a live file's do there. Esc in the panel closes it (`FilePanel`), after the Citar button
 * (and, on a page, after "Selecionar bloco"); an Esc pressed in a page's frame reaches it too.
 */
interface BesideProps {
  fileId: string;
  /** The version its message named; none for the latest. */
  version?: number;
  controls: LivePanelControls;
}

/** The bar over either: the title, then `acts`, "…", ↗ (its window, closing the panel) and ×. */
function Bar({
  artifact,
  title,
  version,
  controls,
  acts,
}: {
  artifact: ArtifactDetail | undefined;
  title: string;
  version?: number;
  controls: LivePanelControls;
  acts?: ReactNode;
}) {
  const { t } = useTranslation();
  const viewer = useArtifactViewer();
  const downloads = useArtifactDownload();
  const formats = artifact ? downloads.formats(artifact.kind) : [];
  return (
    <header className="lf-side-item__bar">
      <b className="lf-side-item__title" title={title}>
        {title}
      </b>
      <span className="ac-acts lf-side-item__acts">
        {acts}
        {artifact && (
          <MoreMenu label={t("blocks.more")}>
            {/* The window shows its versions beside it; the panel stays. */}
            {artifact.versioned !== false && (
              <MenuItem icon="waiting" onSelect={() => viewer.open(artifact.id, version)}>
                {t("artifacts.seeVersions")}
              </MenuItem>
            )}
            {formats.map((f) => (
              <MenuItem
                key={f.key}
                icon={f.icon}
                onSelect={() => void downloads.save(artifact, f.format, artifact.shownVersion, artifact.content)}
              >
                {formats.length === 1 ? t("artifacts.downloadMenu") : t("blocks.downloadAs", { format: f.label })}
              </MenuItem>
            ))}
          </MoreMenu>
        )}
        {artifact && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="external"
            aria-label={t("blocks.openWindow")}
            title={t("blocks.openWindow")}
            onClick={() => {
              controls.onClose();
              viewer.open(artifact.id, version);
            }}
          />
        )}
        <CloseButton label={t("blocks.closeBig")} onClick={controls.onClose} />
      </span>
    </header>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div className="lf-side-item__wait" aria-busy="true">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

/** Beside a conversation while its kind is still unknown: the bar's × and a wait. */
export function WaitBeside({ title, controls }: { title: string; controls: LivePanelControls }) {
  const { t } = useTranslation();
  return (
    <div className="lf-side-item">
      <Bar artifact={undefined} title={title} controls={controls} />
      <Loading label={t("live.shell.loading")} />
    </div>
  );
}

/**
 * An interactive panel beside its conversation, as large as the panel: a panel drawn by the app gives its words to
 * "Citar" (a page of its own keeps them in its frame).
 */
export function BlockBeside({ fileId, version, controls }: BesideProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const a = useArtifact(org.id, fileId, version).data;
  const root = useRef<HTMLDivElement>(null);
  const block = a?.content.kind === "block" ? a.content : null;
  const title = a?.title ?? t("blocks.building");
  const quote = controls.onQuote;
  const quotable = Boolean(quote && block?.spec);
  return (
    <div className="lf-side-item">
      <Bar artifact={a} title={title} version={version} controls={controls} />
      <div ref={root} className="lf-side-item__body">
        {!a || !block ? (
          <div className="live-block live-block--loading lf-side-item__card" aria-busy="true">
            <Spinner />
            <span>{t("blocks.building")}</span>
          </div>
        ) : (
          <div className="live-block lf-side-item__card">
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
        )}
      </div>
      {a && quote && quotable && <QuoteSelection scope={root} file={a.id} onQuote={quote} />}
    </div>
  );
}

/**
 * An agent's page (or an HTML file drawn as a page, fork) beside its conversation, filling the panel under its bar, isolated as everywhere (`HtmlFrame`).
 * Words selected in it get "Citar" (`FrameQuoteSelection`). "Selecionar bloco", first on the bar: while on, a click on
 * one of the page's blocks quotes that block the same way, one after another, and the page's own links and buttons do
 * nothing. Esc goes to the Citar button, then turns "Selecionar bloco" off (in the page, or in the composer where a
 * picked block has just gone), then closes the panel.
 */
export function PageBeside({ fileId, version, controls }: BesideProps) {
  const { org } = useOrg();
  const a = useArtifact(org.id, fileId, version).data;
  // An HTML file (fork): its text comes as the viewer reads it, then it is a page like an agent's.
  if (a?.content.kind === "file") return <FilePageBeside artifact={a} version={version} controls={controls} />;
  return (
    <PageBody
      artifact={a}
      page={a?.content.kind === "html" ? a.content.html : null}
      version={version}
      controls={controls}
    />
  );
}

function FilePageBeside({
  artifact,
  version,
  controls,
}: {
  artifact: ArtifactDetail;
  version?: number;
  controls: LivePanelControls;
}) {
  const content = artifact.content as ArtifactFileContent;
  const { text: html, failed } = usePageText(content, artifact.id, artifact.shownVersion, true);
  return <PageBody artifact={artifact} page={html} failed={failed} version={version} controls={controls} />;
}

function PageBody({
  artifact: a,
  page,
  failed,
  version,
  controls,
}: {
  artifact: ArtifactDetail | undefined;
  page: string | null;
  failed?: boolean;
  version?: number;
  controls: LivePanelControls;
}) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<FrameSelection | null>(null);
  const [picking, setPicking] = useState(false);
  const title = a?.title || t("live.conversation.untitled");
  const quote = controls.onQuote;
  const dismiss = () => {
    selection?.clear();
    setSelection(null);
  };
  // On, Esc turns it off wherever the focus is, before the panel's own Esc (a capture on the window runs first).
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
  const pickButton =
    a && page !== null && quote ? (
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
    ) : undefined;
  return (
    <div className="lf-side-item">
      <Bar artifact={a} title={title} version={version} controls={controls} acts={pickButton} />
      <div className="lf-side-item__page">
        {a && page !== null ? (
          <HtmlFrame
            html={page}
            title={t("artifacts.htmlFrame", { title })}
            className="lf-side-item__frame"
            {...(quote
              ? {
                  // Picking, the page selects nothing: no "Citar" button over it.
                  onSelection: (s: FrameSelection | null) => setSelection(picking ? null : s),
                  pick: picking,
                  onBlock: (text: string) => quote(text, { kind: "file", artifactId: a.id }),
                  onPickOff: () => setPicking(false),
                }
              : {})}
          />
        ) : failed ? (
          <p className="lf-side-item__wait small muted">{t("files.previewFailed")}</p>
        ) : (
          <Loading label={t("live.shell.loading")} />
        )}
      </div>
      {a && quote && (
        <FrameQuoteSelection
          selection={selection}
          onDismiss={dismiss}
          onQuote={(text) => {
            setSelection(null);
            quote(text, { kind: "file", artifactId: a.id });
          }}
        />
      )}
    </div>
  );
}
