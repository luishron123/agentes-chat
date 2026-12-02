import { type Artifact, isLiveFileKind } from "@agenteschat/client";
import { EmptyState, Spinner } from "@agenteschat/ui";
import { type ComponentType, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { DocumentEditor } from "@/components/live/document";
import type { LiveEditorProps } from "@/components/live/editor";
import { Spreadsheet } from "@/components/live/spreadsheet";
import { useLiveRoomWeb } from "@/components/live/useLiveRoomWeb";
import { useOrg } from "@/components/org-context";
import type { ExpandableFileKind } from "./expand";
import "@/components/live/live.css";

/** The editor of each kind that opens large in a conversation. */
const EDITORS: Record<ExpandableFileKind, ComponentType<LiveEditorProps>> = {
  document: DocumentEditor,
  spreadsheet: Spreadsheet,
};

const noop = () => {};

/**
 * A live file's editor inside a conversation (`ExpandedInChat`): the file as it is now, everyone editing it at once as
 * on its page, read only where this person may only see it. "Citar" on its words goes to `onQuote` (the
 * conversation's composer); what is selected stays here (no "Sobre o trecho" over that composer, which belongs to the
 * file's own conversation). Loaded only when a file opens large (`lazy`), so a conversation never carries an editor.
 */
export default function ExpandedFile({
  artifact,
  kind,
  onQuote,
}: {
  artifact: Artifact;
  kind: ExpandableFileKind;
  onQuote: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const live = useLiveRoomWeb(org.id, artifact.id, { kind: isLiveFileKind(artifact.kind) ? artifact.kind : kind });
  // One function for the editor's whole life, calling the latest `onQuote`.
  const latest = useRef(onQuote);
  latest.current = onQuote;
  const quote = useCallback((text: string) => latest.current(text), []);
  const Editor = EDITORS[kind];
  if (live.status === "closed" && live.error !== null && !live.loaded)
    return <EmptyState size="panel" icon="alert" title={t("live.shell.failed.title")} />;
  if (!live.room || !live.loaded)
    return (
      <div className="chat-expanded__wait" aria-busy="true">
        <Spinner />
        <span>{t("live.shell.loading")}</span>
      </div>
    );
  return (
    <div className="lf-editor chat-expanded__editor" data-kind={kind}>
      <Editor
        room={live.room}
        orgId={org.id}
        artifact={artifact}
        readOnly={live.mode === "view"}
        locale={i18n.language}
        search={{}}
        onSearch={noop}
        following={null}
        onStopFollowing={noop}
        onSelection={noop}
        onQuote={quote}
      />
    </div>
  );
}
