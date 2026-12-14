import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";
import { useTheme } from "./theme";

export interface Fact {
  key: string;
  /** An icon name, or a node in its place (a connector's logo, 16 points). */
  icon: IconName | ReactNode;
  label: string;
  value: string;
  /** `waiting` (amber) for what calls for care, `done` (green) for a result. */
  tone?: "waiting" | "done";
}

/**
 * The web's `FactStrip` ("Onde · Efeito · Prazo"): each fact one line, its icon, its label and its value. Each is as
 * wide as its words; one that doesn't fit moves whole to the next line, and only a value wider than the screen wraps.
 */
export function FactStrip({ facts }: { facts: Fact[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.strip}>
      {facts.map((f) => {
        const ink = f.tone === "waiting" ? colors.amberInk : undefined;
        return (
          <View key={f.key} style={styles.fact} accessible accessibilityLabel={`${f.label}: ${f.value}`}>
            {typeof f.icon === "string" ? (
              <Icon name={f.icon as IconName} size={14} color={ink ?? colors.muted} />
            ) : (
              f.icon
            )}
            <Text variant="subhead" tone="faint" style={styles.shrink}>
              {f.label}{" "}
              <Text
                variant="subhead"
                tone={f.tone === "done" ? "ok" : undefined}
                style={[styles.value, ink ? { color: ink } : null]}
              >
                {f.value}
              </Text>
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 8 },
  fact: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 4 },
  shrink: { flexShrink: 1 },
  value: { fontWeight: "600" },
});
