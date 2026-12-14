import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { EmptyState, GroupedHeader, Segmented, SkeletonList, Text } from "@/ui";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { PushedHeader } from "../shared/parts";
import { callClock, callMinutes, identityOf, transcriptParagraphs } from "./logic";
import { useTranscript } from "./queries";
import { ownerName, recapOpened } from "./RecapCard";

type Tab = "recap" | "transcript";

/**
 * A call's whole recap (ADR 0297), opened from its card: when and how long, who was in it, then Recap (action items
 * first, decisions, the summary by section) or Transcript (what each one said, merged by speaker), as the web's panel.
 */
export function RecapScreen({ callId }: { callId: string }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const card = recapOpened(callId);
  const [tab, setTab] = useState<Tab>("recap");
  const transcript = useTranscript(callId, tab === "transcript");
  if (!card)
    return (
      <>
        <PushedHeader title={t("mobile.phoneCall.recap.title")} />
        <EmptyState icon="call" title={t("mobile.phoneCall.recap.missing")} />
      </>
    );
  const when = card.startedAt
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(card.startedAt),
      )
    : "";
  return (
    <>
      <PushedHeader title={card.title || t("mobile.phoneCall.recap.title")} />
      <ScrollView contentContainerStyle={styles.page}>
        <Text variant="footnote" tone="muted">
          {[when, t("mobile.phoneCall.recap.minutes", { count: callMinutes(card.durationMs) })]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <View style={styles.faces}>
          {card.participants.map((p) => (
            <Face key={`${p.kind}:${p.id}`} who={{ type: p.kind, id: p.id }} size={28} live={false} />
          ))}
        </View>
        <Segmented
          items={[
            { key: "recap", label: t("mobile.phoneCall.recap.tabRecap") },
            { key: "transcript", label: t("mobile.phoneCall.recap.tabTranscript") },
          ]}
          value={tab}
          onChange={(key) => setTab(key as Tab)}
          wide
        />
        {tab === "recap" ? (
          <>
            {card.actionItems.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.actionItems")}</GroupedHeader>
                {card.actionItems.map((item) => (
                  <View key={item.id} style={styles.item}>
                    {item.owner ? (
                      <Face who={{ type: item.owner.kind, id: item.owner.id }} size={24} live={false} />
                    ) : null}
                    <View style={styles.itemWords}>
                      <Text variant="body">{item.text}</Text>
                      <Text variant="footnote" tone="muted">
                        {[
                          ownerName(t, dir.nameOf, card, item),
                          item.due ? t("mobile.phoneCall.recap.due", { date: item.due }) : null,
                          item.taskNumber !== null
                            ? t("mobile.phoneCall.recap.task", { number: item.taskNumber })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
            {card.decisions.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.decisions")}</GroupedHeader>
                {card.decisions.map((d, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the recap's decisions, fixed once posted
                  <Text key={i} variant="body">
                    {d}
                  </Text>
                ))}
              </View>
            ) : null}
            {card.sections.length > 0 ? (
              <View style={styles.block}>
                <GroupedHeader>{t("mobile.phoneCall.recap.summary")}</GroupedHeader>
                {card.sections.map((s, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the recap's sections, fixed once posted
                  <View key={i} style={styles.section}>
                    <Text variant="title">
                      {s.title}
                      {s.atMs !== null ? <Text variant="footnote" tone="muted">{`  ${callClock(s.atMs)}`}</Text> : null}
                    </Text>
                    <Text variant="body">{s.text}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        ) : transcript.isPending ? (
          <SkeletonList rows={6} />
        ) : transcript.isError ? (
          <LoadFailed onRetry={() => void transcript.refetch()} />
        ) : (transcript.data?.items.length ?? 0) === 0 ? (
          <EmptyState icon="captions" title={t("mobile.phoneCall.recap.noTranscript")} size="inline" />
        ) : (
          transcriptParagraphs(transcript.data?.items ?? []).map((p) => {
            const who = identityOf(p.speaker);
            return (
              <View key={`${p.speaker}:${p.startMs}`} style={styles.paragraph}>
                <Text variant="label">
                  {who ? dir.nameOf({ type: who.kind, id: who.id }) : ""}
                  <Text variant="footnote" tone="muted">{`  ${callClock(p.startMs)}`}</Text>
                </Text>
                <Text variant="body">{p.text}</Text>
              </View>
            );
          })
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SCREEN_X, paddingVertical: SPACE[4], gap: SPACE[4] },
  faces: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[1] },
  block: { gap: SPACE[3] },
  item: { flexDirection: "row", gap: SPACE[3], alignItems: "flex-start" },
  itemWords: { flex: 1, minWidth: 0, gap: SPACE[1] },
  section: { gap: SPACE[1] },
  paragraph: { gap: SPACE[1] },
});
