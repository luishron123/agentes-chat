import { type CallSaveView, useApi } from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { Button } from "@agenteschat/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useMaybeArtifactViewer } from "@/components/artifacts/viewer-context";
import { useOrg } from "@/components/org-context";

/** Nothing to download or record here. The server prepares a private Drive file from this participant's call. */
export function SaveCall({ callId, compact = false }: { callId: string; compact?: boolean }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const api = useApi();
  const viewer = useMaybeArtifactViewer();
  const cache = useQueryClient();
  const key = ["org", org.id, "calls", "save", callId] as const;
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.calls.saveStatus(org.id, callId),
    retry: false,
    meta: { quiet: true },
    refetchInterval: ({ state: { data, error, dataUpdateCount: reads } }) => {
      if (error) return false;
      // Our leave can beat the room closing, and its final words can arrive a little later.
      if (data?.state === "live") return reads < 5 ? 1000 : 10000;
      if (data?.state === "empty" && reads < 7) return 3000;
      return data?.state === "queued" ? 4000 : false;
    },
  });
  const save = useMutation({
    mutationFn: () => api.calls.save(org.id, callId),
    retry: false,
    meta: { silent: true },
    onMutate: () => cache.cancelQueries({ queryKey: key }),
    onSuccess: (data) => cache.setQueryData<CallSaveView>(key, data),
  });
  const { state, artifactId } = status.data ?? {};
  if (status.error && ["forbidden", "not_found"].includes(errorCode(status.error) ?? "")) return null;
  const message = status.error
    ? errorText(t, status.error)
    : save.error
      ? errorText(t, save.error)
      : state === "empty"
        ? t("callRecap.noTranscript")
        : state && state !== "ready"
          ? t(`callFinish.${state}`)
          : t("callFinish.privacy");
  // Short calls may not produce a recap card. Offer a quiet shortcut in the conversation's end notice.
  if (compact && (status.isPending || state === "live" || state === "empty" || state === "trashed")) return null;
  const size = compact ? "sm" : undefined;
  return (
    <div className={compact ? "call-save-inline" : "call-save"} title={compact ? message : undefined}>
      {status.error ? (
        <Button size={size} icon="drive" loading={status.isFetching} onClick={() => void status.refetch()}>
          {t("call.problem.tryAgain")}
        </Button>
      ) : state === "saved" ? (
        viewer &&
        artifactId && (
          <Button size={size} icon="drive" onClick={() => viewer.open(artifactId)}>
            {t("callRecording.open")}
          </Button>
        )
      ) : (
        <Button
          size={size}
          icon="drive"
          loading={save.isPending || status.isPending}
          disabled={state !== "ready" && state !== "failed"}
          onClick={() => save.mutate()}
        >
          {t("callFinish.save")}
        </Button>
      )}
      {(!compact || status.error || save.error || state === "failed" || state === "queued") && (
        <p role="status">{message}</p>
      )}
    </div>
  );
}
