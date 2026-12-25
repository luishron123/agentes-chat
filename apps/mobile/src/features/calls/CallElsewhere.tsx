import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { signedInServers, usePlace } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { Button, SheetSurface, Text } from "@/ui";
import { closeToHome, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { openWorkspace } from "../server";
import { leaveHeldScreens } from "../shared/hold-screen";
import { openCallNext } from "./entry";
import { callClock, callDropWords } from "./logic";
import { RoundControl } from "./parts";
import { type CallSession, callNow, leaveCall, reconnectCall, setMic, setSpeaker } from "./session";

/**
 * The call this phone is in, opened with another workspace, account or server on screen: the app goes to the call's
 * first, and the call opens there. Until then, and where the person stays (something not saved asks about itself first),
 * it is this: what the call itself knows, and its controls.
 */
export function CallElsewhere({ session, goes }: { session: CallSession; goes: boolean }) {
  const { t } = useTranslation();
  const { orgs, setOrgId } = useOrg();
  const here = usePlace();
  const { callId, orgId, place } = session;
  // Signed out of there, or no longer in that workspace: nowhere to go.
  const opens = place === here ? orgs.some((o) => o.id === orgId) : signedInServers().includes(place);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, as it opens.
  useEffect(() => {
    if (!goes || !opens) return;
    leaveHeldScreens(() => {
      const now = callNow();
      if (now?.callId !== callId || now.status === "ended") return;
      if (place !== here) {
        openCallNext(callId);
        return void openWorkspace(place, orgId);
      }
      setOrgId(orgId);
      closeToHome();
      // Not the address that opened this: the same one so soon is taken for a double tap (`pushOnce`).
      router.push(`/call/${callId}?moved=1`);
    });
  }, []);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);
  const drop = callDropWords(session.status);
  const joining = session.status === "connecting";
  return (
    <SheetSurface>
      <View style={styles.words}>
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {session.name || t("mobile.phoneCall.ongoing")}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {drop ? t(drop) : callClock(Math.max(0, now - session.startedAt))}
        </Text>
        {session.status === "lost" ? (
          <Button variant="primary" wide label={t("call.problem.tryAgain")} onPress={reconnectCall} />
        ) : null}
      </View>
      <View style={styles.controls}>
        <RoundControl
          icon={session.mic ? "mic" : "micOff"}
          label={t(session.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute")}
          on={!session.mic}
          disabled={session.micBlocked}
          onPress={() => void setMic(!session.mic)}
        />
        <RoundControl
          icon="sound"
          label={t("mobile.phoneCall.speaker")}
          on={session.speaker}
          disabled={joining}
          onPress={() => void setSpeaker(!session.speaker)}
        />
        <RoundControl
          icon="callEnd"
          label={t("mobile.phoneCall.leave")}
          danger
          onPress={() => void leaveCall("left")}
        />
      </View>
    </SheetSurface>
  );
}

const styles = StyleSheet.create({
  words: { flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], padding: SPACE[6] },
  centred: { textAlign: "center" },
  controls: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
});
