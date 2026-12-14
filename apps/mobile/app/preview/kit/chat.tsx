import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentRef, useRef, useState } from "react";
import { Platform, Text as RNText, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatPeek } from "@/features/chat/ChatPeek";
import { ChatWallpaper } from "@/features/chat/ChatWallpaper";
import { PEEK_AT } from "@/features/chat/peek";
import { DockBox } from "@/features/chat/screen/ChatDock";
import { MenuBar } from "@/features/chat/screen/ChatHeader";
import { DOCK_SIDE } from "@/features/chat/screen/constants";
import { MemberButton, MemberPhoto, MemberPortraits } from "@/features/chat/screen/HeaderWho";
import { ChannelName } from "@/features/chat/screen/pills";
import {
  FRONT_TILE,
  MEMBER_TILE,
  memberLayers,
  nameDropOf,
  nameTopOf,
  TOP_EDGE_REACH,
} from "@/features/chat/screen/who-logic";
import { useTour } from "@/features/preview/tour";
import { AgentPortrait } from "@/features/shared/Face";
import { PushedHeader } from "@/features/shared/parts";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { Composer, PersonAvatar, SCREEN_X, Text } from "@/ui";
import { chatScrollAnchor, EdgeBlur } from "@/ui/EdgeBlur";
import { ToastAnchorInView } from "@/ui/Toast";
import { useTheme } from "@/ui/theme";

/**
 * Measuring builds only: a conversation's page reduced to its bar and its foot: the system's bar with the name, a few
 * lines standing for messages, and the composer at the foot as a conversation docks it.
 */
export default function PreviewKitChat() {
  const { v } = useLocalSearchParams<{ v?: string }>();
  return v === "edge" && Platform.OS === "ios" ? <HeaderPreview /> : <DockPreview />;
}

const noop = () => {};
const sample = [
  "No resumo da manhã, separei os gráficos por região e coloquei a evolução das vendas logo abaixo.",
  "Podemos abrir a apresentação com os resultados do trimestre e deixar as perguntas para o final.",
  "As imagens e os dados de cada equipe já estão na pasta compartilhada.",
  "Perfeito, vou revisar a versão final agora. Quando terminar, te aviso por aqui.",
];

/** `preview/kit?page=chat&v=edge` on the iOS runner. Check a flat background and text passing under the glass. */
function HeaderPreview() {
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  const bar = useHeaderHeight();
  const { width, height: screen } = useWindowDimensions();
  const pull = useSharedValue(0);
  const boxHeight = useSharedValue(0);
  const keyboardAt = { height: useSharedValue(0), progress: useSharedValue(0) };
  const [paper, setPaper] = useState(false);
  const [agentInFront, setAgentInFront] = useState(false);
  const wallpaper = { kind: "drawings", color: "mist" } as const;
  const height = bar + nameDropOf(safe.top, bar, true);
  const band = height + TOP_EDGE_REACH;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useTour([
    { name: "header-rest", ms: 500 },
    { name: "header-text", ms: 500, run: () => scroll.current?.scrollTo({ y: band, animated: false }) },
    {
      name: "peek-on-paper",
      ms: 700,
      run: () => {
        setPaper(true);
        pull.set(PEEK_AT);
      },
    },
    { name: "agent-in-front", ms: 500, run: () => setAgentInFront(true) },
    { name: "done", ms: 0 },
  ]);
  const size = MEMBER_TILE.ios;
  const { back, front } = memberLayers(agentInFront ? ["João", "agent", "Maria"] : ["João", "Maria", "agent"]);
  const portrait = (name: string, tile: number) =>
    name === "agent" ? (
      <AgentPortrait key={name} size={tile} agentId="preview-agent" />
    ) : (
      <MemberPhoto key={name} tile={tile}>
        <PersonAvatar size={tile} radius={Math.round(tile * 0.3)} name={name} />
      </MemberPhoto>
    );
  const members = (
    <MemberPortraits tile={size}>{back.map((name) => (name ? portrait(name, size) : null))}</MemberPortraits>
  );
  return (
    <SheetHostProvider>
      <View style={[styles.fill, { backgroundColor: colors.bg }]}>
        {paper ? (
          <ChatWallpaper wallpaper={wallpaper} width={width} height={screen} style={StyleSheet.absoluteFill} />
        ) : null}
        <MenuBar
          title="Equipe"
          pill={
            <MemberButton count={back.length} onPress={noop} onHold={noop}>
              {front ? portrait(front, FRONT_TILE) : null}
            </MemberButton>
          }
          label="Opções"
          work={[]}
          waiting={0}
          onPress={noop}
          options={{ kind: "conversation", channelId: "preview-channel", onPins: noop, onSearch: noop }}
        />
        <ScrollView
          ref={scroll}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={[styles.history, { paddingTop: band, minHeight: screen + band }]}
        >
          {chatScrollAnchor}
          <View style={[styles.message, { backgroundColor: colors.plate }]}>
            {sample.map((line) => (
              <Text key={line}>{line}</Text>
            ))}
          </View>
        </ScrollView>
        <DockBox
          bottomPad={Math.max(safe.bottom, 10)}
          wall={paper ? { wallpaper, strength: 1, size: { width, height: screen } } : null}
          boxHeight={boxHeight}
          onLayout={(event) => boxHeight.set(event.nativeEvent.layout.height)}
          keyboardAt={keyboardAt}
          lift={0}
        >
          <ChatPeek agentId="preview-agent" pull={pull} />
          <Composer placeholder="Mensagem em #Equipe" onSend={noop} onPlus={noop} />
        </DockBox>
        <EdgeBlur edge="top" color={colors.bg} hold={safe.top / band} style={{ top: 0, height: band }} />
        <ChannelName
          title={agentInFront ? "Planejamento de campanhas e parcerias" : "Equipe"}
          subtitle="4 membros"
          locked={false}
          group={false}
          portraits={members}
          top={nameTopOf(safe.top, true)}
          label="Equipe"
          onPress={noop}
          onHold={noop}
          holdHint="Opções"
        />
      </View>
    </SheetHostProvider>
  );
}

function DockPreview() {
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  // The dock's height, which Android's snackbar keeps over, as the conversation publishes it (ChatScreen's DockRoom).
  const [dock, setDock] = useState(0);
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <PushedHeader title="Atlas" />
      <View style={styles.messages}>
        {["Bom dia! O relatório de vendas está no Drive.", "Quer que eu mande para o time?"].map((line) => (
          <View key={line} style={[styles.bubble, { backgroundColor: colors.plate }]}>
            <RNText style={{ color: colors.ink, fontSize: 16 }}>{line}</RNText>
          </View>
        ))}
      </View>
      <KeyboardStickyView>
        {/* Inset from the sides and the foot as the conversation's dock does (ChatDock's `composer`, ChatScreen's
            `bottomPad`): the bar has no side inset of its own. */}
        <View
          style={[styles.dock, { paddingBottom: Math.max(safe.bottom, 10) }]}
          onLayout={(e) => setDock(Math.round(e.nativeEvent.layout.height))}
        >
          <Composer placeholder="Mensagem" onSend={() => {}} onPlus={() => {}} />
        </View>
        {Platform.OS === "android" ? <ToastAnchorInView height={dock} ridesKeyboard /> : null}
      </KeyboardStickyView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  history: { paddingHorizontal: SCREEN_X },
  message: { padding: 16, gap: 12, borderRadius: 16 },
  messages: { flex: 1, justifyContent: "flex-end", gap: 8, paddingHorizontal: SCREEN_X, paddingBottom: 12 },
  dock: { paddingHorizontal: DOCK_SIDE, paddingTop: 6 },
  bubble: { alignSelf: "flex-start", borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, maxWidth: "80%" },
});
