import type { ChannelMember } from "@agenteschat/client";
import { bodyTones, type Expression } from "@agenteschat/ui/agent/engine";
import { memo, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { AuraFace } from "@/agent/AuraFace";
import { LivePause } from "@/agent/live";
import { agentLayout } from "@/agent/poses";
import { Glass, haptics, motion, PressScale, SCREEN_X, Text, TOUCH, useReducedMotion, useTheme } from "@/ui";
import { AgentFace, AgentPortrait, Face } from "../../shared/Face";
import { agentLook } from "../../shared/logic";
import type { StatusWords } from "../../status/logic";
import { StatusWordsText } from "../../status/StatusWords";
import { useRowDirectory } from "../row-data";
import {
  BAR_ROW,
  BODY_BELOW_ROW,
  FRONT_TILE,
  MEMBER_NAME_TOP,
  MEMBER_RIM,
  MEMBER_TILE,
  MEMBERS_SHOWN,
  memberNameWidth,
  memberPosition,
  membersRow,
  membersWidth,
  NAME_PILL,
  TAP_HOLD_MS,
  tapFace,
} from "./who-logic";

const IOS = Platform.OS === "ios";

/**
 * The DM's agent on iOS's bar: its box, whose body (`agentLayout`: 86% of it, 74% with an accessory over it) stands
 * about as tall as the bar's row and a little more, its feet `BODY_BELOW_ROW` under the row on the name's pill. A
 * smaller one read lost between the bar's buttons, apart from its name.
 */
const BODY_BOX = 52;
/** A touch tilted, as a sticker set down by hand. */
const TILT = "-6deg";
/** The body's corner (the engine's `BODY_RADIUS`), for the shadow under it. */
const BODY_CORNER = 0.29;
/** The shadow's caster sits this far inside the body, so its edge never shows past a turned body's side. */
const CASTER_IN = 4;
/** A person's face on iOS's bar, in a DM: a tile as tall as the agent's body. */
const PERSON_FACE = 40;
/** The name pill's words grow with the text size this far at most: the pill's height is fixed. */
const NAME_MAX = 1.2;

/**
 * An agent's own body on iOS's bar over its DM's name (`NamePill`): unframed, turned a little so one side shows
 * (`gaze` "aside"), a touch tilted, over a soft shadow in its color, in its aura while it works. A tap plays with it:
 * it squashes under the finger with a light tick, and on release makes a face (`tapFace`, one after another) and looks
 * at whoever holds the phone, then rests again (`TAP_HOLD_MS`). With Reduce Motion only the face changes. What the
 * conversation is and what a tap on it opens are the name pill's: the body is left out of what a screen reader reads.
 */
export const DmBody = memo(function DmBody({
  agentId,
  busy,
  glowing,
  inView,
}: {
  agentId: string;
  /** At work here: it writes. */
  busy: boolean;
  /** Its aura: at work here or on any of its tasks (`HeaderPill`'s DM rule, ADR 0128). */
  glowing: boolean;
  /** The conversation shows: the body moves (the bar is drawn outside the screen's pause). */
  inView: boolean;
}) {
  const dir = useRowDirectory();
  const look = agentLook(dir.anyAgent(agentId));
  const reduced = useReducedMotion();
  const box = agentLayout(BODY_BOX, Boolean(look.accessory));
  const tone = bodyTones(look.color)[1] ?? "#000000";
  const [face, setFace] = useState<Expression | null>(null);
  const taps = useRef(0);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (rest.current) clearTimeout(rest.current);
    },
    [],
  );
  const squash = useSharedValue(0);
  const squashed = useAnimatedStyle(() => ({
    transform: [{ rotate: TILT }, { scaleX: 1 + 0.06 * squash.value }, { scaleY: 1 - 0.1 * squash.value }],
  }));
  const play = () => {
    setFace(tapFace(taps.current));
    taps.current += 1;
    haptics.selection();
    if (rest.current) clearTimeout(rest.current);
    rest.current = setTimeout(() => setFace(null), TAP_HOLD_MS);
  };
  const corner = box.inner * BODY_CORNER;
  return (
    <Pressable
      onPressIn={() => {
        haptics.light();
        if (!reduced) squash.value = withTiming(1, { duration: 90, easing: motion.easeOut });
      }}
      onPressOut={() => {
        squash.value = reduced ? 0 : withSpring(0, motion.pop);
      }}
      onPress={play}
      style={styles.bodyRow}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={[styles.body, { marginBottom: -BODY_BELOW_ROW }, squashed]}>
        <View
          pointerEvents="none"
          style={[
            styles.caster,
            {
              left: box.x + CASTER_IN,
              top: box.y + CASTER_IN,
              width: box.inner - 2 * CASTER_IN,
              height: box.inner - 2 * CASTER_IN,
              borderRadius: corner,
              backgroundColor: tone,
              shadowColor: tone,
            },
          ]}
        />
        <View pointerEvents="none" style={[styles.layer, { left: box.x, top: box.y }]}>
          <AuraFace color={look.color} size={box.inner} on={glowing}>
            <View style={{ width: box.inner, height: box.inner }} />
          </AuraFace>
        </View>
        <LivePause paused={!inView}>
          <AgentFace
            agentId={agentId}
            size={BODY_BOX}
            framed={false}
            mode={busy ? "run" : "idle"}
            live={inView}
            aura={false}
            gaze={face ? "you" : "aside"}
            expression={face ?? undefined}
          />
        </LivePause>
      </Animated.View>
    </Pressable>
  );
});

/**
 * A person's face on iOS's bar over their DM's name, with their presence (ADR 0084); a tap does what the name's does.
 */
export const DmPersonFace = memo(function DmPersonFace({
  who,
  onPress,
}: {
  who: { type: string; id: string };
  onPress: () => void;
}) {
  const c = useTheme().colors;
  return (
    <Pressable
      onPress={onPress}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.person}
    >
      <Face who={who} size={PERSON_FACE} live={false} presence ring={c.bg} />
    </Pressable>
  );
});

/** Only photos have a rim. An agent's silhouette, including its hat, stands directly on the glass or wallpaper. */
export function MemberPhoto({ tile, children }: { tile: number; children: ReactElement }) {
  const c = useTheme().colors;
  const size = tile + 2 * MEMBER_RIM;
  const borderRadius = Math.round(tile * 0.3) + MEMBER_RIM;
  return (
    <View
      style={[styles.center, IOS && styles.lift, { width: size, height: size, borderRadius, backgroundColor: c.bg }]}
    >
      {children}
    </View>
  );
}

/** Transparent slots keep the same positions whether the member is a person or an agent. */
export function MemberPortraits({ tile, children }: { tile: number; children: (ReactElement | null)[] }) {
  const size = tile + 2 * MEMBER_RIM;
  return (
    <View pointerEvents="none" style={[styles.members, { width: membersWidth(children.length, tile) }]}>
      {children.map(
        (face, i) =>
          face && (
            <View
              key={face.key}
              style={[
                styles.portrait,
                { width: size, height: size },
                memberPosition(i, children.length, tile),
                !IOS && { marginBottom: (TOUCH - size) / 2 },
              ]}
            >
              {face}
            </View>
          ),
      )}
    </View>
  );
}

/** The bar is in front of the glass. It owns the entire group's press and paints just its middle portrait. */
export function MemberButton({
  count,
  onPress,
  onHold,
  children,
}: {
  count: number;
  onPress: () => void;
  onHold: () => void;
  children?: ReactElement | null;
}) {
  // A zero-width title on the first layout can stay that way until the next push. Give UIKit a real
  // title from the start, even on older servers where the first portraits arrive with the roster.
  const width = membersWidth(MEMBERS_SHOWN, MEMBER_TILE.ios);
  return (
    <PressScale
      accessible={false}
      accessibilityElementsHidden
      disabled={!count}
      onPress={onPress}
      onLongPress={onHold}
      delayLongPress={300}
      contentStyle={styles.center}
      style={{ width, height: BAR_ROW }}
    >
      {children ? <MemberPortraits tile={FRONT_TILE}>{[children]}</MemberPortraits> : null}
    </PressScale>
  );
}

/** A member keeps the same proportions in either layer, including an agent with an accessory. */
export function MemberFace({ member, tile, working }: { member: ChannelMember; tile: number; working: boolean }) {
  const radius = Math.round(tile * 0.3);
  return member.type === "agent" ? (
    <AgentPortrait agentId={member.id} size={tile} working={working} />
  ) : (
    <MemberPhoto tile={tile}>
      <Face who={member} size={tile} live={false} radius={radius} />
    </MemberPhoto>
  );
}

/** The first three members in roster order. Their count lives in the channel name. The whole group opens the list. */
export const MembersRow = memo(function MembersRow({
  roster,
  working,
  tile,
  label,
  onPress,
}: {
  roster: (ChannelMember | null)[];
  /** The agents at work here. */
  working: ReadonlySet<string>;
  tile: number;
  label: string;
  onPress: () => void;
}) {
  const faces = (
    <MemberPortraits tile={tile}>
      {membersRow(roster).map(
        (member) =>
          member && (
            <MemberFace
              key={`${member.type}:${member.id}`}
              member={member}
              tile={tile}
              working={working.has(member.id)}
            />
          ),
      )}
    </MemberPortraits>
  );
  if (IOS) return faces;
  return (
    <PressScale
      onPress={onPress}
      haptic={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      ripple={{ borderless: true }}
      hitSlop={6}
    >
      {faces}
    </PressScale>
  );
});

/**
 * The name and its quieter line in one glass button. A channel draws its portraits just behind this glass.
 * Tapping opens the conversation's details, holding switches conversations.
 */
export function NamePill({
  mark,
  portraits,
  name,
  line,
  top,
  label,
  onPress,
  onHold,
  holdHint,
}: {
  /** Before the name: a channel's "#" or lock. */
  mark?: ReactNode;
  portraits?: ReactNode;
  name: string;
  /** Its quiet line: an agent's status in it leads with our icon (`IconWords`). */
  line: StatusWords | undefined;
  /** Where it stands: at the body's feet, under the bar's row (`nameTopOf`). */
  top: number;
  label: string;
  onPress: () => void;
  onHold?: (() => void) | undefined;
  holdHint?: string | undefined;
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const room = portraits ? memberNameWidth(width - 2 * (SCREEN_X + TOUCH)) : { maxWidth: width - 2 * SCREEN_X };
  return (
    <View pointerEvents="box-none" style={[styles.nameSlot, { top }]}>
      {portraits ? (
        <View pointerEvents="none" accessibilityElementsHidden style={styles.behindName}>
          {portraits}
        </View>
      ) : null}
      <PressScale
        to={0.97}
        onPress={onPress}
        {...(onHold ? { delayLongPress: 300, onLongPress: onHold } : {})}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={holdHint}
        style={room}
      >
        <Glass liquid interactive={!portraits} intensity={70} style={[styles.name, { borderColor: colors.line2 }]}>
          {mark}
          <Text variant="callout" numberOfLines={1} maxFontSizeMultiplier={NAME_MAX} style={styles.nameWords}>
            {name}
            {line ? (
              <Text variant="subhead" tone="muted" maxFontSizeMultiplier={NAME_MAX} style={styles.nameLine}>
                {" · "}
                <StatusWordsText words={line} variant="subhead" color={colors.muted} cap={NAME_MAX} />
              </Text>
            ) : null}
          </Text>
        </Glass>
      </PressScale>
    </View>
  );
}

const styles = StyleSheet.create({
  // The squash and the tilt turn round its feet.
  // The bar lays its title out in its row: the body's box rises over the row's top and its feet stand under it.
  bodyRow: { width: BODY_BOX, height: BAR_ROW, justifyContent: "flex-end" },
  body: { width: BODY_BOX, height: BODY_BOX, transformOrigin: "50% 100%" },
  caster: { position: "absolute", shadowOpacity: 0.28, shadowRadius: 8, shadowOffset: { width: 0, height: 6 } },
  layer: { position: "absolute" },
  person: { width: PERSON_FACE, height: PERSON_FACE },
  center: { alignItems: "center", justifyContent: "center" },
  members: { height: TOUCH },
  portrait: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
  },
  lift: {
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 3 },
  },
  nameSlot: { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 2 },
  behindName: { position: "absolute", top: -MEMBER_NAME_TOP },
  name: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    height: NAME_PILL.height,
    paddingHorizontal: 12,
    borderRadius: NAME_PILL.height / 2,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  nameWords: { flexShrink: 1, fontWeight: "600", lineHeight: 20 },
  nameLine: { fontSize: 14, lineHeight: 20, fontWeight: "400" },
});
