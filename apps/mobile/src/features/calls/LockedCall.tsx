import { errorText } from "@agenteschat/client/lib/errors";
import { useEffect, useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { setupI18n } from "@/providers/i18n";
import { Button, SheetSurface, Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { ThemeProvider } from "@/ui/theme";
import { readRing } from "./decline";
import { answerLocked } from "./locked";
import { callClock } from "./logic";
import { RoundControl } from "./parts";
import { forgetCall, leaveCall, markActive, noteOngoing, setMic, setSpeaker, useCallSession } from "./session";
import { leaveLocked, openUnlocked } from "./system-ring";

/** What Android hands over: the ring's push, and who calls. */
export interface LockedCallProps {
  push?: string;
  name?: string;
}

/** How long the end of the call, or why it didn't start, stays before the lock screen comes back. */
const ENDED_MS = 3_000;

const i18n = setupI18n();

/**
 * A call answered on a locked phone, over its lock screen (Android's `LockedCallActivity`, ADR 0298): a root of its own
 * with this call and nothing else of the app, no list, name or word of any conversation. The rest asks for the phone to
 * be unlocked first, and opens in the app. Who is on it, their face in their sky, is the ring's own, which Android goes
 * on drawing behind and above this (`RingScene.kt`): this root starts under their name and has no ground.
 */
export function LockedCall(props: LockedCallProps) {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <I18nextProvider i18n={i18n}>
          <SheetSurface>{props.push ? <Call {...props} /> : null}</SheetSurface>
        </I18nextProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function Call({ push, name = "" }: LockedCallProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { callId } = readRing(push);
  const session = useCallSession();
  const mine = session?.callId === callId ? session : null;
  const [failed, setFailed] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: answered once, as it opens.
  useEffect(() => {
    let left = false;
    answerLocked(readRing(push), () => left).catch((error) => setFailed(errorText(t, error, i18n.language)));
    return () => {
      left = true;
      forgetCall();
    };
  }, []);
  const on = mine !== null && mine.status !== "ended";
  const over = failed !== null || mine?.status === "ended";
  useEffect(() => {
    if (!over) return;
    const gone = setTimeout(leaveLocked, ENDED_MS);
    return () => clearTimeout(gone);
  }, [over]);
  const startedAt = mine?.startedAt ?? 0;
  useEffect(() => {
    if (on) noteOngoing(name, startedAt);
  }, [on, name, startedAt]);
  const joining = !on || mine.status === "connecting";
  return (
    <View style={[styles.page, { paddingBottom: insets.bottom }]} onTouchStart={markActive}>
      {/* In focus, on a phone with keys, Android would shade all of it. */}
      <ScrollView alwaysBounceVertical={false} focusable={false} contentContainerStyle={styles.words}>
        <Text variant="callout" tone="muted" style={styles.centred} accessibilityLiveRegion="polite">
          {failed ??
            (over ? (
              t("mobile.phoneCall.endedTitle")
            ) : joining ? (
              t("mobile.phoneCall.connecting")
            ) : mine.status === "reconnecting" ? (
              t("mobile.phoneCall.reconnecting")
            ) : mine.status === "lost" ? (
              t("call.drop.lost")
            ) : (
              <Clock from={startedAt} />
            ))}
        </Text>
        {over ? null : (
          <Button variant="secondary" label={t("auth.desktop.openApp")} onPress={openUnlocked} disabled={joining} />
        )}
      </ScrollView>
      {over ? null : (
        <View style={styles.controls}>
          <RoundControl
            icon={mine?.mic === false ? "micOff" : "mic"}
            label={t(mine?.mic === false ? "mobile.phoneCall.unmute" : "mobile.phoneCall.mute")}
            on={mine?.mic === false}
            disabled={joining || mine.micBlocked}
            onPress={() => void setMic(!mine?.mic)}
          />
          <RoundControl
            icon="sound"
            label={t("mobile.phoneCall.speaker")}
            on={mine?.speaker ?? true}
            disabled={joining}
            onPress={() => void setSpeaker(!mine?.speaker)}
          />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => {
              void leaveCall("left");
              leaveLocked();
            }}
          />
        </View>
      )}
    </View>
  );
}

/** Not `useNow`, which stops with the app away: it is, though its call is on screen. */
function Clock({ from }: { from: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, []);
  return callClock(Math.max(0, now - from));
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  words: { alignItems: "center", gap: SPACE[4], paddingHorizontal: SPACE[6] },
  centred: { textAlign: "center" },
  controls: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
});
