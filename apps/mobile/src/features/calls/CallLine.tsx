import { callSeats } from "@agenteschat/client/lib/call-seat";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { orgValueName, setServer, signedInServers, usePlace } from "@/lib/server";
import { writeValue } from "@/lib/storage";
import { IconButton, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { rippleOf } from "@/ui/ripple";
import { AgentFace } from "../shared/Face";
import { leaveHeldScreens } from "../shared/hold-screen";
import { useDirectory, useMeId } from "../shared/hooks";
import { alongStrip } from "../work-along/logic";
import { openCallNext, useCallElsewhere, useCallPlace, useSessionCall } from "./entry";
import { callClock, callDropWords, clockStart, onTheFloor, roomIdentities } from "./logic";
import { RecordingDotSaid } from "./RecordingMark";
import { isCapturing, liveRecordingOf } from "./recording";
import { type CallSession, leaveCall, setMic, useCallSession } from "./session";

const ANDROID = Platform.OS === "android";

/** The call this phone is in, while it is on: the line over the tabs shows it ahead of the agents' work. */
export function useCallOn(): CallSession | null {
  const session = useCallSession();
  return session && session.status !== "ended" ? session : null;
}

/**
 * The call while browsing, in the work line's place over the tabs (`WorkAlong`): where it is and who speaks or how long
 * it has gone on, the microphone and Leave. A tap brings the call back. `inline`: the short copy beside iOS 26's folded
 * tab bar, the clock alone.
 */
export function CallLine({ session, inline = false }: { session: CallSession; inline?: boolean }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const elsewhere = useCallElsewhere(session);
  // Another workspace, or another account, has no name for it, or one of its own.
  const place = useCallPlace(elsewhere ? undefined : session.channelId, session.guest) || session.name;
  useEverySecond();
  const floor = elsewhere ? null : onTheFloor(session.members, session.me);
  const who = floor?.does === "speaking" ? floor : null;
  const agentId = who?.kind === "agent" ? who.id : null;
  // A dropped call says so in place of its clock: the line never looks like a call going on as usual.
  const drop = callDropWords(session.status);
  const call = useSessionCall(session);
  const line = callSeats(call, roomIdentities(session.members), useMeId() ?? "");
  const clock = drop
    ? t(drop)
    : line.ringing
      ? t("call.ringing")
      : callClock(Date.now() - clockStart(line, session.startedAt));
  const recording = isCapturing(liveRecordingOf(call));
  const words =
    who && session.status === "connected"
      ? t("mobile.phoneCall.speaking", { name: dir.nameOf({ type: who.kind, id: who.id }) })
      : clock;
  return (
    <LineRow session={session} place={place} inline={inline} onPress={() => router.push(`/call/${session.callId}`)}>
      {recording ? <RecordingDotSaid /> : null}
      {agentId ? <AgentFace agentId={agentId} size={24} live={false} /> : null}
      <View style={styles.words}>
        {inline ? (
          <Text variant="subhead" numberOfLines={1}>
            {clock}
          </Text>
        ) : (
          <Text variant="subhead" numberOfLines={1}>
            {`${place} · ${words}`}
          </Text>
        )}
      </View>
    </LineRow>
  );
}

/**
 * The call where the app has no workspace to draw its line over (adding an account, signed out by the server): the same
 * line at the foot of those screens, from what the call itself knows. A tap goes back to its account, and opens it there.
 */
export function CallLineOutside() {
  const session = useCallOn();
  return session && <OutsideLine session={session} />;
}

function OutsideLine({ session }: { session: CallSession }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  const { callId, orgId, place } = session;
  const back = usePlace() !== place && signedInServers().includes(place);
  useEverySecond();
  const drop = callDropWords(session.status);
  const name = session.name || t("mobile.phoneCall.ongoing");
  const goBack = () =>
    leaveHeldScreens(() => {
      openCallNext(callId);
      void writeValue(orgValueName(place), orgId).then(() => setServer(place));
    });
  return (
    <View
      style={[
        styles.outside,
        { backgroundColor: ANDROID ? colors.chrome : colors.raised, borderTopColor: colors.line },
        { paddingBottom: safe.bottom },
      ]}
    >
      <View style={styles.outsideRow}>
        <LineRow session={session} place={name} onPress={back ? goBack : undefined}>
          <View style={styles.words}>
            <Text variant="subhead" numberOfLines={1}>
              {`${name} · ${drop ? t(drop) : callClock(Math.max(0, Date.now() - session.startedAt))}`}
            </Text>
          </View>
        </LineRow>
      </View>
    </View>
  );
}

function useEverySecond() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
}

/** The line's own press, and its microphone and Leave; `inline`, neither of those. */
function LineRow({
  session,
  place,
  inline = false,
  onPress,
  children,
}: {
  session: CallSession;
  place: string;
  inline?: boolean;
  onPress: (() => void) | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      // With nowhere to go, a screen reader still reaches the microphone and Leave in it.
      accessible={onPress !== undefined}
      accessibilityRole="button"
      accessibilityLabel={t("mobile.phoneCall.returnToCallIn", { place })}
      android_ripple={rippleOf(colors.ripple)}
      style={({ pressed }) => [styles.row, inline && styles.inline, pressed && !ANDROID && styles.pressed]}
    >
      {children}
      {inline ? null : (
        <>
          <IconButton
            small
            icon={session.mic ? "mic" : "micOff"}
            label={t(session.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute")}
            disabled={session.micBlocked}
            onPress={() => void setMic(!session.mic)}
          />
          <IconButton small icon="callEnd" label={t("mobile.phoneCall.leave")} onPress={() => void leaveCall("left")} />
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: ANDROID ? SPACE[4] : SPACE[2],
    paddingHorizontal: SPACE[4],
  },
  outside: { borderTopWidth: ANDROID ? 0 : StyleSheet.hairlineWidth },
  outsideRow: { minHeight: alongStrip(Platform.OS), flexDirection: "row" },
  inline: { paddingHorizontal: SPACE[3], gap: SPACE[2] },
  pressed: { opacity: 0.6 },
  words: { flex: 1, minWidth: 0 },
});
