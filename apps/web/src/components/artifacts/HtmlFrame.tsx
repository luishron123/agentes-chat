import { isolatedPage, PAGE_SANDBOX } from "@agenteschat/client/lib/isolated-page";
import { QUOTE_CHARS as PASSAGE_CHARS } from "@agenteschat/client/lib/quotes";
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

/**
 * Only in a page whose words may be quoted (`quotable`): tells us the words selected in it (capped, plain text, where
 * they are in the frame), never what is typed in its fields, and an Esc pressed in it (a frame keeps its keys: the
 * conversation's Esc would never hear it). We may ask it to drop its selection once quoted. Nothing else of ours
 * reaches it.
 */
/** The most of a page's words one selection passes on: a quote's, and one more for its "…". */
const QUOTE_CHARS = PASSAGE_CHARS + 1;
const QUOTE_SHIM = `<script>(function(){
function post(m){try{parent.postMessage(m,"*")}catch(_){}}
var last="";
function field(n){var e=n&&(n.nodeType===1?n:n.parentElement);return Boolean(e&&e.closest&&e.closest("input,textarea,select,[contenteditable]:not([contenteditable='false'])"))}
function look(){var s=window.getSelection&&window.getSelection();var t="";var r=null;
if(s&&!s.isCollapsed&&s.rangeCount&&!field(s.anchorNode)&&!field(s.focusNode)){t=String(s).slice(0,${QUOTE_CHARS});if(t.trim()){var b=s.getRangeAt(0).getBoundingClientRect();r={left:b.left,top:b.top,right:b.right,bottom:b.bottom}}else t=""}
if(!t&&!last)return;last=t;post({agentesHtml:"selection",text:t,rect:r})}
var pressing=false;
document.addEventListener("mousedown",function(e){pressing=e.button===0},true);
document.addEventListener("mouseup",function(){pressing=false;setTimeout(look,0)},true);
document.addEventListener("selectionchange",function(){if(!pressing)look()});
window.addEventListener("scroll",function(){if(last){last="";post({agentesHtml:"selection",text:"",rect:null})}},true);
document.addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.defaultPrevented)post({agentesHtml:"escape"})});
window.addEventListener("message",function(e){if(e.source===parent&&e.data&&e.data.agentesHtml==="clear"){last="";try{window.getSelection().removeAllRanges()}catch(_){}}});
})();</script>`;

/** The page behind its policy, with the shim first (and `extra`, a script of the viewer's own, after it). */
export function withShim(html: string, extra = ""): string {
  return isolatedPage(html, SHIM + extra);
}

/** Words selected in a quotable page: where they are on our screen, and a way to drop the selection there. */
export interface FrameSelection {
  text: string;
  rect: { left: number; top: number; right: number; bottom: number };
  clear: () => void;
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

/** What a quotable page says is selected in it, on our screen (inside its frame), checked: anything else is nothing. */
function selectionIn(frame: HTMLIFrameElement, text: unknown, rect: unknown): FrameSelection | null {
  if (typeof text !== "string" || !text.trim() || !rect || typeof rect !== "object") return null;
  const r = rect as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const box = frame.getBoundingClientRect();
  const inside = (v: number, low: number, high: number) => Math.max(low, Math.min(v, high));
  return {
    text: text.slice(0, QUOTE_CHARS),
    rect: {
      left: inside(box.left + n(r.left), box.left, box.right),
      right: inside(box.left + n(r.right), box.left, box.right),
      top: inside(box.top + n(r.top), box.top, box.bottom),
      bottom: inside(box.top + n(r.bottom), box.top, box.bottom),
    },
    clear: () => frame.contentWindow?.postMessage({ agentesHtml: "clear" }, "*"),
  };
}

export function HtmlFrame({
  html,
  title,
  className,
  thumbnail = false,
  scripts = true,
  onDrawn,
  onSelection,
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
  /**
   * Its words may be quoted: the words selected in it as they change (null once none), and an Esc pressed in it passed
   * on to the conversation, as if pressed there.
   */
  onSelection?: (selection: FrameSelection | null) => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A page that runs nothing can't be quoted from (its words are told by its script).
  const quotable = Boolean(onSelection) && scripts;
  const page = useMemo(() => withShim(html, quotable ? QUOTE_SHIM : ""), [html, quotable]);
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
  const selected = useRef(onSelection);
  selected.current = onSelection;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const el = frame.current;
      if (!el || e.source !== el.contentWindow) return;
      const m = e.data as { agentesHtml?: unknown; message?: unknown; text?: unknown; rect?: unknown } | null;
      if (m?.agentesHtml === "ready") setReady(true);
      else if (m?.agentesHtml === "drawn") drawn.current?.();
      else if (m?.agentesHtml === "error" && typeof m.message === "string") setError(m.message.slice(0, 300));
      else if (m?.agentesHtml === "selection" && selected.current) selected.current(selectionIn(el, m.text, m.rect));
      else if (m?.agentesHtml === "escape" && selected.current)
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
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
