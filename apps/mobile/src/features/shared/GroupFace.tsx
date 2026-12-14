import { memo } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Icon, Text } from "@/ui";
import { AgentPortrait, Face } from "./Face";
import { groupCells } from "./group-face";
import { useColors } from "./hooks";

/** The most faces a group's face shows: two, on a diagonal. */
const FACES = 2;

/**
 * A group's first two members, agents first, on a diagonal in one avatar's space (ADR 0159). Each portrait stands
 * on the row itself, leaving the opposite corner for the count. Each working agent keeps its aura (ADR 0084 §26).
 */
export const GroupFace = memo(function GroupFace({
  agentIds,
  personIds = [],
  count,
  size,
  tile,
  working,
}: {
  /** Its agents, in the order they joined (the channel list's `agentIds`). */
  agentIds: readonly string[];
  /** Its people other than the viewer, in the order they joined (the channel list's `personIds`). */
  personIds?: readonly string[];
  size: number;
  /** How many it has in all, when the ids hold only the first ones. */
  count?: number;
  /**
   * The fill of the "+N" and of the empty tile: the sunken tone, a step off a list's page, unless what it stands on is in that tone
   * (Android's bar, `ChannelPill`) and hands it one of its own.
   */
  tile?: string | undefined;
  /** Its agents at work now: their faces wear their aura. */
  working?: readonly string[] | undefined;
}) {
  const c = useColors();
  // On Android the bar, sheets and lists all sit on surfaces as light as the sunken tone: the tonal fill is a step
  // off any of them.
  const fill = tile ?? (Platform.OS === "android" ? c.tonal : c.sunken);
  const members = [
    ...agentIds.map((id) => ({ type: "agent" as const, id })),
    ...personIds.map((id) => ({ type: "person" as const, id })),
  ];
  const shown = members.slice(0, FACES);
  const more = Math.max(count ?? members.length, members.length) - shown.length;
  const box = { width: size, height: size };
  if (shown.length === 0)
    return (
      <View
        style={[styles.empty, box, { borderRadius: Math.round(size * 0.3), backgroundColor: fill }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Icon name="members" size={Math.round(size * 0.4)} color={c.faint} />
      </View>
    );
  const { cell, at, badge } = groupCells(shown.length, size, more);
  return (
    <View style={box} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {shown.map((m, i) => (
        <View key={`${m.type}:${m.id}`} style={[styles.cell, at[i]]}>
          {m.type === "agent" ? (
            <AgentPortrait agentId={m.id} size={cell} working={working?.includes(m.id) ?? false} />
          ) : (
            <Face who={m} size={cell} live={false} />
          )}
        </View>
      ))}
      {badge ? (
        <View
          style={[
            styles.more,
            {
              top: badge.top,
              width: badge.width,
              height: badge.height,
              borderRadius: badge.height / 2,
              backgroundColor: fill,
            },
          ]}
        >
          <Text
            variant="caption"
            tone="muted"
            adjustsFontSizeToFit
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={[styles.count, { fontSize: badge.font, lineHeight: badge.height }]}
          >
            {badge.label}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  empty: { alignItems: "center", justifyContent: "center" },
  cell: { position: "absolute" },
  more: { position: "absolute", right: 0, alignItems: "center", justifyContent: "center" },
  count: { fontWeight: "600", fontVariant: ["tabular-nums"], includeFontPadding: false },
});
