import { useChannelCall } from "@agenteschat/client";
import { GroupHeading } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useCalls } from "./CallProvider";
import { VoiceRoster } from "./VoiceRoster";

/** The members column's first group while the conversation has a call: who is in it. */
export function InCallMembers({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const call = useChannelCall(org.id, channelId, Boolean(calls?.available));
  const count = (call?.participants ?? []).filter((p) => p.state === "in" || p.state === "joining").length;
  if (!calls?.available || count === 0) return null;
  return (
    <section className="call-members" aria-label={t("call.members")}>
      <GroupHeading level={3} className="members-side__head" title={t("call.members")} count={count} />
      <VoiceRoster channelId={channelId} />
    </section>
  );
}
