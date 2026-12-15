import { errorText } from "@agenteschat/client/lib/errors";
import { playSound } from "@agenteschat/client/lib/sounds";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Button,
  haptics,
  IconButton,
  Notice,
  SheetSurface,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
  weights,
} from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { useCallPlace, useJoinCall } from "./entry";
import {
  agentsIn,
  callClock,
  callerOf,
  captionsAt,
  columnsFor,
  identityOf,
  ringsHere,
  tilesOf,
  voiceBackOn,
} from "./logic";
import { CallTile, RoundControl } from "./parts";
import { useCall, useCalls } from "./queries";
import {
  type CallSession,
  forgetCall,
  leaveCall,
  markActive,
  setCamera,
  setCaptions,
  setMic,
  setSpeaker,
  useCallSession,
} from "./session";
import type { CallView } from "./types";

/** The ring repeats this often while the call rings here. */
const RING_EVERY_MS = 2_500;

/**
 * A call, over everything (ADR 0297): it rings here (Answer, Message, Decline), it is on and this phone may join it, this
 * phone is in it (the stage), or it ended. Pulled down, the call goes on and the line over the tabs brings it back.
 */
export function CallScreen({ callId }: { callId: string }) {
  const session = useCallSession();
  const mine = session?.callId === callId ? session : null;
  const call = useCall(callId);
  const meId = useMeId() ?? "";
  useEffect(() => () => forgetCall(), []);
  if (mine && mine.status !== "ended") return <Stage session={mine} call={call.data} />;
  if (mine) return <Ended session={mine} />;
  if (call.isPending) return <SheetSurface>{null}</SheetSurface>;
  if (!call.data) return <SheetSurface>{<LoadFailed onRetry={() => void call.refetch()} />}</SheetSurface>;
  if (ringsHere(call.data, meId)) return <Ring call={call.data} meId={meId} />;
  if (call.data.state === "live") return <Join call={call.data} />;
  return <Ended session={null} />;
}

function Ring({ call, meId }: { call: CallView; meId: string }) {
  const { t, i18n } = useTranslation();
  const calls = useCalls();
  const orgId = useOrgId();
  const toast = useToast();
  const dir = useDirectory();
  const { join, pending } = useJoinCall();
  const [declining, setDeclining] = useState(false);
  const caller = callerOf(call, meId);
  const name = caller ? dir.nameOf({ type: caller.kind, id: caller.id }) : "";
  const place = useCallPlace(call.channelId);
  useEffect(() => {
    playSound("attention");
    haptics.warning();
    const ring = setInterval(() => playSound("attention"), RING_EVERY_MS);
    return () => clearInterval(ring);
  }, []);
  const decline = async () => {
    setDeclining(true);
    try {
      await calls.decline(orgId, call.id);
      goBack();
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    } finally {
      setDeclining(false);
    }
  };
  const busy = pending || declining;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        {caller ? <Face who={{ type: caller.kind, id: caller.id }} size={120} /> : null}
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {name || place}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {call.kind === "dm" ? t("mobile.phoneCall.ringing") : t("mobile.phoneCall.ringingIn", { place })}
        </Text>
      </View>
      <View style={styles.ringActions}>
        <RoundControl
          icon="callEnd"
          label={t("mobile.phoneCall.decline")}
          danger
          disabled={busy}
          onPress={() => void decline()}
        />
        <RoundControl
          icon="message"
          label={t("mobile.phoneCall.reply")}
          disabled={busy}
          onPress={() => router.push(`/chat/${call.channelId}?end=1`)}
        />
        <RoundControl
          icon="call"
          label={t("mobile.phoneCall.answer")}
          on
          disabled={busy}
          onPress={() => void join(call.id, call.channelId)}
        />
      </View>
    </SheetSurface>
  );
}

function Join({ call }: { call: CallView }) {
  const { t } = useTranslation();
  const place = useCallPlace(call.channelId);
  const { join, pending } = useJoinCall();
  const count = call.participants.filter((p) => p.state === "in").length;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" numberOfLines={2} style={styles.centred}>
          {place}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {t("mobile.phoneCall.liveHere", { count })}
        </Text>
        <Button
          variant="primary"
          wide
          label={t("mobile.phoneCall.joinCall")}
          loading={pending}
          onPress={() => void join(call.id, call.channelId)}
        />
      </View>
    </SheetSurface>
  );
}

function Ended({ session }: { session: CallSession | null }) {
  const { t } = useTranslation();
  const failed = session?.end === "failed";
  const length = session ? callClock(Date.now() - session.startedAt) : null;
  return (
    <SheetSurface>
      <View style={styles.centre}>
        <Text variant="display2" style={styles.centred}>
          {t(failed ? "mobile.phoneCall.failedTitle" : "mobile.phoneCall.endedTitle")}
        </Text>
        <Text variant="callout" tone="muted" style={styles.centred}>
          {failed
            ? t("mobile.phoneCall.failedText")
            : session?.end === "idle"
              ? t("mobile.phoneCall.endedIdle")
              : length
                ? t("mobile.phoneCall.endedLength", { time: length })
                : t("mobile.phoneCall.endedOther")}
        </Text>
        <Button variant="secondary" wide label={t("mobile.phoneCall.close")} onPress={() => goBack()} />
      </View>
    </SheetSurface>
  );
}

/** The call this phone is in: who is there, captions, "Still here?", and the controls. */
function Stage({ session, call }: { session: CallSession; call: CallView | undefined }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const dir = useDirectory();
  const calls = useCalls();
  const orgId = useOrgId();
  const toast = useToast();
  const meId = useMeId() ?? "";
  const place = useCallPlace(session.channelId);
  const [width, setWidth] = useState(0);
  const [tipFor, setTipFor] = useState<string | null>(null);
  const tiles = useMemo(() => tilesOf(call, session.members, meId), [call, session.members, meId]);
  const columns = columnsFor(tiles.length);
  const tileWidth = width > 0 ? Math.floor((width - SPACE[2] * (columns - 1)) / columns) : 0;
  const hasAgent = tiles.some((x) => x.kind === "agent");
  const captions = session.captions ? captionsAt(session.captionLines, Date.now()) : [];
  // The clock in the bar, and captions fading on time.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  // A soft sound as "Still here?" comes up.
  useEffect(() => {
    if (session.idle === "prompt") playSound("attention");
  }, [session.idle]);

  const openChat = () => router.push(`/chat/${session.channelId}?end=1`);
  const invite = async () => {
    const inCall = agentsIn(call);
    const options = dir.agents
      .filter((a) => !a.former && !inCall.has(a.id))
      .map((a) => ({
        key: a.id,
        label: a.name,
        ...(a.role.trim() ? { sub: a.role.trim() } : {}),
        leading: { kind: "agent" as const, agentId: a.id },
      }));
    // As the web's dialog: a search over every list of agents, and no empty sheet when they are all here.
    if (options.length === 0) {
      toast({ title: t("call.inviteNone") });
      return;
    }
    const agentId = await pickOne({ title: t("mobile.phoneCall.inviteTitle"), options, search: true });
    if (!agentId) return;
    try {
      await calls.addAgent(orgId, session.callId, agentId);
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    }
  };
  const more = async () => {
    markActive();
    const key = await pickOne({
      title: t("mobile.phoneCall.more"),
      options: [
        { key: "invite", label: t("mobile.phoneCall.inviteAgent"), leading: { kind: "icon", name: "agent" } },
        ...(hasAgent
          ? [
              {
                key: "captions",
                label: t(session.captions ? "mobile.phoneCall.captionsOff" : "mobile.phoneCall.captionsOn"),
                leading: { kind: "icon" as const, name: "captions" as const },
              },
            ]
          : []),
        { key: "chat", label: t("mobile.phoneCall.openChat"), leading: { kind: "icon", name: "message" } },
      ],
    });
    if (key === "invite") void invite();
    if (key === "captions") setCaptions(!session.captions);
    if (key === "chat") openChat();
  };
  const camera = async () => {
    const ok = await setCamera(!session.camera);
    if (ok === false) toast({ title: t("mobile.phoneCall.cameraBlocked"), icon: "x" });
  };
  const tipName = tipFor ? (dir.anyAgent(tipFor)?.name ?? "") : "";
  const backOn = new Intl.DateTimeFormat(i18n.language, { month: "long", day: "numeric", timeZone: "UTC" }).format(
    voiceBackOn(new Date()),
  );

  return (
    <SheetSurface>
      <View style={[styles.stage, { paddingBottom: insets.bottom + SPACE[4] }]} onTouchStart={markActive}>
        <View style={styles.head}>
          <IconButton icon="chev" label={t("mobile.phoneCall.minimize")} onPress={() => goBack()} />
          <View style={styles.title}>
            <Text variant="title" numberOfLines={1} style={styles.centred}>
              {place}
            </Text>
            <Text variant="footnote" tone="muted" style={styles.centred}>
              {session.status === "connecting"
                ? t("mobile.phoneCall.connecting")
                : session.status === "reconnecting"
                  ? t("mobile.phoneCall.reconnecting")
                  : callClock(Date.now() - session.startedAt)}
            </Text>
          </View>
          <IconButton icon="message" label={t("mobile.phoneCall.openChat")} onPress={openChat} />
        </View>
        {session.micBlocked ? (
          <Notice
            tone="danger"
            icon="micOff"
            action={{ label: t("mobile.phoneCall.openSettings"), onPress: () => void Linking.openSettings() }}
          >
            {t("mobile.phoneCall.micBlocked")}
          </Notice>
        ) : null}
        <ScrollView
          style={styles.grid}
          contentContainerStyle={styles.gridInner}
          onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
          showsVerticalScrollIndicator={false}
        >
          {tileWidth > 0
            ? tiles.map((tile) => (
                <CallTile
                  key={tile.identity}
                  t={t}
                  tile={tile}
                  width={tileWidth}
                  face={session.faces[tile.identity]}
                  viewer={session.me}
                  still={reduced}
                  onCapped={setTipFor}
                />
              ))
            : null}
        </ScrollView>
        {captions.length > 0 ? (
          <View style={[styles.captions, { backgroundColor: colors.raised }]} accessibilityLiveRegion="polite">
            {captions.map((c) => {
              const who = identityOf(c.speaker);
              const name = who ? dir.nameOf({ type: who.kind, id: who.id }) : "";
              return (
                <Text key={c.id} variant="subhead" numberOfLines={2}>
                  <Text variant="subhead" style={styles.captionName}>
                    {name ? `${name}  ` : ""}
                  </Text>
                  {c.text}
                </Text>
              );
            })}
          </View>
        ) : null}
        {tipFor ? (
          <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
            <Text variant="title">{t("mobile.phoneCall.capTitle", { name: tipName })}</Text>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.capTip", { name: tipName, date: backOn })}
            </Text>
            <View style={styles.cardActions}>
              <Button variant="secondary" label={t("mobile.phoneCall.close")} onPress={() => setTipFor(null)} />
              <Button variant="primary" label={t("mobile.phoneCall.openChat")} onPress={openChat} />
            </View>
          </View>
        ) : session.idle === "prompt" ? (
          <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
            <Text variant="title">{t("mobile.phoneCall.stillHereTitle")}</Text>
            <Text variant="subhead" tone="muted">
              {t("mobile.phoneCall.stillHereText")}
            </Text>
            <Button variant="primary" wide label={t("mobile.phoneCall.stay")} onPress={markActive} />
          </View>
        ) : null}
        <View style={styles.controls}>
          <RoundControl
            icon={session.mic ? "mic" : "micOff"}
            label={t(session.mic ? "mobile.phoneCall.mute" : "mobile.phoneCall.unmute")}
            on={!session.mic}
            disabled={session.micBlocked}
            onPress={() => void setMic(!session.mic)}
          />
          <RoundControl
            icon={session.camera ? "video" : "videoOff"}
            label={t(session.camera ? "mobile.phoneCall.cameraOff" : "mobile.phoneCall.cameraOn")}
            on={session.camera}
            onPress={() => void camera()}
          />
          <RoundControl
            icon="sound"
            label={t("mobile.phoneCall.speaker")}
            on={session.speaker}
            onPress={() => void setSpeaker(!session.speaker)}
          />
          <RoundControl icon="more" label={t("mobile.phoneCall.more")} onPress={() => void more()} />
          <RoundControl
            icon="callEnd"
            label={t("mobile.phoneCall.leave")}
            danger
            onPress={() => {
              void leaveCall("left");
              goBack();
            }}
          />
        </View>
      </View>
    </SheetSurface>
  );
}

const styles = StyleSheet.create({
  centre: { flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], padding: SPACE[6] },
  centred: { textAlign: "center" },
  ringActions: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
  stage: { flex: 1, paddingHorizontal: SPACE[4], gap: SPACE[3] },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  title: { flex: 1, minWidth: 0 },
  grid: { flex: 1 },
  gridInner: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
  captions: { borderRadius: SPACE[3], padding: SPACE[3], gap: SPACE[1] },
  captionName: { fontWeight: weights.semibold },
  card: { borderRadius: SPACE[4], borderWidth: StyleSheet.hairlineWidth, padding: SPACE[4], gap: SPACE[2] },
  cardActions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE[2] },
  controls: { flexDirection: "row", justifyContent: "space-between" },
});
