import type { Message } from "@agenteschat/client";
import { formatMarkdownQuote } from "@agenteschat/ui/quote-format";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { Button, Icon, Text, TOUCH, useSystemText } from "@/ui";
import { Face } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { type PendingTextQuote, quotedTextOf, selectedQuoteSlice } from "./quote-text";

const X = 16;

/**
 * Picks a passage from a message to quote in the composer: a read-only selectable TextInput lets the person drag the
 * platform's native selection handles without a custom native module, or quote the whole message in one tap.
 */
export function QuoteTextSheet({ message, onQuote }: { message: Message; onQuote: (raw: string) => void }) {
  const { t } = useTranslation();
  const c = useColors();
  const sheet = useSheet();
  const words = useSystemText("body");
  const sourceText = quotedTextOf(message.body, message.meta);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const picked = selectedQuoteSlice(sourceText, selection.start, selection.end);
  const target = picked || sourceText;
  const markdown = formatMarkdownQuote(target);

  const commit = () => {
    if (!markdown) return;
    onQuote(target);
    sheet.close();
  };

  return (
    <>
      <SheetTitle
        leading={<Face who={message.author} size={28} live={false} />}
        title={t("mobile.chat.quoteText")}
        subtitle={t("mobile.chat.quoteHint")}
      />
      <TextInput
        multiline
        editable={false}
        scrollEnabled
        value={sourceText}
        onSelectionChange={(e) => setSelection(e.nativeEvent.selection)}
        accessibilityLabel={t("mobile.chat.quoteText")}
        textAlignVertical="top"
        style={[styles.excerpt, words, { backgroundColor: c.raised, color: c.ink, borderColor: c.line }]}
      />
      <Button
        variant="primary"
        wide
        icon="quote"
        label={picked ? t("mobile.chat.quoteSelection") : t("mobile.chat.quoteWhole")}
        disabled={!markdown}
        onPress={commit}
      />
    </>
  );
}

/** Compact removable quote pills stacked above the mobile composer; expanded into `> …` Markdown on send. */
export function QuotePillsBar({
  quotes,
  onRemove,
}: {
  quotes: readonly PendingTextQuote[];
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  if (quotes.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      style={styles.strip}
      contentContainerStyle={styles.stripRow}
    >
      {quotes.map((q) => (
        <View key={q.id} style={[styles.pill, { backgroundColor: c.sunken }]}>
          <Icon name="quote" size={14} color={c.muted} />
          <Text variant="footnote" tone="ink2" numberOfLines={1} style={styles.pillText}>
            {q.preview}
          </Text>
          <Pressable
            onPress={() => onRemove(q.id)}
            accessibilityRole="button"
            accessibilityLabel={
              q.preview ? `${t("mobile.chat.removeQuote")}: ${q.preview}` : t("mobile.chat.removeQuote")
            }
            hitSlop={(TOUCH - X) / 2}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Icon name="x" size={X} color={c.muted} />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  excerpt: {
    minHeight: 110,
    maxHeight: 260,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
  },
  strip: { marginBottom: 6 },
  stripRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    maxWidth: 260,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  pillText: { flexShrink: 1, fontWeight: "500" },
  pressed: { opacity: 0.6 },
});
