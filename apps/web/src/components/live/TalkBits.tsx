import type {
  Artifact,
  ArtifactAuthor,
  ArtifactDetail,
  FileConversationRoot,
  LiveRef,
  LiveSelection,
  TalkKind,
  ThreadInfo,
} from "@agenteschat/client";
import {
  fileConversationOf,
  isMediaKind,
  MAX_LIVE_REF_COMMENT,
  MAX_LIVE_REFS,
  useApi,
  useArtifact,
  useThreadMessages,
} from "@agenteschat/client";
import { KIND_ICON } from "@agenteschat/client/lib/artifacts";
import { artifactPlace } from "@agenteschat/client/lib/drive";
import { formatInt, joinNames } from "@agenteschat/client/lib/format";
import type { OpenTarget } from "@agenteschat/client/lib/notifications";
import { Button, Icon } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useMaybeArtifactViewer } from "@/components/artifacts/viewer-context";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { TYPED_VALUES } from "@/i18n";
import { openLivePage } from "./open";
import { aboutParts, aboutWords, type PendingLiveComment, revealOnOpen, useFileTalk } from "./talk";
import "./talk.css";

/*
 * The pieces of a live file's conversation that the chat draws (ADR 0199): the quote over the composer, the line over
 * a message about part of a file, and where the file was made. Light on purpose: every conversation loads them.
 */

/** A file's icon by what its conversation is about: a live kind's, or a picture's, a video's or a PDF's (ADR 0208). */
export const talkIcon = (kind: TalkKind) =>
  kind === "image" ? "image" : kind === "video" ? "video" : kind === "pdf" ? "file" : KIND_ICON[kind];

/**
 * The app's picture of a comment's place, small (ADR 0208): over the composer while it is written (`src`), on the
 * comment's line after (the file's picture `crop`).
 */
export function MarkThumb({ src }: { src: string }) {
  return (
    <span className="lf-thumb" aria-hidden="true">
      <img src={src} alt="" draggable={false} />
    </span>
  );
}

/** "Sobre C2:D6 em Custos" over the composer, as "Respondendo a" looks; × drops it. */
export function LiveQuoteBar({
  kind,
  selection,
  thumb,
  onDrop,
}: {
  kind: TalkKind;
  selection: LiveSelection;
  /** A picture's, a video's or a PDF's comment: the app's picture of the place. */
  thumb?: string | null;
  onDrop: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="composer-quote lf-quote" role="note">
      {thumb ? <MarkThumb src={thumb} /> : <Icon name={talkIcon(kind)} size={16} />}
      <span className="composer-quote__who">{aboutWords(t, kind, selection)}</span>
      <button type="button" className="composer-reply__close" aria-label={t("live.conversation.drop")} onClick={onDrop}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/**
 * The line over a message about part of a file (`meta.liveRef`), where "Respondendo a" goes: the kind's icon, what in
 * bold, where quietly. A click selects it in the file open beside the conversation, or opens the file there.
 */
export function LiveRefLine({ liveRef }: { liveRef: LiveRef }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const api = useApi();
  const talk = useFileTalk();
  const viewer = useMaybeArtifactViewer();
  const { what, where } = aboutParts(t, liveRef);
  const crop = liveRef.selection?.crop;
  const open = () => {
    if (talk?.artifactId === liveRef.artifactId) {
      if (liveRef.selection) talk.reveal(liveRef.selection);
      return;
    }
    if (liveRef.selection) revealOnOpen(liveRef.artifactId, liveRef.selection);
    // A picture, a video or a PDF opens in the viewer with its comments, at this one (ADR 0208).
    if (viewer && isMediaKind(liveRef.kind)) viewer.open(liveRef.artifactId, undefined, undefined, {});
    else openLivePage(navigate, org.id, liveRef.artifactId);
  };
  return (
    <button
      type="button"
      className="msg-quote lf-about"
      aria-label={t("live.conversation.aboutLine", { what, where })}
      onClick={open}
    >
      {crop && isMediaKind(liveRef.kind) ? (
        <MarkThumb src={api.live.assetUrl(org.id, liveRef.artifactId, crop)} />
      ) : (
        <Icon name={talkIcon(liveRef.kind)} size={14} />
      )}
      <span className="msg-quote__who" aria-hidden="true">
        {what}
      </span>
      <span className="msg-quote__excerpt" aria-hidden="true">
        {where}
      </span>
    </button>
  );
}

/**
 * Pending document comments waiting above the conversation's composer ("N comentários"): expands to review, reveal,
 * edit or remove each item before sending all of them in a single message (`meta.liveRefs`, ADR 0199 addendum).
 */
export function LiveCommentsBar({
  comments,
  onReveal,
  onUpdate,
  onRemove,
}: {
  comments: readonly PendingLiveComment[];
  onReveal: (selection: LiveSelection) => void;
  onUpdate?: (id: string, comment: string) => void;
  onRemove?: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const editAreaRef = useRef<HTMLTextAreaElement>(null);
  const editBtnRefs = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusId = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (editingId) {
      const area = editAreaRef.current;
      if (!area) return;
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
      return;
    }
    const targetId = returnFocusId.current;
    if (targetId) {
      returnFocusId.current = null;
      editBtnRefs.current.get(targetId)?.focus();
    }
  }, [editingId]);

  if (comments.length === 0) return null;
  const atLimit = comments.length >= MAX_LIVE_REFS;

  const startEdit = (item: PendingLiveComment) => {
    returnFocusId.current = null;
    setEditingId(item.id);
    setDraft(item.comment);
  };

  const cancelEdit = () => {
    returnFocusId.current = editingId;
    setEditingId(null);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const trimmed = draft.trim();
    if (!trimmed || trimmed.length > MAX_LIVE_REF_COMMENT) return;
    returnFocusId.current = editingId;
    onUpdate?.(editingId, trimmed);
    setEditingId(null);
    setDraft("");
  };

  return (
    <section className="lf-comments-bar" aria-label={t("live.doc.comments.count", { count: comments.length })}>
      <button
        type="button"
        className="lf-comments-bar__head"
        aria-expanded={open}
        aria-label={t("live.doc.comments.toggle")}
        onClick={() => setOpen((was) => !was)}
      >
        <Icon name="message" size={14} />
        <span className="lf-comments-bar__title">{t("live.doc.comments.count", { count: comments.length })}</span>
        <span className="lf-comments-bar__cap" data-limit={atLimit || undefined}>
          {`${formatInt(i18n.language, comments.length)} / ${formatInt(i18n.language, MAX_LIVE_REFS)}`}
        </span>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={14} className="lf-comments-bar__chev" />
      </button>
      {open && (
        <ol className="lf-comments-bar__list">
          {comments.map((item, idx) => {
            const editing = editingId === item.id;
            const excerpt = item.selection.text ? `“${item.selection.text}”` : item.selection.label;
            const len = draft.trim().length;
            const tooLong = len > MAX_LIVE_REF_COMMENT;
            return (
              <li key={item.id} className="lf-comments-bar__item">
                <div className="lf-comments-bar__row">
                  <button
                    type="button"
                    className="lf-comments-bar__ref"
                    aria-label={t("live.doc.comments.itemLabel", { n: idx + 1, what: excerpt })}
                    onClick={() => onReveal(item.selection)}
                  >
                    <span className="lf-comments-bar__num">{idx + 1}</span>
                    <span className="lf-comments-bar__excerpt">{excerpt}</span>
                  </button>
                  <div className="lf-comments-bar__acts">
                    {onUpdate && !editing && (
                      <button
                        ref={(el) => {
                          if (el) editBtnRefs.current.set(item.id, el);
                          else editBtnRefs.current.delete(item.id);
                        }}
                        type="button"
                        className="lf-comments-bar__icon"
                        aria-label={t("live.doc.comments.edit")}
                        onClick={() => startEdit(item)}
                      >
                        <Icon name="edit" size={14} />
                      </button>
                    )}
                    {onRemove && (
                      <button
                        type="button"
                        className="lf-comments-bar__icon"
                        aria-label={t("live.doc.comments.remove")}
                        onClick={() => {
                          if (editing) setEditingId(null);
                          onRemove(item.id);
                        }}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </div>
                </div>
                {editing ? (
                  <div className="lf-comments-bar__edit" data-esc-layer="">
                    <textarea
                      ref={editAreaRef}
                      className="lf-comments-bar__textarea"
                      rows={2}
                      value={draft}
                      aria-label={t("live.doc.comments.edit")}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelEdit();
                        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          commitEdit();
                        }
                      }}
                    />
                    <div className="lf-comments-bar__edit-foot">
                      <span className="lf-comments-bar__count" data-error={tooLong || undefined}>
                        {tooLong
                          ? t("live.doc.comments.tooLong", { max: formatInt(i18n.language, MAX_LIVE_REF_COMMENT) })
                          : `${formatInt(i18n.language, len)} / ${formatInt(i18n.language, MAX_LIVE_REF_COMMENT)}`}
                      </span>
                      <div className="lf-comments-bar__edit-acts">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={cancelEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEdit();
                            }
                          }}
                        >
                          {t("common.cancel")}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={len === 0 || tooLong}
                          onClick={commitEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEdit();
                            }
                          }}
                        >
                          {t("live.doc.comments.save")}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="lf-comments-bar__body">{item.comment}</p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * A sent message's batch of commented passages (`meta.liveRefs`, ADR 0199 addendum): numbered list where clicking any
 * passage reveals and lights it in the open document (or opens the document there).
 */
export function LiveRefsList({ liveRefs }: { liveRefs: readonly LiveRef[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const talk = useFileTalk();
  const viewer = useMaybeArtifactViewer();
  if (liveRefs.length === 0) return null;

  const openRef = (ref: LiveRef) => {
    if (talk?.artifactId === ref.artifactId) {
      if (ref.selection) talk.reveal(ref.selection);
      return;
    }
    if (ref.selection) revealOnOpen(ref.artifactId, ref.selection);
    if (viewer && isMediaKind(ref.kind)) viewer.open(ref.artifactId, undefined, undefined, {});
    else openLivePage(navigate, org.id, ref.artifactId);
  };

  return (
    <ol className="lf-batch" aria-label={t("live.doc.comments.count", { count: liveRefs.length })}>
      {liveRefs.map((ref, idx) => {
        const { what, where } = aboutParts(t, ref);
        const excerpt = ref.selection?.text ? `“${ref.selection.text}”` : what;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: sent batch comments are static and ordered
          <li key={`${ref.artifactId}-${idx}`} className="lf-batch__item">
            <button
              type="button"
              className="lf-batch__ref"
              aria-label={t("live.conversation.aboutLine", { what: excerpt, where })}
              onClick={() => openRef(ref)}
            >
              <span className="lf-batch__num">{idx + 1}</span>
              <span className="lf-batch__excerpt">{excerpt}</span>
            </button>
            {ref.comment && <p className="lf-batch__comment">{ref.comment}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** Where a file was made: by whom, and the conversation (a link while this person can open it). */
export interface MadeFrom {
  by: ArtifactAuthor;
  name: string;
  /** "conversa com Ana", "conversa no #eng"; null: made in the Drive. */
  place: string | null;
  link: OpenTarget | null;
  /** The uploaded file a document was opened from ("Plano.docx", ADR 0200); null for anything made here. */
  imported: string | null;
}

/** The upload a document came from (its preview says, ADR 0200), when the artifact at hand carries its content. */
function importedFrom(artifact: Artifact): string | null {
  const content = (artifact as Partial<ArtifactDetail>).content;
  return content?.kind === "document" ? (content.preview?.source?.name ?? null) : null;
}

export function useMadeFrom(artifact: Artifact | null | undefined): MadeFrom | null {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  if (!artifact) return null;
  const by = artifact.createdBy;
  const name = dir.authorName(by);
  const aud = artifact.audience;
  let place: string | null = null;
  if (artifact.channelId) {
    if (aud.kind === "channel") place = t("live.shell.meta.inChannel", { channel: aud.name });
    else if (aud.kind === "dm") {
      if (aud.between?.length) {
        place = t("live.shell.meta.between", {
          names: joinNames(
            aud.between.map((a) => dir.authorName(a)),
            t,
          ),
        });
      } else {
        // The DM's other side as its maker sees it: the agent made it in the DM with me, so it's my conversation.
        const other: ArtifactAuthor | null =
          aud.with && (aud.with.type !== by.type || aud.with.id !== by.id)
            ? aud.with
            : { type: "person", id: me.user.id };
        place = t("live.shell.meta.with", { name: dir.authorName(other) });
      }
    } else place = t("live.shell.meta.inConversation");
  }
  return { by, name, place, link: place ? artifactPlace(artifact) : null, imported: importedFrom(artifact) };
}

/** A link to a conversation (`OpenTarget`), in the house link style; its words come from `Trans`. */
function PlaceLink({ target, children }: { target: OpenTarget; children?: ReactNode }) {
  const { org } = useOrg();
  return (
    <Link
      to={target.to as never}
      params={{ orgId: org.id, ...("params" in target ? target.params : {}) } as never}
      search={(("search" in target && target.search) || {}) as never}
      className="ac-link"
    >
      {children}
    </Link>
  );
}

/**
 * "<b>Atlas</b> criou a partir da <a>conversa com Ana</a>", or "<b>Walter</b> imported it from <b>Plano.docx</b>": the
 * meta row's and the origin line's words.
 */
function MadeWords({
  made,
  i18nKey,
  plainKey,
  importedKey,
  what,
}: {
  made: MadeFrom;
  i18nKey: string;
  plainKey: string;
  importedKey: string;
  what?: string;
}) {
  const place: ReactNode = made.link ? <PlaceLink target={made.link} /> : <span />;
  if (made.imported) {
    return (
      <Trans
        i18nKey={importedKey as never}
        values={{ name: made.name, file: made.imported }}
        components={[<b key="name" />, <b key="file" />]}
        {...TYPED_VALUES}
      />
    );
  }
  return made.place ? (
    <Trans
      i18nKey={i18nKey as never}
      values={{ name: made.name, place: made.place, what }}
      components={[<b key="b" />, place]}
      {...TYPED_VALUES}
    />
  ) : (
    <Trans
      i18nKey={plainKey as never}
      values={{ name: made.name, what }}
      components={[<b key="b" />]}
      {...TYPED_VALUES}
    />
  );
}

/** The meta row's maker: "Atlas criou a partir da conversa com Ana". */
export function MadeFromWords({ made }: { made: MadeFrom }) {
  return (
    <MadeWords
      made={made}
      i18nKey="live.shell.meta.madeFrom"
      plainKey="live.shell.meta.made"
      importedKey="live.shell.meta.imported"
    />
  );
}

/**
 * At the top of a file's conversation (`chrome.top`): "Atlas criou este quadro a partir da conversa com Ana", the
 * task's "a partir de uma mensagem no #eng"; a document opened from a Word file: "Imported from Plano.docx by Walter".
 */
export function FileOrigin({ artifactId, kind }: { artifactId: string; kind: TalkKind }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const artifact = useArtifact(org.id, artifactId).data;
  const made = useMadeFrom(artifact);
  if (!made) return null;
  // A picture, a video or a PDF a person uploaded (ADR 0208): "Carla sent this PDF in the conversation in #finance".
  const sent = isMediaKind(kind) && made.by.type === "person";
  return (
    <p className="lf-origin ac-iconline">
      <Icon name="link" size={14} />
      <span>
        <MadeWords
          made={made}
          i18nKey={sent ? "live.conversation.origin.sentIn" : "live.conversation.origin.from"}
          plainKey={sent ? "live.conversation.origin.sent" : "live.conversation.origin.made"}
          importedKey="live.conversation.origin.imported"
          what={t(`live.conversation.this.${kind}` as "live.conversation.this.canvas")}
        />
      </span>
    </p>
  );
}

/** Whether a thread is a live file's conversation (its own channel, ADR 0199). */
export const isFileThread = (thread: Pick<ThreadInfo, "channelKind"> | null | undefined) =>
  String(thread?.channelKind ?? "") === "file";

/**
 * The file a conversation stands for (ADR 0199): the file open beside it, else what its root says. Null for any
 * other thread, and while a file's root is still on its way.
 */
export function useFileThread(thread: ThreadInfo | undefined): FileConversationRoot | null {
  const { org } = useOrg();
  const talk = useFileTalk();
  const file = isFileThread(thread);
  const own = Boolean(thread && talk?.rootId === thread.id);
  const messages = useThreadMessages(org.id, file && !own ? thread?.channelId : undefined, thread?.id ?? "");
  if (!thread || !file) return null;
  if (talk && own) return { artifactId: talk.artifactId, kind: talk.kind, title: talk.title };
  return fileConversationOf(messages.data?.find((m) => m.id === thread.id)?.meta);
}
