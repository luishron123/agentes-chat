import { type CallSaveView, useApi, useChannelCall } from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import { Button, Card, Icon } from "@agenteschat/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useMaybeArtifactViewer } from "@/components/artifacts/viewer-context";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { ConversationCall } from "./ConversationCall";
import { useOpenConversation } from "./conversation";

/** Nothing to download or record here. The server prepares a private Drive file from this participant's call. */
function SaveCall({ callId }: { callId: string }) {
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
  return (
    <div className="call-finish__save">
      {status.error ? (
        <Button icon="drive" loading={status.isFetching} onClick={() => void status.refetch()}>
          {t("call.problem.tryAgain")}
        </Button>
      ) : state === "saved" ? (
        viewer &&
        artifactId && (
          <Button icon="drive" onClick={() => viewer.open(artifactId)}>
            {t("callRecording.open")}
          </Button>
        )
      ) : (
        <Button
          icon="drive"
          loading={save.isPending || status.isPending}
          disabled={state !== "ready" && state !== "failed"}
          onClick={() => save.mutate()}
        >
          {t("callFinish.save")}
        </Button>
      )}
      <p role="status">{message}</p>
    </div>
  );
}

/** A direct link, a join problem and a finished call all have an explicit way out, even with the sidebar closed. */
export function CallFinished({ channelId, title }: { channelId: string; title: string }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const calls = useCalls();
  const open = useOpenConversation();
  const here = useCallState((s) => s.channelId === channelId);
  const ended = useCallState((s) => (s.channelId === channelId ? s.ended : null));
  const last = useCallState((s) => (s.channelId === channelId && s.finished?.orgId === org.id ? s.finished : null));
  const problem = useCallState((s) => s.channelId === channelId && s.problem);
  const live = useChannelCall(org.id, channelId, Boolean(calls?.available));
  const back = () => {
    if (here) calls?.clearEnded();
    open(channelId, undefined, { replace: true });
  };
  return (
    <div className="call-page__join">
      <Card className="call-finish" aria-label={title}>
        {problem ? (
          <ConversationCall channelId={channelId} voice />
        ) : (
          <>
            <div className="call-finish__icon">
              <Icon name="call" size={20} />
            </div>
            <h2 role="status">{ended ? t(`call.ended.${ended}`) : live ? t("call.inProgress") : t("call.nobody")}</h2>
            {last && <p className="call-finish__duration">{taskClock(last.durationMs)}</p>}
          </>
        )}
        <div className="call-finish__actions">
          <Button variant="primary" icon="message" onClick={back}>
            {t("callFinish.back")}
          </Button>
          {!problem && calls?.available && (
            <Button icon="call" onClick={() => void calls.start(channelId)}>
              {ended === "moved"
                ? t("call.ended.joinHere")
                : ended
                  ? t("call.ended.again")
                  : live
                    ? t("call.join")
                    : t("call.start")}
            </Button>
          )}
          {last && ended && ended !== "removed" && ended !== "moved" && <SaveCall key={last.id} callId={last.id} />}
        </div>
      </Card>
    </div>
  );
}
