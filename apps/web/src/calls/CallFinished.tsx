import { useChannelCall } from "@agenteschat/client";
import { taskClock } from "@agenteschat/client/lib/task-manager";
import { Button, Card, Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { ConversationCall } from "./ConversationCall";
import { useOpenConversation } from "./conversation";
import { SaveCall } from "./SaveCall";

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
