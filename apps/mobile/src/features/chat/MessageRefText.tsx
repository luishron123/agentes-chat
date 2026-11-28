import { useMessageCard } from "@agenteschat/client";
import { type MessageLink, messageRefLabel } from "@agenteschat/client/lib/message-links";
import type { Href } from "expo-router";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet } from "react-native";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { Icon, useAppFont } from "@/ui";
import { router } from "@/ui/navigation";
import { messageRefHref } from "../links/app-links";
import { useColors } from "../shared/hooks";
import { messageRefWords } from "./logic";

/**
 * A message's link in a message (the web's `MessageRef`): "#general › 💬", "@Ana › 💬" in a DM, "#general › Thread ›
 * 💬" for a reply; a tap opens the conversation at that message. One the viewer can't see is a plain "Mensagem sem
 * acesso" that names nothing of its place.
 */
export function MessageRefText({ link }: { link: MessageLink }) {
  const { t } = useTranslation();
  const c = useColors();
  const bold = useAppFont()?.face("600", false);
  const { orgId } = useOrg();
  const card = useMessageCard(link.orgId, link.messageId);
  const icon = <Icon name="chat" size={14} color={c.ink} />;
  if (card.isPending) {
    return (
      <RNText accessibilityLabel={t("messageRefs.message")} style={[styles.ref, bold, { backgroundColor: c.sunken }]}>
        {icon}
      </RNText>
    );
  }
  const m = card.data;
  if (!m) {
    return (
      <RNText style={[styles.ref, bold, { backgroundColor: c.sunken, color: c.muted }]}>
        {messageRefLabel(t, null)}
      </RNText>
    );
  }
  return (
    <RNText
      accessibilityRole="link"
      accessibilityLabel={messageRefLabel(t, m)}
      onPress={() => router.push(messageRefHref(link.orgId, m, orgId, serverUrl()) as Href)}
      style={[styles.ref, bold, { backgroundColor: c.sunken, color: c.ink }]}
    >
      {messageRefWords(t, m)}
      {icon}
    </RNText>
  );
}

const styles = StyleSheet.create({
  ref: { fontWeight: "600", borderRadius: 4 },
});
