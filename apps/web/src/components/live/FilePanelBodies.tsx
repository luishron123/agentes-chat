import { type ArtifactDetail, useArtifact } from "@agenteschat/client";
import { Button, Menu, MenuItem, Spinner } from "@agenteschat/ui";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FrameQuoteBar,
  QUOTABLE,
  QUOTE_ROOT,
  QUOTE_SOURCE,
  QuotableHere,
  QuoteSelectionBar,
} from "@/chat/QuoteSelection";
import { useArtifactDownload } from "@/components/artifacts/ArtifactActions";
import { type FrameSelection, HtmlFrame } from "@/components/artifacts/HtmlFrame";
import { useArtifactViewer } from "@/components/artifacts/viewer-context";
import { LiveBlock } from "@/components/blocks/LiveBlock";
import { SpecBlock } from "@/components/blocks/SpecBlock";
import { useOrg } from "@/components/org-context";
import type { LivePanelControls } from "./LiveHeader";
import "./file-panel.css";

/**
 * What else opens in the panel beside a conversation (`FilePanel`) besides a live file: an interactive panel
 * (`BlockBeside`) and an agent's page (`PageBeside`), each under a bar of its own (the title, "…" for its versions and
 * downloads, ↗ for its window, ×). Words in them get "Citar" to the conversation beside (`LivePanelControls.onQuote`),
 * named for the file and linking it, as a live file's do there. Esc in the panel closes it (`FilePanel`), after the
 * Citar bar; an Esc pressed in a page's frame reaches it too.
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
      <span className="ac-acts">
        {acts}
        {artifact && (
          <Menu
            align="end"
            label={t("blocks.more")}
            trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={t("blocks.more")} />}
          >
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
          </Menu>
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
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          aria-label={t("blocks.closeBig")}
          title={t("blocks.closeBig")}
          onClick={controls.onClose}
        />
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
      <div ref={root} className="lf-side-item__body" {...(a ? { [QUOTE_ROOT]: a.id } : {})}>
        {!a || !block ? (
          <div className="live-block live-block--loading lf-side-item__card" aria-busy="true">
            <Spinner />
            <span>{t("blocks.building")}</span>
          </div>
        ) : (
          <QuotableHere.Provider value={quotable}>
            <div
              className={quotable ? `live-block lf-side-item__card ${QUOTABLE}` : "live-block lf-side-item__card"}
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
      {a && quote && (
        <QuoteSelectionBar
          root={root}
          enabled={quotable}
          onQuote={({ text }) => quote({ id: a.id, title: a.title }, text)}
        />
      )}
    </div>
  );
}

/**
 * An agent's page beside its conversation, filling the panel under its bar, isolated as everywhere (`HtmlFrame`).
 * Words selected in it get "Citar" (`FrameQuoteBar`); `acts` go in the bar before "…".
 */
export function PageBeside({ fileId, version, controls, acts }: BesideProps & { acts?: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const a = useArtifact(org.id, fileId, version).data;
  const [selection, setSelection] = useState<FrameSelection | null>(null);
  const page = a?.content.kind === "html" ? a.content.html : null;
  const title = a?.title || t("live.conversation.untitled");
  const quote = controls.onQuote;
  const dismiss = () => {
    selection?.clear();
    setSelection(null);
  };
  return (
    <div className="lf-side-item">
      <Bar artifact={a} title={title} version={version} controls={controls} acts={acts} />
      <div className="lf-side-item__page">
        {a && page !== null ? (
          <HtmlFrame
            html={page}
            title={t("artifacts.htmlFrame", { title })}
            className="lf-side-item__frame"
            {...(quote ? { onSelection: setSelection } : {})}
          />
        ) : (
          <Loading label={t("live.shell.loading")} />
        )}
      </div>
      {a && quote && (
        <FrameQuoteBar
          selection={selection}
          onDismiss={dismiss}
          onQuote={(text) => {
            setSelection(null);
            quote({ id: a.id, title: a.title }, text);
          }}
        />
      )}
    </div>
  );
}
