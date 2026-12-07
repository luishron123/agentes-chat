import { namesText } from "@agenteschat/client/lib/format";
import { type AgentTalkState, talkSideParts } from "@agenteschat/client/lib/talk-line";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { LineIcon, Text, usePulse } from "@/ui";
import { AgentWho } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { useRowDirectory } from "./row-data";

/** The arrows between the two sides, the web's. */
const ARROWS = 16;

/**
 * One agent asking another, as the web's `AgentTalkLine` (`talk-line.ts`): "[face] Theo ⇄ [face] Atlas", each face
 * right before its own name, centred, with no verb, subject, place, time, preview or hairlines. The arrows carry the
 * state while it isn't done: the working agent's colour with a soft pulse (still when the phone asks for less motion),
 * amber when it waits on the reader, red when it failed; the label says it in words. A tap opens the two agents'
 * conversation (`onOpen`).
 */
export function AgentTalkLine({
  askers,
  asked,
  state,
  onOpen,
  hint,
  below,
}: {
  askers: readonly string[];
  asked: readonly string[];
  state: AgentTalkState | null;
  onOpen?: () => void;
  /** What the line leaves out (why it failed), read to a screen reader. */
  hint?: string | null;
  below?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const dir = useRowDirectory();
  const c = useColors();
  const nameOf = (id: string) => dir.agentById.get(id)?.name ?? t("mobile.chat.someone");
  const from = namesText(t, askers.map(nameOf), 2);
  const to = namesText(t, asked.map(nameOf), 2);
  const talking = t("agentTalk.talking", { from, to });
  const word = state ? t(state.key as "chat.consultPair.asking", state.values) : null;
  const worker = dir.agentById.get(asked[0] ?? "");
  const tone =
    state?.tone === "failed"
      ? c.danger
      : state?.tone === "waiting"
        ? c.amberInk
        : state?.tone === "working"
          ? worker
            ? gradientOf(agentLook(worker).color)[1]
            : c.agent
          : c.faint;
  const side = (ids: readonly string[]) =>
    talkSideParts(i18n.language, ids, (count) => t("notifications.namesMore", { count })).map((p, k) =>
      typeof p === "string" ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: a list's words have no identity of their own
        <Fragment key={k}>{p}</Fragment>
      ) : (
        <AgentWho key={p.agentId} agentId={p.agentId} name={nameOf(p.agentId)} lead={k === 0} />
      ),
    );
  return (
    <View style={styles.line}>
      <Pressable
        onPress={onOpen}
        disabled={!onOpen}
        accessibilityRole="button"
        accessibilityLabel={[talking, word].filter(Boolean).join(", ")}
        accessibilityHint={hint || undefined}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.plate }]}
      >
        <View style={styles.words}>
          <Text variant="footnote" tone="ink2" style={styles.name}>
            {side(askers)}
          </Text>
          {state?.tone === "working" ? (
            <Pulsing>
              <LineIcon variant="footnote" name="swap" size={ARROWS} color={tone} />
            </Pulsing>
          ) : (
            <View style={styles.arrows}>
              <LineIcon variant="footnote" name="swap" size={ARROWS} color={tone} />
            </View>
          )}
          <Text variant="footnote" tone="ink2" style={styles.name}>
            {side(asked)}
          </Text>
        </View>
      </Pressable>
      {below}
    </View>
  );
}

/** The arrows at work: the kit's soft pulse, a clock running only while one is at work. */
function Pulsing({ children }: { children: ReactNode }) {
  const pulse = usePulse();
  return <Animated.View style={[styles.arrows, pulse]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  line: { alignItems: "center", paddingHorizontal: 16, gap: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    maxWidth: "100%",
    minHeight: 32,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  words: {
    flexDirection: "row",
    flexWrap: "wrap",
    flexShrink: 1,
    justifyContent: "center",
    alignItems: "flex-start",
  },
  name: { textAlign: "center" },
  arrows: { marginHorizontal: 4 },
});
