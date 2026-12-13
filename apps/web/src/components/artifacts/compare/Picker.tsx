import { keys, type Message, useArtifacts, useArtifactVersions } from "@agenteschat/client";
import { artifactRefs } from "@agenteschat/client/lib/artifacts";
import { previewKind, previewKindOfName } from "@agenteschat/client/lib/files";
import { whenAt } from "@agenteschat/client/lib/format";
import { Button, Input, Segmented, Spinner } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import type { Comparison, FileRef } from "./CompareHost";
import type { MediaFile } from "./decision";

interface Candidate extends FileRef {
  title: string;
  at: string;
}
export function Picker({
  file,
  target,
  pick,
  busy,
}: {
  file: MediaFile;
  target: Comparison;
  pick: (item: FileRef) => void;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const versions = useArtifactVersions(org.id, file.version > 1 ? file.id : null);
  const previous =
    versions.data?.filter((v) => v.version !== file.shownVersion).sort((a, b) => b.version - a.version) ?? [];
  const suggested = previous.find((v) => v.version < file.shownVersion);
  const [scope, setScope] = useState<"all" | "chat" | "history">("all");
  const channelId = target.author?.channelId ?? file.channelId;
  const kind = previewKind(file.content.contentType);
  const drive = useArtifacts(org.id, {
    kind: "file",
    ...(scope === "chat" && channelId ? { channelId } : {}),
    ...(term ? { q: term } : {}),
  });
  const recent = useMemo(() => {
    if (!channelId) return [];
    const key = target.author?.threadId
      ? keys.thread(org.id, channelId, target.author.threadId)
      : keys.messages(org.id, channelId);
    return (qc.getQueryData<Message[]>(key) ?? [])
      .slice()
      .reverse()
      .flatMap((m) =>
        artifactRefs(m.meta).flatMap((r) => {
          if (r.deleted || !r.version || r.id === file.id || previewKind(r.contentType ?? "") !== kind) return [];
          return [{ id: r.id, version: r.version, title: r.title ?? r.name ?? r.id, at: m.createdAt }];
        }),
      );
  }, [org.id, qc, channelId, target.author?.threadId, file.id, kind]);
  const items = new Map<string, Candidate>();
  if (scope !== "history") {
    for (const row of recent)
      if (!term || row.title.toLowerCase().includes(term.toLowerCase())) items.set(`${row.id}/${row.version}`, row);
    for (const a of drive.artifacts ?? []) {
      const type = previewKindOfName(a.title);
      if (a.id === file.id || a.kind !== "file" || (type && type !== kind)) continue;
      items.set(`${a.id}/${a.version}`, { id: a.id, version: a.version, title: a.title, at: a.updatedAt });
    }
  } else
    for (const v of previous)
      items.set(String(v.version), { id: file.id, title: file.title, at: v.createdAt, version: v.version });
  return (
    <div className="compare-picker">
      <div className="compare-current">
        <b>B · {file.title}</b> <span>v{file.shownVersion}</span>
      </div>
      {suggested && (
        <Button
          icon="waiting"
          variant="primary"
          disabled={busy}
          onClick={() => pick({ id: file.id, version: suggested.version })}
        >
          {t("reviewTools.previous", { version: suggested.version })}
        </Button>
      )}
      <Segmented
        label={t("reviewTools.find")}
        value={scope}
        onValueChange={setScope}
        options={[
          { value: "all", label: t("shell.drive") },
          { value: "chat", label: t("reviewTools.chat"), disabled: !channelId },
          { value: "history", label: t("artifacts.seeVersions"), disabled: file.version < 2 },
        ]}
      />
      {scope !== "history" && (
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.currentTarget.value)}
          placeholder={t("reviewTools.find")}
          aria-label={t("reviewTools.find")}
        />
      )}
      {(busy || (scope === "history" ? versions.isLoading : drive.isLoading)) && <Spinner />}
      {drive.isError && scope !== "history" && <ErrorState error={drive.error} onRetry={() => void drive.refetch()} />}
      {versions.isError && <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />}
      {Array.from(items.entries()).map(([key, a]) => (
        <Button
          key={key}
          variant="ghost"
          wrap
          className="compare-choice"
          icon={kind === "video" ? "play" : "image"}
          disabled={busy}
          onClick={() => pick(a)}
        >
          <span>
            {a.title} · v{a.version} · {whenAt(t, i18n.language, a.at)}
          </span>
        </Button>
      ))}
      {!items.size && !drive.isLoading && !versions.isLoading && !busy && <p>{t("reviewTools.none")}</p>}
      {scope !== "history" && drive.hasNextPage && (
        <Button disabled={drive.isFetchingNextPage} onClick={() => void drive.fetchNextPage()}>
          {t("reviewTools.more")}
        </Button>
      )}
    </div>
  );
}
