import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { CallerSky } from "@/sky/Sky";
import { SheetSurface, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { RING_FACE } from "../push-faces/ring-frames";
import { RingingFace } from "./parts";

/** Under this the caller's face gives its room to who calls and why. */
const SHORT_PHONE = 600;

/**
 * Where a call rings: the caller standing in their sky (an agent's in its own color), the rings going out from their
 * face, who and where under it (`children`), Decline and Answer at the foot. An Android phone whose app is closed
 * draws the same place by itself: `RingScene.kt` in modules/push-faces takes every change made here.
 */
export function RingPage({
  agent,
  color,
  face,
  actions,
  children,
}: {
  agent: boolean;
  /** An agent's own color. */
  color?: AgentColorName | undefined;
  /** The caller at that size; null while nobody is known to call. */
  face: ((size: number) => ReactNode) | null;
  actions: ReactNode;
  children: ReactNode;
}) {
  const { colors, scheme } = useTheme();
  // An outline's gray is all but the tone of the sky behind it.
  const ring = scheme === "dark" ? colors.ink : colors.muted;
  const size = useWindowDimensions().height < SHORT_PHONE ? RING_FACE * 0.6 : RING_FACE;
  const [height, setHeight] = useState(0);
  const [top, setTop] = useState<number | null>(null);
  return (
    <SheetSurface>
      <View style={styles.page} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
        {height > 0 && top !== null ? (
          <CallerSky glow={(top + size / 2) / height} color={color} style={StyleSheet.absoluteFill} />
        ) : null}
        {/* On a small phone with the largest text, a long name and a long reason are taller than the room over the keys. */}
        <ScrollView alwaysBounceVertical={false} contentContainerStyle={styles.words}>
          {face ? (
            <View style={styles.face} onLayout={(e) => setTop(e.nativeEvent.layout.y)}>
              <RingingFace agent={agent} size={size} color={ring}>
                {face(size)}
              </RingingFace>
            </View>
          ) : null}
          {children}
        </ScrollView>
        <View style={styles.actions}>{actions}</View>
      </View>
    </SheetSurface>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  words: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: SPACE[4], padding: SPACE[6] },
  face: { marginVertical: SPACE[4] },
  actions: { flexDirection: "row", justifyContent: "space-around", paddingBottom: SPACE[8] },
});
