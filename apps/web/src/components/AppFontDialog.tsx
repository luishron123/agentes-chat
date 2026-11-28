import {
  type UserFont,
  useRemoveUserFont,
  useSetChatPrefs,
  useUploadUserFont,
  useUserFonts,
} from "@agenteschat/client";
import {
  type AppFont,
  appFontCssFamily,
  appFontMetrics,
  appFontOf,
  chatLookOf,
  DEFAULT_APP_FONT,
  DEFAULT_TEXT_SIZE,
  facesShown,
  MAX_USER_FONTS,
  SYSTEM_APP_FONT,
  userFontIdOf,
} from "@agenteschat/client/lib/chat-look";
import { errorText } from "@agenteschat/client/lib/errors";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { catalogFont, FONT_CATALOG, FONT_CATEGORIES, type FontCategory } from "@agenteschat/live";
import {
  agentGradient,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  FilterToggle,
  Icon,
  Locked,
  MessageLookContext,
  SearchField,
} from "@agenteschat/ui";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { loadAppFontStylesheet } from "@/chat/look";
import { SAMPLE_AGENT, type SampleLine, SampleMini, SampleRows } from "@/components/ChatSamples";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./app-font.css";

const FONT_MAX_MB = 10;
const FONT_MAX_BYTES = FONT_MAX_MB * 1024 * 1024;
const FONT_FILE_EXT = /\.(ttf|otf|woff)$/i;

type CategoryFilter = "all" | FontCategory;

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Display label for the currently chosen app font preference. */
export function useAppFontName() {
  const { t } = useTranslation();
  return (font: AppFont | undefined, userFonts?: readonly UserFont[]) => {
    const chosen = font ?? DEFAULT_APP_FONT;
    if (chosen === SYSTEM_APP_FONT) return t("settings.account.chat.font.system");
    const userId = userFontIdOf(chosen);
    if (userId) {
      const custom = userFonts?.find((f) => f.id.toLowerCase() === userId);
      return custom ? custom.family : t("settings.account.chat.font.customFont");
    }
    return catalogFont(chosen)?.family ?? catalogFont(DEFAULT_APP_FONT)?.family ?? "Onest";
  };
}

/**
 * Settings › Conversations › Font picker dialog (ADR 0220 addendum): search across 45 catalog families
 * (including Lexend), System / Arial, and uploaded custom fonts (`.ttf`, `.otf`, `.woff`), with a live
 * specimen + conversation preview.
 */
export function AppFontDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("settings.account.chat.font.title")}
      closeLabel={t("common.close")}
      width={820}
      className="app-font-dialog"
    >
      <AppFontPicker onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

function AppFontPicker({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const fontName = useAppFontName();
  const setPrefs = useSetChatPrefs(org.id);
  const userFontsQuery = useUserFonts(true);
  const uploadFont = useUploadUserFont();
  const removeFont = useRemoveUserFont();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const fileInput = useRef<HTMLInputElement>(null);

  const userFonts = userFontsQuery.data?.fonts ?? [];
  const limit = userFontsQuery.data?.limit ?? MAX_USER_FONTS;
  const activeFont = appFontOf(org.chatPrefs);

  useEffect(() => {
    loadAppFontStylesheet(activeFont, userFonts);
  }, [activeFont, userFonts]);

  const busy = uploadFont.isPending || removeFont.isPending;

  const applyFont = (font: AppFont) => {
    loadAppFontStylesheet(font, userFonts);
    setPrefs.mutate(
      { font },
      {
        onError: (e) => toast.show(errorText(t, e) || t("settings.account.chat.font.failed"), "error"),
      },
    );
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file || busy) return;
    if (!FONT_FILE_EXT.test(file.name)) {
      toast.show(t("live.type.notFont"), "error");
      return;
    }
    if (file.size > FONT_MAX_BYTES) {
      toast.show(t("settings.account.chat.font.tooLarge", { max: FONT_MAX_MB }), "error");
      return;
    }
    try {
      const created = await uploadFont.mutateAsync({ file, fileName: file.name });
      loadAppFontStylesheet(created.ref, [...userFonts, created]);
      setPrefs.mutate(
        { font: created.ref },
        {
          onError: (e) => toast.show(errorText(t, e) || t("settings.account.chat.font.failed"), "error"),
        },
      );
    } catch (e) {
      toast.show(errorText(t, e), "error");
    }
  };

  const handleRemove = async (font: UserFont) => {
    if (busy) return;
    try {
      await removeFont.mutateAsync(font.id);
      if (userFontIdOf(activeFont) === font.id.toLowerCase()) {
        setPrefs.mutate({ font: DEFAULT_APP_FONT });
      }
    } catch (e) {
      toast.show(errorText(t, e), "error");
    }
  };

  const q = fold(query.trim());
  const matches = (terms: string[]) => !q || terms.some((term) => fold(term).includes(q));

  const showQuick = category === "all" || category === "sans";
  const onestEntry = catalogFont(DEFAULT_APP_FONT);
  const showOnest =
    showQuick && matches([onestEntry?.family ?? "Onest", DEFAULT_APP_FONT, t("settings.account.chat.font.defaultTag")]);
  const showSystem =
    showQuick && matches([t("settings.account.chat.font.system"), SYSTEM_APP_FONT, "Arial", "Helvetica"]);

  const filteredUserFonts = useMemo(() => {
    const hasMatch = (terms: string[]) => !q || terms.some((term) => fold(term).includes(q));
    return category === "all" ? userFonts.filter((f) => hasMatch([f.family, f.format, f.style])) : [];
  }, [category, userFonts, q]);

  const filteredCatalog = useMemo(() => {
    const hasMatch = (terms: string[]) => !q || terms.some((term) => fold(term).includes(q));
    return FONT_CATALOG.filter(
      (f) =>
        f.id !== DEFAULT_APP_FONT &&
        (category === "all" || f.category === category) &&
        hasMatch([f.family, f.id, t(`live.type.groups.${f.category}`)]),
    );
  }, [category, q, t]);

  const hasAny = showOnest || showSystem || filteredUserFonts.length > 0 || filteredCatalog.length > 0;

  const previewMetrics = appFontMetrics(activeFont, userFonts);
  const previewFamily = appFontCssFamily(activeFont);
  const previewStyle = {
    "--font-sans": previewFamily,
    "--cap-mid": `${previewMetrics.capMid}ex`,
    "--cap-top": `${previewMetrics.capTop}ex`,
    fontFamily: previewFamily,
  } as CSSProperties;

  const { style, tone } = chatLookOf(org.chatPrefs, true, isPersonal(org));
  const look = {
    style,
    tone,
    mine: agentGradient(SAMPLE_AGENT.color)[1],
    names: false,
    faces: facesShown(style, true),
  };
  const talk: SampleLine[] = [
    { who: "me", text: t("settings.account.chat.sample.ask"), time: "14:30" },
    { who: "agent", text: t("settings.account.chat.sample.answer"), time: "14:31" },
  ];

  const categories: { value: CategoryFilter; label: string }[] = [
    { value: "all", label: t("settings.account.chat.font.allCategories") },
    ...FONT_CATEGORIES.map((c) => ({ value: c, label: t(`live.type.groups.${c}`) })),
  ];

  return (
    <>
      <Locked when={busy}>
        <DialogBody className="app-font-dialog__body">
          <div className="app-font-dialog__cols">
            <div className="app-font-dialog__choices">
              <div className="app-font-dialog__controls">
                <SearchField
                  size="sm"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onClear={() => setQuery("")}
                  clearLabel={t("settings.account.chat.font.clearSearch")}
                  placeholder={t("settings.account.chat.font.search")}
                  aria-label={t("settings.account.chat.font.search")}
                />
                <div className="app-font-dialog__cats">
                  {categories.map((c) => (
                    <FilterToggle
                      key={c.value}
                      pressed={category === c.value}
                      onPressedChange={() => setCategory(c.value)}
                    >
                      {c.label}
                    </FilterToggle>
                  ))}
                </div>
              </div>

              <div className="app-font-dialog__scroll">
                {(showOnest || showSystem) && (
                  <div className="app-font-dialog__list">
                    {showOnest && (
                      <button
                        type="button"
                        className="app-font-option"
                        aria-pressed={activeFont === DEFAULT_APP_FONT}
                        onClick={() => applyFont(DEFAULT_APP_FONT)}
                      >
                        <span className="app-font-option__main">
                          <span
                            className="app-font-option__name"
                            style={{ fontFamily: appFontCssFamily(DEFAULT_APP_FONT) }}
                          >
                            {onestEntry?.family ?? "Onest"}
                          </span>
                          <span className="app-font-option__desc">{t("settings.account.chat.font.onestDesc")}</span>
                        </span>
                        <span className="app-font-option__meta">
                          <span className="app-font-option__tag">{t("settings.account.chat.font.defaultTag")}</span>
                          {activeFont === DEFAULT_APP_FONT && (
                            <Icon name="check" size={16} className="app-font-option__check" />
                          )}
                        </span>
                      </button>
                    )}
                    {showSystem && (
                      <button
                        type="button"
                        className="app-font-option"
                        aria-pressed={activeFont === SYSTEM_APP_FONT}
                        onClick={() => applyFont(SYSTEM_APP_FONT)}
                      >
                        <span className="app-font-option__main">
                          <span
                            className="app-font-option__name"
                            style={{ fontFamily: appFontCssFamily(SYSTEM_APP_FONT) }}
                          >
                            {t("settings.account.chat.font.system")}
                          </span>
                          <span className="app-font-option__desc">{t("settings.account.chat.font.systemDesc")}</span>
                        </span>
                        <span className="app-font-option__meta">
                          {activeFont === SYSTEM_APP_FONT && (
                            <Icon name="check" size={16} className="app-font-option__check" />
                          )}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {category === "all" && (
                  <div className="app-font-dialog__section">
                    <div className="app-font-dialog__head">
                      <span className="app-font-dialog__section-title">
                        {t("settings.account.chat.font.yourFonts")}
                      </span>
                      <span className="app-font-dialog__limit">
                        {t("settings.account.chat.font.yourFontsLimit", { count: userFonts.length, limit })}
                      </span>
                    </div>
                    {filteredUserFonts.length > 0 && (
                      <div className="app-font-dialog__list">
                        {filteredUserFonts.map((f) => {
                          const selected = userFontIdOf(activeFont) === f.id.toLowerCase();
                          return (
                            <div key={f.id} className="app-font-dialog__user-row">
                              <button
                                type="button"
                                className="app-font-option"
                                aria-pressed={selected}
                                onMouseEnter={() => loadAppFontStylesheet(f.ref, userFonts)}
                                onFocus={() => loadAppFontStylesheet(f.ref, userFonts)}
                                onClick={() => applyFont(f.ref)}
                              >
                                <span className="app-font-option__main">
                                  <span
                                    className="app-font-option__name"
                                    style={{ fontFamily: appFontCssFamily(f.ref) }}
                                  >
                                    {f.family}
                                  </span>
                                </span>
                                <span className="app-font-option__meta">
                                  <span className="app-font-option__tag">{f.format.toUpperCase()}</span>
                                  {selected && <Icon name="check" size={16} className="app-font-option__check" />}
                                </span>
                              </button>
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="trash"
                                iconOnly
                                disabled={busy}
                                aria-label={t("settings.account.chat.font.removeFont", { name: f.family })}
                                onClick={() => void handleRemove(f)}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="app-font-dialog__upload">
                      <Button
                        size="sm"
                        icon="upload"
                        loading={uploadFont.isPending}
                        disabled={userFonts.length >= limit || busy}
                        onClick={() => fileInput.current?.click()}
                      >
                        {t("settings.account.chat.font.upload")}
                      </Button>
                      <p className="app-font-dialog__hint">
                        {t("settings.account.chat.font.uploadHint", { max: FONT_MAX_MB })}
                      </p>
                      <input
                        ref={fileInput}
                        type="file"
                        accept=".ttf,.otf,.woff,font/ttf,font/otf,font/woff"
                        className="ac-visually-hidden"
                        tabIndex={-1}
                        aria-label={t("settings.account.chat.font.upload")}
                        onChange={(e) => {
                          void handleUpload(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </div>
                  </div>
                )}

                {filteredCatalog.length > 0 && (
                  <div className="app-font-dialog__section">
                    <span className="app-font-dialog__section-title">
                      {t("settings.account.chat.font.catalogTitle")}
                    </span>
                    <div className="app-font-dialog__list">
                      {filteredCatalog.map((f) => {
                        const selected = activeFont === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            className="app-font-option"
                            aria-pressed={selected}
                            onMouseEnter={() => loadAppFontStylesheet(f.id)}
                            onFocus={() => loadAppFontStylesheet(f.id)}
                            onClick={() => applyFont(f.id)}
                          >
                            <span className="app-font-option__main">
                              <span className="app-font-option__name" style={{ fontFamily: appFontCssFamily(f.id) }}>
                                {f.family}
                              </span>
                            </span>
                            <span className="app-font-option__meta">
                              <span className="app-font-option__tag">{t(`live.type.groups.${f.category}`)}</span>
                              {selected && <Icon name="check" size={16} className="app-font-option__check" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!hasAny && <p className="app-font-dialog__empty">{t("live.type.noResults")}</p>}
              </div>
            </div>

            <div className="app-font-dialog__side">
              <div className="app-font-preview" style={previewStyle}>
                <div className="app-font-preview__top">
                  <span className="app-font-preview__label">{t("settings.account.chat.font.preview")}</span>
                  <span className="app-font-preview__name">{fontName(activeFont, userFonts)}</span>
                </div>
                <div className="app-font-specimen">
                  <span className="ac-hintline app-font-specimen__heading">
                    <Icon name="sparkle" size={16} />
                    <span>{t("settings.account.chat.font.previewHeading")}</span>
                  </span>
                  <p className="app-font-specimen__body">{t("settings.account.chat.font.previewBody")}</p>
                  <span className="app-font-specimen__count">{t("settings.account.chat.font.previewCount")}</span>
                </div>
                <MessageLookContext.Provider value={look}>
                  <SampleMini look={style} size={DEFAULT_TEXT_SIZE} faces={look.faces}>
                    <SampleRows lines={talk} />
                  </SampleMini>
                </MessageLookContext.Provider>
              </div>
            </div>
          </div>
        </DialogBody>
      </Locked>
      <DialogFooter note={t("settings.account.chat.font.help")}>
        <Button variant="primary" onClick={onDone}>
          {t("settings.account.chat.font.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
