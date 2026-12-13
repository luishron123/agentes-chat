import { useApi, useArtifactVersions, useThreadMessages } from "@agenteschat/client";
import { previewKind } from "@agenteschat/client/lib/files";
import { whenAt } from "@agenteschat/client/lib/format";
import { Button, Dialog, DialogBody, DialogFooter, Input, Segmented, Spinner, Textarea } from "@agenteschat/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Mark, mediaPinsOf } from "@/components/live/media/marks";
import { useOrg } from "@/components/org-context";
import type { Comparison, FileRef } from "./CompareHost";
import {
  type Decision,
  line,
  type MediaFile,
  type Pair,
  requestText,
  type Side,
  sides,
  stamp,
  tick,
  usable,
} from "./decision";
import { Picker } from "./Picker";
import { PicturePair } from "./PicturePair";
import { type Cursor, type Seek, VideoPair } from "./VideoPair";
import "./compare.css";

type Fault = "gone" | "mismatch" | "stale" | "copy" | "location";
type Region = { side: Side; mark: Mark };

function Caption({ file, side }: { file: MediaFile; side: Side }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const current = file.version === file.shownVersion;
  const history = useArtifactVersions(org.id, current ? null : file.id);
  const date = current ? file.updatedAt : history.data?.find((v) => v.version === file.shownVersion)?.createdAt;
  return (
    <header className="compare-current">
      <b title={file.title}>
        {side} · {file.title}
      </b>
      <span>
        v{file.shownVersion}
        {date && ` · ${whenAt(t, i18n.language, date)}`}
      </span>
    </header>
  );
}

/** Read existing pins only. Looking at a comparison does not create a file conversation or resolve a comment. */
function Comments({
  file,
  side,
  visit,
}: {
  file: MediaFile;
  side: Side;
  visit: (where: { side: Side; time?: number; mark?: Mark }) => void;
}) {
  const { org } = useOrg();
  const messages = useThreadMessages(org.id, file.conversation?.channelId, file.conversation?.rootId ?? "");
  const pins = mediaPinsOf(messages.data ?? [], file.id, file.shownVersion).filter(
    (p) => p.selection.version === file.shownVersion || (p.selection.version === undefined && file.version === 1),
  );
  if (!pins.length || messages.isError) return null;
  return (
    <div className="compare-notes">
      {pins.map(({ message, selection, resolved, n }) => (
        <Button
          key={message.id}
          wrap
          size="sm"
          variant="ghost"
          icon={resolved ? "check" : "comment"}
          onClick={() =>
            visit({
              side,
              ...(selection.time !== undefined ? { time: selection.time } : {}),
              ...(selection.mark ? { mark: selection.mark } : {}),
            })
          }
        >
          <span>
            {side} · #{n} {selection.time !== undefined ? tick(selection.time) : ""} {message.body}
          </span>
        </Button>
      ))}
    </div>
  );
}

export function CompareDialog({ target, close }: { target: Comparison; close: () => void }) {
  const { org } = useOrg();
  const api = useApi();
  const { t } = useTranslation();
  const [source, setSource] = useState<MediaFile | null>(null);
  const [pair, setPair] = useState<Pair<MediaFile> | null>(null);
  const [busy, setBusy] = useState(true);
  const [fault, setFault] = useState<Fault>();
  const [side, setSide] = useState<Side>("B");
  const [base, setBase] = useState<Side>("B");
  const [seek, setSeek] = useState<Seek | null>(null);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [area, setArea] = useState<Region | null>(null);
  const [note, setNote] = useState("");
  const nextItem = useRef(0);
  const [items, setItems] = useState<(Decision & { id: number })[]>([]);
  const [draft, setDraft] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [review, setReview] = useState(false);
  const [discard, setDiscard] = useState<"back" | "restart" | null>(null);
  const serial = useRef(0);
  const text = useRef<HTMLTextAreaElement>(null);
  const loaded = useCallback(
    async ({ id, version }: FileRef) => {
      const a = await api.artifacts.get(org.id, id, version);
      if (a.id !== id || a.shownVersion !== version || !usable(a)) return null;
      return a;
    },
    [api, org.id],
  );
  const open = useCallback(() => {
    const run = ++serial.current;
    setFault(undefined);
    setBusy(true);
    void loaded(target)
      .then((a) => {
        if (serial.current !== run) return;
        setSource(a);
        if (!a) setFault("mismatch");
      })
      .catch(() => {
        if (serial.current === run) setFault("gone");
      })
      .finally(() => {
        if (serial.current === run) setBusy(false);
      });
  }, [target, loaded]);
  useLayoutEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  useEffect(open, [open]);
  useEffect(() => {
    if (review) text.current?.focus();
  }, [review]);
  const pick = async (ref: FileRef) => {
    if (!source || busy) return;
    const run = ++serial.current;
    setFault(undefined);
    setBusy(true);
    try {
      const [A, B] = await Promise.all([loaded(ref), loaded(target)]);
      if (run !== serial.current) return;
      if (
        !A ||
        !B ||
        (A.id === B.id && A.shownVersion === B.shownVersion) ||
        previewKind(A.content.contentType) !== previewKind(B.content.contentType)
      ) {
        setFault("mismatch");
        return;
      }
      setPair({ A, B });
    } catch {
      if (run === serial.current) setFault("gone");
    } finally {
      if (run === serial.current) setBusy(false);
    }
  };
  const video = pair && previewKind(pair.B.content.contentType) === "video";
  const add = (action: Decision["action"]) => {
    if (busy || (action === "correct" && !note.trim())) return;
    const at = video && cursor?.side === side ? cursor : null;
    const id = ++nextItem.current;
    setItems((curr) => [
      ...curr,
      {
        id,
        side,
        action,
        note: note.trim(),
        ...(at ? { from: at.time, ...(at.end !== undefined ? { to: at.end } : {}) } : {}),
        ...(!video && area?.side === side ? { mark: area.mark } : {}),
      },
    ]);
    setDraft(null);
    setNote("");
    setCopied(false);
    setArea(null);
    if (at) setSeek({ side, time: at.end ?? at.time });
  };
  // Never append links from a different conversation, even if this person can see both.
  const author = target.author;
  const local = pair && author && sides.every((s) => pair[s].channelId === author.channelId);
  const deliver = async (kind: "prepare" | "copy" | "append") => {
    if (!pair || busy || fault === "stale" || (kind !== "prepare" && !draft?.trim())) return;
    setFault(undefined);
    setBusy(true);
    const run = ++serial.current;
    try {
      const fresh = await Promise.all(sides.map((s) => loaded({ id: pair[s].id, version: pair[s].shownVersion })));
      if (run !== serial.current) return;
      if (fresh.some((v, i) => !v || stamp(v) !== stamp(i === 0 ? pair.A : pair.B))) {
        setFault("stale");
        return;
      }
      if (kind === "prepare") {
        setDraft(draft ?? requestText(t, org.id, pair, base, items));
        setReview(true);
      } else if (kind === "copy" && draft) {
        try {
          await navigator.clipboard.writeText(draft);
          if (run === serial.current) setCopied(true);
        } catch {
          if (run === serial.current) {
            text.current?.select();
            setFault("copy");
          }
        }
      } else if (kind === "append" && draft) {
        if (!local || !author || !fresh.every((a) => a?.channelId === author.channelId) || !author.append(draft)) {
          setFault("location");
          return;
        }
        close();
      }
    } catch {
      if (run === serial.current) setFault("gone");
    } finally {
      if (run === serial.current) setBusy(false);
    }
  };
  const restart = () => {
    setDiscard(null);
    setPair(null);
    setSource(null);
    setSide("B");
    setBase("B");
    setSeek(null);
    setArea(null);
    setCursor(null);
    setItems([]);
    setDraft(null);
    setNote("");
    setReview(false);
    setCopied(false);
    open();
  };
  const options = sides.map((value) => ({ value, label: value }));
  const header = (s: Side) => pair && <Caption file={pair[s]} side={s} />;
  const dirty = Boolean(!copied && (items.length || note || draft));
  const visit = ({ side: s, time, mark }: { side: Side; time?: number; mark?: Mark }) => {
    setSide(s);
    if (time !== undefined) setSeek({ side: s, time });
    if (mark) setArea({ side: s, mark });
  };
  return (
    <Dialog
      open
      title={t("reviewTools.compareTitle")}
      onOpenChange={(v) => {
        if (!v) close();
      }}
      unsaved={dirty}
      size={pair && !review ? "full" : "md"}
    >
      <DialogBody>
        <div className="compare">
          {!source && busy && <Spinner />}
          {!source && !busy && <Button onClick={open}>{t("common.retry")}</Button>}
          {source && !pair && <Picker file={source} target={target} pick={pick} busy={busy} />}
          {pair && !review && (
            <>
              <div className="compare-bar">
                {!dirty && (
                  <Button variant="ghost" disabled={busy} onClick={restart}>
                    {t("common.back")}
                  </Button>
                )}
                <span>{t("reviewTools.editSide")}</span>
                <Segmented label={t("reviewTools.editSide")} value={side} options={options} onValueChange={setSide} />
                <span>{t("reviewTools.base")}</span>
                <Segmented
                  label={t("reviewTools.base")}
                  value={base}
                  options={options}
                  onValueChange={(s) => {
                    setBase(s);
                    setDraft(null);
                    setCopied(false);
                  }}
                />
              </div>
              {video ? (
                <VideoPair files={pair} side={side} choose={setSide} seek={seek} report={setCursor} header={header} />
              ) : (
                <PicturePair files={pair} side={side} choose={setSide} area={setArea} mark={area} header={header} />
              )}
              <div className="compare-bar">
                <Input
                  value={note}
                  disabled={busy}
                  onChange={(e) => {
                    setNote(e.currentTarget.value);
                    setCopied(false);
                  }}
                  aria-label={t("reviewTools.note")}
                  placeholder={t("reviewTools.note")}
                />
                {(["keep", "use", "correct"] as const).map((action) => (
                  <Button
                    key={action}
                    disabled={busy || (action === "correct" && !note.trim())}
                    onClick={() => add(action)}
                  >
                    {t(`reviewTools.${action}`)} {side}
                  </Button>
                ))}
              </div>
              {items.length > 0 && (
                <ol className="compare-notes">
                  {items.map((item) => (
                    <li key={item.id}>
                      <Button
                        size="sm"
                        variant="ghost"
                        wrap
                        onClick={() =>
                          visit({
                            side: item.side,
                            ...(item.from !== undefined ? { time: item.from } : {}),
                            ...(item.mark ? { mark: item.mark } : {}),
                          })
                        }
                      >
                        <span>{line(t, item)}</span>
                      </Button>
                      <Button
                        size="sm"
                        icon="dash"
                        variant="ghost"
                        iconOnly
                        aria-label={t("reviewTools.removeNote")}
                        disabled={busy}
                        onClick={() => {
                          setItems((curr) => curr.filter((v) => v !== item));
                          setDraft(null);
                          setCopied(false);
                        }}
                      />
                    </li>
                  ))}
                </ol>
              )}
              {sides.map((s) => (
                <Comments key={s} file={pair[s]} side={s} visit={visit} />
              ))}
            </>
          )}
          {pair && review && draft !== null && (
            <>
              <Textarea
                ref={text}
                rows={10}
                value={draft}
                readOnly={busy || !!discard}
                aria-label={t("reviewTools.draft")}
                onChange={(e) => {
                  setDraft(e.currentTarget.value);
                  setCopied(false);
                }}
              />
              <p>{t(!local && author ? "reviewTools.otherChat" : "reviewTools.noSend")}</p>
            </>
          )}
          {fault && (
            <div role="alert">
              {t(
                fault === "gone"
                  ? "common.gone"
                  : fault === "mismatch"
                    ? "reviewTools.mismatch"
                    : fault === "stale"
                      ? "reviewTools.stale"
                      : fault === "location"
                        ? "reviewTools.notHere"
                        : "reviewTools.manualCopy",
              )}
              {fault === "stale" && !discard && (
                <Button onClick={() => (dirty ? setDiscard("restart") : restart())}>{t("reviewTools.restart")}</Button>
              )}
            </div>
          )}
        </div>
      </DialogBody>
      {pair && (
        <DialogFooter note={discard ? <span role="status">{t("common.discardChanges")}</span> : undefined}>
          {discard ? (
            <>
              <Button onClick={() => setDiscard(null)}>{t("common.keepEditing")}</Button>
              <Button
                variant="danger"
                onClick={() => {
                  if (discard === "restart") return restart();
                  setDiscard(null);
                  setDraft(null);
                  setReview(false);
                  setCopied(false);
                }}
              >
                {t("common.discard")}
              </Button>
            </>
          ) : review ? (
            <>
              <Button
                variant="ghost"
                disabled={busy || fault === "stale"}
                onClick={() => {
                  if (!copied && draft !== requestText(t, org.id, pair, base, items)) setDiscard("back");
                  else setReview(false);
                }}
              >
                {t("common.back")}
              </Button>
              <Button
                disabled={busy || !draft?.trim() || fault === "stale"}
                variant={!local ? "primary" : "default"}
                onClick={() => void deliver("copy")}
              >
                {t(copied ? "common.copied" : "common.copy")}
              </Button>
              {local && (
                <Button
                  disabled={busy || !draft?.trim() || fault === "stale"}
                  variant="primary"
                  onClick={() => void deliver("append")}
                >
                  {t("reviewTools.toChat")}
                </Button>
              )}
            </>
          ) : (
            <Button
              variant="primary"
              disabled={busy || !items.length || !!note.trim() || fault === "stale"}
              onClick={() => void deliver("prepare")}
            >
              {t("reviewTools.prepare")}
            </Button>
          )}
        </DialogFooter>
      )}
    </Dialog>
  );
}
