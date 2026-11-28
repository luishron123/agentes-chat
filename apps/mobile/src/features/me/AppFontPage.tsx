import {
  type UserFont,
  useRemoveUserFont,
  useSetChatPrefs,
  useUploadUserFont,
  useUserFonts,
} from "@agenteschat/client";
import {
  type AppFont,
  appFontOf,
  chatLookOf,
  DEFAULT_APP_FONT,
  MAX_USER_FONTS,
  SYSTEM_APP_FONT,
  textSizeOf,
  userFontIdOf,
} from "@agenteschat/client/lib/chat-look";
import { errorText } from "@agenteschat/client/lib/errors";
import { defaultWallpaperOf, resolveWallpaper } from "@agenteschat/client/lib/wallpaper";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { catalogFont, FONT_CATEGORIES } from "@agenteschat/live";
import * as DocumentPicker from "expo-document-picker";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  type FilterItem,
  Filters,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  haptics,
  Icon,
  SCREEN_X,
  SearchField,
  Text,
  useTheme,
  useToast,
} from "@/ui";
import { uploadPart } from "../files/upload-part";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import {
  type AppFontCategoryFilter,
  appFontDisplayName,
  filterAppFonts,
  MOBILE_FONT_MAX_MB,
  pickAndUploadFont,
} from "./app-font-logic";
import { ChatPreview, SAMPLE_HUE } from "./ChatLookPage";

/**
 * App-wide typeface picker (ADR 0220 addendum): live UI + conversation preview, search, category pills,
 * Onest + System / Arial quick picks, personal uploaded fonts, and the 45-family server catalog.
 */
export function AppFontPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const { colors } = useTheme();
  const { orgId, org } = useOrg();
  const prefs = org?.chatPrefs;
  const setPrefs = useSetChatPrefs(orgId);
  const userFontsQuery = useUserFonts(true);
  const uploadFont = useUploadUserFont();
  const removeFont = useRemoveUserFont();

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<AppFontCategoryFilter>("all");
  const [picking, setPicking] = useState(false);

  const activeFont = appFontOf(prefs);
  const userFonts = userFontsQuery.data?.fonts ?? [];
  const limit = userFontsQuery.data?.limit ?? MAX_USER_FONTS;
  const busy = picking || uploadFont.isPending || removeFont.isPending;

  const { style, tone } = chatLookOf(prefs, true, isPersonal(org), "phone");
  const wallpaper = resolveWallpaper(defaultWallpaperOf(prefs), SAMPLE_HUE);
  const textSize = textSizeOf(prefs);

  const pick = (font: AppFont) => {
    if (font === activeFont) return;
    haptics.selection();
    setPrefs.mutate(
      { font },
      {
        onError: (e) => toast({ title: errorText(t, e) || t("settings.account.chat.font.failed"), icon: "x" }),
      },
    );
  };

  const removeCustom = async (font: UserFont) => {
    if (busy) return;
    haptics.selection();
    try {
      await removeFont.mutateAsync(font.id);
      if (userFontIdOf(activeFont) === font.id.toLowerCase()) {
        setPrefs.mutate({ font: DEFAULT_APP_FONT });
      }
    } catch (e) {
      toast({ title: errorText(t, e), icon: "x" });
    }
  };

  const uploadCustom = async () => {
    if (busy || userFonts.length >= limit) return;
    setPicking(true);
    try {
      await pickAndUploadFont({
        pickDocument: () => DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false }),
        upload: (file) => uploadFont.mutateAsync({ file: uploadPart(file), fileName: file.name }),
        onUploaded: (created) => {
          haptics.selection();
          setPrefs.mutate(
            { font: created.ref },
            {
              onError: (e) => toast({ title: errorText(t, e) || t("settings.account.chat.font.failed"), icon: "x" }),
            },
          );
        },
        onValidationError: (reason) => {
          toast({
            title:
              reason === "notFont"
                ? t("live.type.notFont")
                : t("settings.account.chat.font.tooLarge", { max: MOBILE_FONT_MAX_MB }),
            icon: "x",
          });
        },
        onError: (e) => {
          toast({ title: errorText(t, e) || t("settings.account.chat.font.failed"), icon: "x" });
        },
      });
    } finally {
      setPicking(false);
    }
  };

  const filtered = filterAppFonts(query, category, userFonts, {
    defaultTag: t("settings.account.chat.font.defaultTag"),
    system: t("settings.account.chat.font.system"),
    categoryLabel: (c) => t(`live.type.groups.${c}`),
  });

  const filterItems: FilterItem[] = [
    { key: "all", label: t("settings.account.chat.font.allCategories") },
    ...FONT_CATEGORIES.map((c) => ({ key: c, label: t(`live.type.groups.${c}`) })),
  ];

  const onestFamily = catalogFont(DEFAULT_APP_FONT)?.family ?? "Onest";
  const currentName = appFontDisplayName(activeFont, userFonts, {
    system: t("settings.account.chat.font.system"),
    customFont: t("settings.account.chat.font.customFont"),
  });
  const hasAny =
    filtered.showOnest || filtered.showSystem || filtered.userFonts.length > 0 || filtered.catalog.length > 0;

  return (
    <PushedLargeTitle title={t("settings.account.chat.font.title")} grouped>
      <View style={styles.body}>
        <Text variant="subhead" tone="faint">
          {t("settings.account.chat.font.help")}
        </Text>
        <View style={styles.gap} />
        <View style={[styles.specimen, { backgroundColor: colors.raised, borderColor: colors.line2 }]}>
          <View style={styles.specimenHead}>
            <View style={styles.specimenTitleRow}>
              <Icon name="sparkle" size={16} color={colors.ink} />
              <Text variant="title" numberOfLines={1}>
                {t("settings.account.chat.font.previewHeading")}
              </Text>
            </View>
            <Text variant="caption" tone="muted" numberOfLines={1}>
              {currentName}
            </Text>
          </View>
          <Text variant="subhead" tone="ink2">
            {t("settings.account.chat.font.previewBody")}
          </Text>
          <Text variant="footnote" tone="faint" style={styles.tabular}>
            {t("settings.account.chat.font.previewCount")}
          </Text>
        </View>
        <View style={styles.gap} />
        <ChatPreview style={style} tone={tone} size={textSize} dm wallpaper={wallpaper} />
        <View style={styles.gap} />
        <SearchField
          raised
          value={query}
          onChangeText={setQuery}
          placeholder={t("settings.account.chat.font.search")}
          accessibilityLabel={t("settings.account.chat.font.search")}
        />
      </View>
      <View style={styles.filterGap} />
      <Filters items={filterItems} value={category} onChange={(k) => setCategory(k as AppFontCategoryFilter)} />
      <View style={styles.body}>
        {filtered.showOnest || filtered.showSystem ? (
          <>
            <View style={styles.listGap} />
            <GroupedList>
              {filtered.showOnest ? (
                <GroupedRow
                  label={onestFamily}
                  sub={t("settings.account.chat.font.onestDesc")}
                  value={t("settings.account.chat.font.defaultTag")}
                  checked={activeFont === DEFAULT_APP_FONT}
                  onPress={() => pick(DEFAULT_APP_FONT)}
                />
              ) : null}
              {filtered.showSystem ? (
                <GroupedRow
                  label={t("settings.account.chat.font.system")}
                  sub={t("settings.account.chat.font.systemDesc")}
                  checked={activeFont === SYSTEM_APP_FONT}
                  onPress={() => pick(SYSTEM_APP_FONT)}
                />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {category === "all" ? (
          <>
            <GroupedHeader
              aside={
                <Text variant="footnote" tone="faint" style={styles.tabular}>
                  {t("settings.account.chat.font.yourFontsLimit", { count: userFonts.length, limit })}
                </Text>
              }
            >
              {t("settings.account.chat.font.yourFonts")}
            </GroupedHeader>
            <GroupedList>
              {filtered.userFonts.map((f) => (
                <GroupedRow
                  key={f.id}
                  label={f.family}
                  value={f.format.toUpperCase()}
                  checked={userFontIdOf(activeFont) === f.id.toLowerCase()}
                  onPress={() => pick(f.ref)}
                  remove={{
                    label: t("settings.account.chat.font.removeFont", { name: f.family }),
                    onPress: () => void removeCustom(f),
                  }}
                />
              ))}
              {!query.trim() ? (
                <GroupedRow
                  icon="plus"
                  label={t("settings.account.chat.font.upload")}
                  sub={t("settings.account.chat.font.uploadHint", { max: MOBILE_FONT_MAX_MB })}
                  disabled={busy || userFonts.length >= limit}
                  onPress={() => void uploadCustom()}
                />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {filtered.catalog.length > 0 ? (
          <>
            <GroupedHeader>{t("settings.account.chat.font.catalogTitle")}</GroupedHeader>
            <GroupedList>
              {filtered.catalog.map((f) => (
                <GroupedRow
                  key={f.id}
                  label={f.family}
                  sub={t(`live.type.groups.${f.category}`)}
                  checked={activeFont === f.id}
                  onPress={() => pick(f.id)}
                />
              ))}
            </GroupedList>
          </>
        ) : null}

        {!hasAny ? <GroupedFooter>{t("live.type.noResults")}</GroupedFooter> : null}
        <View style={styles.endGap} />
      </View>
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: SCREEN_X, paddingTop: 4 },
  gap: { height: 14 },
  filterGap: { height: 12 },
  listGap: { height: 10 },
  endGap: { height: 24 },
  specimen: {
    padding: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  specimenHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  specimenTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});
