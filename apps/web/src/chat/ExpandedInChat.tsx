import { useArtifact } from "@agenteschat/client";
import { Button, Menu, MenuItem, Spinner } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { QUOTABLE, QUOTE_SOURCE, QuotableHere } from "@/chat/QuoteSelection";
import { useArtifactDownload } from "@/components/artifacts/ArtifactActions";
import { useArtifactViewer } from "@/components/artifacts/viewer-context";
import { LiveBlock } from "@/components/blocks/LiveBlock";
import { SpecBlock } from "@/components/blocks/SpecBlock";
import { useOrg } from "@/components/org-context";
import { useEscClose } from "@/hooks/useEscClose";
import type { ExpandedItem } from "./expand";
import "./expanded.css";

/**
 * A panel a message carries, opened large in its conversation (`ExpandInChatContext`): over the messages' area alone,
 * the conversation's header and composer free around it, the list kept under it as it was. Its bar: the title, "…"
 * (open it in a window, its versions there, download) and ×; Esc closes it too, after "Citar"'s bar and before a
 * thread's panel it is in. Its words quote into this conversation's composer, as from its message (`data-message-id`).
 */
export function ExpandedInChat({ item, onClose }: { item: ExpandedItem; onClose: () => void }) {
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
    <section className="chat-expanded" data-message-id={item.messageId} aria-label={title}>
      <header className="chat-expanded__bar">
        <b className="chat-expanded__title" title={title}>
          {title}
        </b>
        <span className="ac-acts">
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
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="close"
            aria-label={t("blocks.closeBig")}
            title={t("blocks.closeBig")}
            onClick={onClose}
          />
        </span>
      </header>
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
    </section>
  );
}
