import type { Artifact, ArtifactContent, ArtifactFileContent } from "@agenteschat/client";
import { isLiveFileKind, useArtifact } from "@agenteschat/client";
import { parsePatch, patchCounts } from "@agenteschat/client/lib/artifacts";
import { previewKind, stillAt, videoClock } from "@agenteschat/client/lib/files";
import { cx, useNearScreen } from "@agenteschat/ui";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { FileAudio } from "@/components/artifacts/FileAudio";
import { MAX_THUMB_BYTES, usePreviewUrl } from "@/components/artifacts/FileView";
import { MermaidDiagram } from "@/components/artifacts/Mermaid";
import { PdfCover } from "@/components/artifacts/PdfCover";
import { LiveCover } from "@/components/live/LiveCover";
import { useOrg } from "@/components/org-context";

const DOC_LINES = 8;
const TABLE_ROWS = 5;
const TABLE_COLS = 4;
const DIFF_LINES = 9;
/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the frame at the video's moment is there to draw. */
const HAVE_CURRENT_DATA = 2;

type PreviewSize = "xs" | "sm" | "md" | "lg";

const extensionOf = (name: string) => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? "").slice(0, 4).toUpperCase();

/**
 * A real preview of a Drive item: the first
 * lines of a document, a mini table, the diff's first lines, the diagram,
 * a page's frame, an image's thumbnail, a video's frame, a PDF's sheet or the file's type.
 * Scales with its box (container units). Neutral placeholder until loaded.
 * `player`: an audio file plays right here (only where the preview sits in no button of its own: the Drive's card).
 * `xs`: a face's size (a side column's row), square, drawn as `sm` is.
 */
export function DrivePreview({
  artifact,
  size = "md",
  player = false,
}: {
  artifact: Artifact;
  size?: PreviewSize;
  player?: boolean;
}) {
  const { org } = useOrg();
  const ref = useRef<HTMLDivElement>(null);
  const seen = useNearScreen(ref);
  // At its exact version: never stale, and shared by every card of that version. A live file's preview is its head's
  // (ADR 0196 §7), which changes between versions: the latest.
  const live = isLiveFileKind(artifact.kind);
  const query = useArtifact(org.id, seen || size === "lg" ? artifact.id : null, live ? undefined : artifact.version);
  const content = query.data?.content;
  // A sound this browser can't play falls back to its type tile, as the viewer does.
  const [audioFailed, setAudioFailed] = useState(false);
  const audio = player && !audioFailed && content?.kind === "file" && previewKind(content.contentType) === "audio";
  return (
    <div
      ref={ref}
      className={cx("drive-pv", `drive-pv--${size}`, !content && "drive-pv--loading", audio && "drive-pv--audio")}
      data-kind={artifact.kind}
      aria-hidden={audio ? undefined : "true"}
    >
      {content && (
        <PreviewBody
          content={content}
          artifact={artifact}
          size={size}
          onAudioFailed={audio ? () => setAudioFailed(true) : undefined}
        />
      )}
    </div>
  );
}

function PreviewBody({
  content,
  artifact,
  size,
  onAudioFailed,
}: {
  content: ArtifactContent;
  artifact: Artifact;
  size: PreviewSize;
  /** Given: an audio file plays here, and this hears that it can't. */
  onAudioFailed?: () => void;
}) {
  const { t } = useTranslation();
  // The small list thumbnail stays simple: diagrams and pages by their shape.
  switch (content.kind) {
    case "table": {
      const cols = content.columns.slice(0, TABLE_COLS);
      return (
        <div className="drive-pv__sheet drive-pv__table">
          <table>
            <thead>
              <tr>
                {cols.map((c, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static preview
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {content.rows.slice(0, TABLE_ROWS).map((r, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static preview
                <tr key={i}>
                  {cols.map((_, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: static preview
                    <td key={j}>{r[j] ?? ""}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "diff": {
      const first = content.files[0];
      const total = content.files.reduce(
        (sum, f) => {
          const c = patchCounts(f.patch);
          return { added: sum.added + c.added, removed: sum.removed + c.removed };
        },
        { added: 0, removed: 0 },
      );
      return (
        <div className="drive-pv__sheet drive-pv__code">
          <div className="drive-pv__file">
            <span>{first?.path}</span>
            <em className="tabular">{t("artifacts.counts", total)}</em>
          </div>
          {(first ? parsePatch(first.patch) : []).slice(0, DIFF_LINES).map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static preview
            <code key={i} className="drive-pv__line" data-line={l.kind}>
              {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : l.kind === "same" ? "  " : ""}
              {l.text}
            </code>
          ))}
        </div>
      );
    }
    case "diagram":
      return size === "sm" || size === "xs" ? (
        <span className="drive-pv__glyph drive-pv__glyph--diagram" />
      ) : (
        <div className="drive-pv__diagram">
          <MermaidDiagram
            source={content.mermaid}
            label={t("artifacts.diagramLabel", { title: artifact.title })}
            compact
          />
        </div>
      );
    case "html":
    case "block":
    case "poll":
    case "choices":
      return <PageSketch title={artifact.title} />;
    case "file":
      return <FilePreview content={content} artifact={artifact} onAudioFailed={onAudioFailed} />;
    // Live files (ADR 0196 §7), documents too (ADR 0200): drawn from the preview the server keeps.
    case "document":
    case "spreadsheet":
    case "slides":
    case "canvas":
      return <LiveCover content={content} fileId={artifact.id} size={size === "xs" ? "sm" : size} />;
  }
}

/** A page drawn as a browser window with its title: an agent's page, a block, an HTML file. */
function PageSketch({ title }: { title: string }) {
  return (
    <div className="drive-pv__sheet drive-pv__browser">
      <span className="drive-pv__bar">
        <i />
        <i />
        <i />
      </span>
      <span className="drive-pv__hero">{title}</span>
      <span className="drive-pv__blocks">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

function FilePreview({
  content,
  artifact,
  onAudioFailed,
}: {
  content: ArtifactFileContent;
  artifact: Artifact;
  onAudioFailed?: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const kind = previewKind(content.contentType);
  const image = kind === "image" && content.size <= MAX_THUMB_BYTES;
  const { url, failed } = usePreviewUrl(artifact.id, artifact.version, content.contentType, image);
  const ext = extensionOf(content.name) || t("drive.fileBadge");
  if (image && !failed) return url ? <img src={url} alt="" /> : null;
  if (previewKind(content.contentType, content.name) === "page")
    return (
      <>
        <PageSketch title={artifact.title} />
        <span className="drive-pv__tag">{ext}</span>
      </>
    );
  if (kind === "pdf" || content.text !== undefined) {
    const lines =
      content.text
        ?.split("\n")
        .filter((l) => l.trim())
        .slice(0, DOC_LINES) ?? [];
    const paper = (
      <div className="drive-pv__sheet drive-pv__paper">
        {lines.length > 0
          ? lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static preview
              <span key={i} className="drive-pv__p">
                {l}
              </span>
            ))
          : [64, 38, 96, 90, 94, 70, 92, 60].map((w, i) => (
              <i
                key={w}
                className={i === 0 ? "drive-pv__ln drive-pv__ln--h" : "drive-pv__ln"}
                style={{ width: `${w}%` }}
              />
            ))}
      </div>
    );
    return (
      <>
        {kind === "pdf" ? (
          <PdfCover
            src={api.artifacts.fileUrl(org.id, artifact.id, { version: artifact.version })}
            label={t("files.pdfFrame", { title: artifact.title })}
            fallback={paper}
          />
        ) : (
          paper
        )}
        <span className="drive-pv__tag">{ext}</span>
      </>
    );
  }
  const glyph = (
    <span className="drive-pv__glyph">
      <span className="drive-pv__ext">{ext}</span>
    </span>
  );
  if (kind === "video")
    return (
      <VideoCover
        key={JSON.stringify([org.id, artifact.id, artifact.version])}
        src={api.artifacts.fileUrl(org.id, artifact.id, { version: artifact.version })}
        fallback={glyph}
      />
    );
  if (!onAudioFailed) return glyph;
  return (
    <>
      {glyph}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keeps the card's own press and drag off the player */}
      <div
        className="drive-pv__audio"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        // The card drags into folders: a press on the wave (to seek) drags nothing.
        draggable
        onDragStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <FileAudio
          artifactId={artifact.id}
          version={artifact.version}
          content={content}
          fallback={null}
          onFailed={onAudioFailed}
        />
      </div>
    </>
  );
}

/**
 * A video's cover: its frame a moment in (`stillAt`, the one the phone's card shows), drawn by the browser from the
 * download with metadata preloading and byte ranges, and its length on the tag, as the chat's tile
 * shows it (the card's kind already says it is a video). The frame fades in over its type's tile once drawn; the tile
 * stays alone when this browser can't play it. It never plays here: a click opens the viewer, as a picture's does.
 */
function VideoCover({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [length, setLength] = useState(0);
  if (failed) return fallback;
  // Shown once the frame it went to is there, never one on the way (the first is often black).
  const settle = (v: HTMLVideoElement) => {
    if (!v.seeking && v.readyState >= HAVE_CURRENT_DATA) setDrawn(true);
  };
  return (
    <>
      {fallback}
      <video
        className="drive-pv__video"
        data-drawn={drawn || undefined}
        // `#t`: Safari draws no frame before it plays otherwise (as the chat's tile).
        src={`${src}#t=0.001`}
        preload="metadata"
        muted
        playsInline
        disablePictureInPicture
        disableRemotePlayback
        tabIndex={-1}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          // A recording with no length in its header (a browser's own WebM) keeps its first frame.
          if (!Number.isFinite(v.duration)) return;
          setLength(v.duration);
          const at = stillAt(v.duration);
          if (at > v.currentTime) {
            try {
              v.currentTime = at;
            } catch {
              // A non-seekable clip can still supply a first frame.
              settle(v);
            }
          }
        }}
        onLoadedData={(e) => settle(e.currentTarget)}
        onSeeked={(e) => settle(e.currentTarget)}
        onCanPlay={(e) => settle(e.currentTarget)}
        onError={() => setFailed(true)}
      />
      {length > 0 && <span className="drive-pv__tag tabular">{videoClock(length)}</span>}
    </>
  );
}
