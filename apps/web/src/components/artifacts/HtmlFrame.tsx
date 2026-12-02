import { isolatedPage, PAGE_SANDBOX } from "@agenteschat/client/lib/isolated-page";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * Agent-made HTML, isolated: a blob URL in a sandboxed iframe, behind a policy that cuts it off from the network
 * (`isolatedPage`). Without `allow-same-origin` the page gets an opaque origin: no cookies, storage or DOM of ours.
 * Never inlined into our DOM.
 */
export const HTML_SANDBOX = PAGE_SANDBOX;

/** How long the page has to say it started before we try the next way to load it. */
const READY_MS = 4000;
/**
 * How long a frame that has loaded has left to say its page started. The page says so first thing, so a frame loaded
 * without it is a load the browser refused: Safari and the Mac app turn a blob page down at once (it takes our page's
 * `frame-ancestors 'none'`), and waiting the whole `READY_MS` there kept every page blank for seconds.
 */
const LOADED_MS = 400;
/** How long after it started a page is shown even if it hasn't said it has drawn. */
const DRAWN_MS = 2500;

/**
 * Runs first inside the page. In an opaque origin `localStorage`,
 * `sessionStorage` and `document.cookie` throw, and a page that touches them
 * dies before drawing anything (a blank frame): give it in-memory stand-ins.
 * It also tells us the page started (so a load the browser refused can be
 * retried), when it has drawn itself once loaded (a card shows it from then
 * on, never a blank page), and passes on its errors, as plain text. Its style gives the page
 * our scrollbars (the kit's, in `packages/ui` components.css) in a grey that
 * reads on any page's colours. The track takes its element's background: Chrome
 * styles the page's own scrollbar from its `<body>`, and a clear one would show
 * the frame's white beside a dark page. The page's own rules come after it and win.
 */
const SHIM = `<script>(function(){
function mem(){var d={};return{getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d={}},key:function(i){var k=Object.keys(d)[i];return k===undefined?null:k},get length(){return Object.keys(d).length}}}
["localStorage","sessionStorage"].forEach(function(n){try{void window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
try{void document.cookie}catch(e){try{Object.defineProperty(document,"cookie",{get:function(){return""},set:function(){},configurable:true})}catch(_){}}
function post(m){try{parent.postMessage(m,"*")}catch(_){}}
window.addEventListener("error",function(e){post({agentesHtml:"error",message:String(e&&e.message||"").slice(0,300)})});
window.addEventListener("load",function(){requestAnimationFrame(function(){requestAnimationFrame(function(){post({agentesHtml:"drawn"})})})});
post({agentesHtml:"ready"});
})();</script><style>@media (hover:hover) and (pointer:fine){
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background-color:inherit}
::-webkit-scrollbar-button{display:none}
::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:999px;background:rgba(128,128,128,.4) padding-box}
::-webkit-scrollbar-thumb:hover,::-webkit-scrollbar-thumb:active{border-width:1px;background-color:rgba(128,128,128,.65)}
@supports not selector(::-webkit-scrollbar){*{scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.4) transparent}}
}</style>`;

/** The page behind its policy, with the shim first (and `extra`, a script of the viewer's own, after it). */
export function withShim(html: string, extra = ""): string {
  return isolatedPage(html, SHIM + extra);
}

type Way = "blob" | "data";

/**
 * This browser refused a page's blob URL and took its data URL: from then on pages go by data URL first, in their
 * card and their window alike, never waiting on a blob again.
 */
let blobRefused = false;

function firstWays(dataOnly = false): Way[] {
  if (dataOnly) return ["data"];
  return blobRefused || typeof URL.createObjectURL !== "function" ? ["data", "blob"] : ["blob", "data"];
}

/**
 * Blob URLs of pages shown lately, by the page: a card's page opened in the window, the card drawn again after its
 * conversation came back, or two cards of the same page share one, never copying a big page (pictures inlined) into a
 * new blob each time. One no frame uses waits among the last `KEPT_PAGES` before it is freed.
 */
const pageUrls = new Map<string, { url: string; users: number }>();
const KEPT_PAGES = 8;

function takePageUrl(page: string): string {
  const kept = pageUrls.get(page);
  if (kept) {
    kept.users += 1;
    // The newest at the end: the oldest unused goes first.
    pageUrls.delete(page);
    pageUrls.set(page, kept);
    return kept.url;
  }
  const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
  pageUrls.set(page, { url, users: 1 });
  return url;
}

function dropPageUrl(page: string) {
  const kept = pageUrls.get(page);
  if (kept) kept.users = Math.max(0, kept.users - 1);
  let unused = [...pageUrls].filter(([, k]) => k.users === 0);
  while (unused.length > KEPT_PAGES) {
    const [oldest, k] = unused[0] as [string, { url: string }];
    pageUrls.delete(oldest);
    URL.revokeObjectURL(k.url);
    unused = unused.slice(1);
  }
}

/** Frees every kept page, and forgets which way this browser takes (tests). */
export function forgetPageUrls() {
  for (const [, k] of pageUrls) URL.revokeObjectURL(k.url);
  pageUrls.clear();
  blobRefused = false;
}

/**
 * How a page gets into its frame: a blob URL, a data URL where that is refused, and `failed` if neither started.
 * `onLoad` goes on the frame: a load with no word from the page moves on to the next way at once.
 *
 * `dataOnly`: a page whose scripts are off never says it started, so a blob refused (Safari and the Mac app turn
 * blob pages down in a sandboxed frame) would never be told from one shown: it goes by data URL from the start.
 */
export function usePageUrl(page: string, ready: boolean, dataOnly = false) {
  const [load, setLoad] = useState(() => ({ ways: firstWays(dataOnly), step: 0 }));
  const [url, setUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const way: Way | undefined = load.ways[load.step];
  const failed = !way;
  const urlRef = useRef(url);
  urlRef.current = url;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts over
  useEffect(() => {
    setLoad({ ways: firstWays(dataOnly), step: 0 });
  }, [page, dataOnly]);

  const next = useCallback((step: number) => setLoad((l) => (l.step === step ? { ...l, step: step + 1 } : l)), []);

  useEffect(() => {
    if (!way || !page) return;
    if (way === "data") {
      setUrl(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
      return;
    }
    if (typeof URL.createObjectURL !== "function") {
      next(load.step);
      return;
    }
    setUrl(takePageUrl(page));
    return () => dropPageUrl(page);
  }, [page, way, load.step, next]);

  // Some browsers refuse a blob page in a sandboxed frame: try the next way, then say so.
  useEffect(() => {
    if (ready || !way || !url) return;
    const timer = setTimeout(() => next(load.step), loaded === url ? LOADED_MS : READY_MS);
    return () => clearTimeout(timer);
  }, [ready, way, url, loaded, load.step, next]);

  // Its data URL started where its blob didn't: this browser refuses blob pages.
  useEffect(() => {
    if (ready && way === "data" && load.ways[0] === "blob" && load.step > 0) blobRefused = true;
  }, [ready, way, load]);

  const onLoad = useCallback(() => setLoaded(urlRef.current), []);
  return { url: failed ? null : url, failed, onLoad };
}

export function HtmlFrame({
  html,
  title,
  className,
  thumbnail = false,
  scripts = true,
  onDrawn,
}: {
  html: string;
  title: string;
  className?: string;
  /** A small non-interactive picture of the page (message cards): no notes, no scrollbar, out of the tab order. */
  thumbnail?: boolean;
  /**
   * Off: the page is drawn and nothing in it runs (sandbox with no flags), for an HTML file's card, whose code runs
   * only once someone opens it (ADR 0025 §3). Such a page never says it started, so it is taken as started.
   */
  scripts?: boolean;
  /**
   * The page has drawn itself once loaded (or it said it started and never said more); with its scripts off, once its
   * frame has loaded.
   */
  onDrawn?: () => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = useMemo(() => withShim(html), [html]);
  const { url, failed, onLoad: loadedWay } = usePageUrl(page, ready || !scripts, !scripts);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts over
  useEffect(() => {
    setReady(false);
    setError(null);
  }, [page]);

  const drawn = useRef(onDrawn);
  drawn.current = onDrawn;
  // A page whose scripts are off never says it drew itself: loaded, it is as drawn as it will be.
  const onLoad = useCallback(() => {
    loadedWay();
    if (!scripts) drawn.current?.();
  }, [loadedWay, scripts]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as { agentesHtml?: unknown; message?: unknown } | null;
      if (m?.agentesHtml === "ready") setReady(true);
      else if (m?.agentesHtml === "drawn") drawn.current?.();
      else if (m?.agentesHtml === "error" && typeof m.message === "string") setError(m.message.slice(0, 300));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  // A page still loading something long after it started (a script that never ends) is shown as it is by then.
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => drawn.current?.(), DRAWN_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  // A new frame for each way the page goes in: changing a frame's `src` makes Safari and the Mac app add a step to the
  // tab's history (a blob refused, then its data URL), and Back would then stay on the page instead of closing it.
  const iframe = url ? (
    <iframe
      key={url}
      ref={frame}
      className={className ?? "artifact-html"}
      src={url}
      title={title}
      sandbox={scripts ? HTML_SANDBOX : ""}
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      tabIndex={thumbnail ? -1 : undefined}
      aria-hidden={thumbnail || undefined}
      scrolling={thumbnail ? "no" : undefined}
    />
  ) : null;
  if (thumbnail) return iframe;
  return (
    <>
      {iframe}
      {failed && <p className="small muted">{t("artifacts.htmlFailed")}</p>}
      {error && !failed && <p className="small muted">{t("artifacts.htmlError", { message: error })}</p>}
    </>
  );
}

/** A page in the viewer, on its own with no note above it: an agent's page or an HTML file (ADR 0019). */
export function PageView({ html, title }: { html: string; title: string }) {
  const { t } = useTranslation();
  return (
    <div className="stack-4" style={{ gap: 8, height: "100%" }}>
      <HtmlFrame html={html} title={t("artifacts.htmlFrame", { title })} />
    </div>
  );
}
