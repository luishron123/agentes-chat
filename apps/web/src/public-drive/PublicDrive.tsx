import type { OfficePreview } from "@agenteschat/client";
import { formatBytes } from "@agenteschat/client/lib/files";
import { isolatedPage } from "@agenteschat/client/lib/isolated-page";
import { Button, EmptyState, Icon, type IconName, Logo, SkeletonList } from "@agenteschat/ui";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import "./public-drive.css";

const Workbook = lazy(async () => ({
  default: (await import("@/components/live/spreadsheet/WorkbookView")).WorkbookView,
}));
const Deck = lazy(async () => ({ default: (await import("@/components/live/slides/DeckView")).DeckView }));

interface Entry {
  key: string;
  title: string;
  name: string | null;
  path: string[];
  size: number;
  media: string | null;
  preview: boolean;
}
interface Listing {
  single: boolean;
  files: Entry[];
  expiresAt: string | null;
}
type Preview = OfficePreview | { kind: "text"; text: string } | { kind: "table"; columns: string[]; rows: string[][] };

function usePublicData<T>(url: string | null) {
  const [result, setResult] = useState<T | null>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void fetch(url, {
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    })
      .then(async (response) => (response.ok ? ((await response.json()) as T) : null))
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult(null);
      });
    return () => controller.abort();
  }, [url]);
  return result;
}

function glyph(entry: Entry): IconName {
  if (entry.media?.startsWith("image")) return "image";
  if (entry.media?.startsWith("video")) return "video";
  return /\.(xlsx?|csv|tsv|ods)$/i.test(entry.name ?? "") ? "spreadsheet" : "file";
}
function Loading() {
  const { t } = useTranslation();
  return <SkeletonList label={t("common.loading")} count={4} />;
}
function FileView({ entry, url }: { entry: Entry; url: string }) {
  const { t } = useTranslation();
  const data = usePublicData<Preview>(entry.preview ? `${url}/preview` : null);
  const src = `${url}/content`;
  if (entry.media)
    return (
      <div className="public-drive__media">
        {entry.media.startsWith("image/") ? (
          <img src={src} alt={entry.title} />
        ) : entry.media.startsWith("video/") ? (
          // biome-ignore lint/a11y/useMediaCaption: the shared upload contains no separate caption track
          <video controls playsInline preload="metadata" aria-label={entry.title} src={src} />
        ) : (
          // biome-ignore lint/a11y/useMediaCaption: the shared upload contains no separate caption track
          <audio controls preload="metadata" aria-label={entry.title} src={src} />
        )}
      </div>
    );
  if (entry.preview && data === undefined) return <Loading />;
  if (!data)
    return (
      <EmptyState icon="file" title={entry.name ?? entry.title}>
        {t("publicLink.noPreview")}
      </EmptyState>
    );
  switch (data.kind) {
    case "workbook":
      return <Workbook workbook={data.workbook} />;
    case "deck":
      return (
        <div className="public-drive__scroll">
          <Deck deck={data.deck} />
        </div>
      );
    case "document":
      return (
        <iframe className="public-drive__document" sandbox="" title={entry.title} srcDoc={isolatedPage(data.html)} />
      );
    case "text":
      return <pre className="public-drive__text">{data.text}</pre>;
    case "table":
      return (
        <div className="public-drive__scroll">
          <table>
            <thead>
              <tr>
                {data.columns.map((cell, column) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells in this immutable version are identified by position
                  <th key={column}>{cell}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: cells in this immutable version are identified by position
                <tr key={index}>
                  {row.map((cell, column) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: cells in this immutable version are identified by position
                    <td key={column}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** A read-only, anonymous tree. Its navigation never puts file names or workspace paths into the address bar. */
export function PublicDrive({ code }: { code: string }) {
  const api = `/api/public-drive/${code}`;
  const data = usePublicData<Listing>(code ? api : null);
  return <PublicDriveListing key={code} api={api} data={code ? data : null} />;
}

export function PublicDriveListing({ api, data }: { api: string; data: Listing | null | undefined }) {
  const { t, i18n } = useTranslation();
  const [path, setPath] = useState<string[]>([]);
  const [chosen, choose] = useState<Entry | null>(null);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!data?.expiresAt) return;
    const remaining = Math.max(0, Date.parse(data.expiresAt) - Date.now());
    const timer = setTimeout(() => setExpired(true), Math.min(remaining, 7 * 86_400_000));
    return () => clearTimeout(timer);
  }, [data]);
  if (data === null || expired)
    return (
      <main className="public-drive public-drive--center">
        <Logo />
        <EmptyState icon="clock" title={t("publicLink.unavailable")}>
          {t("publicLink.unavailableText")}
        </EmptyState>
      </main>
    );
  if (!data)
    return (
      <main className="public-drive">
        <Loading />
      </main>
    );
  const opened = data.single ? data.files[0] : chosen;
  const match = data.files.filter((f) => path.every((part, i) => part === f.path[i]));
  const folders = [...new Set(match.flatMap((f) => f.path.slice(path.length, path.length + 1)))];
  const files = match.filter((f) => f.path.length === path.length);
  const title = opened?.title ?? path.at(-1) ?? t("publicLink.shared");
  const url = `${api}/${opened?.key}`;
  return (
    <main className="public-drive">
      <header className="public-drive__header">
        <Logo className="public-drive__brand" size={24} />
        {!data.single && (opened || path.length > 0) && (
          <Button
            icon="chevronLeft"
            size="sm"
            iconOnly
            aria-label={t("drive.up")}
            onClick={() => (opened ? choose(null) : setPath(path.slice(0, -1)))}
          />
        )}
        <div className="public-drive__label">
          <h1 title={title}>{title}</h1>
          <span>
            {data.expiresAt
              ? t("publicLink.expiry", {
                  when: new Date(data.expiresAt).toLocaleString(i18n.language, {
                    dateStyle: "short",
                    timeStyle: "short",
                  }),
                })
              : t("publicLink.never")}
          </span>
        </div>
        {opened && (
          <Button variant="primary" asChild>
            <a href={`${url}/content`} download={opened.name ?? opened.title}>
              <Icon name="download" />
              {t("artifacts.download")}
            </a>
          </Button>
        )}
      </header>
      {opened ? (
        <Suspense fallback={<Loading />}>
          <FileView key={opened.key} entry={opened} url={url} />
        </Suspense>
      ) : (
        <div className="public-drive__scroll">
          <div className="public-drive__list">
            {folders.map((folder) => (
              <Button
                key={folder}
                variant="bare"
                className="public-drive__item"
                onClick={() => setPath([...path, folder])}
              >
                <Icon name="drive" size={20} />
                <strong>{folder}</strong>
                <Icon name="chevronRight" size={16} />
              </Button>
            ))}
            {files.map((file) => (
              <Button key={file.key} variant="bare" className="public-drive__item" onClick={() => choose(file)}>
                <Icon name={glyph(file)} size={20} />
                <strong>{file.title}</strong>
                <span>{formatBytes(i18n.language, file.size)}</span>
              </Button>
            ))}
          </div>
        </div>
      )}
    </main>
  );
}
