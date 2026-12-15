import { type ComponentProps, type ComponentType, createElement, lazy } from "react";

type Load = () => Promise<unknown>;
const loaders = new Set<Load>();

/**
 * A dialog whose code comes when it first renders (React's `lazy`) and, before that, in the background once the
 * workspace's first page is up (`preloadWorkspace`). Opening a dialog always starts its import immediately.
 * Once its code is here it renders directly: a `lazy` still suspends on its first render even with its code loaded,
 * and React holds suspended content back for a moment before showing it.
 */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function lazyDialog<T extends ComponentType<any>>(load: () => Promise<T>) {
  const Dialog = preloadable(load);
  loaders.add(Dialog.load);
  return Dialog;
}

/** One import for intent and render. If it has finished, render synchronously without a Suspense fallback. */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function preloadable<T extends ComponentType<any>>(load: () => Promise<T>) {
  let loaded: T | null = null;
  let loading: Promise<T> | null = null;
  const get = () => {
    loading ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        // A failed fetch (offline, a deploy in between) tries again on the next open.
        loading = null;
        throw error;
      },
    );
    return loading;
  };
  const Lazy = lazy(() => get().then((component) => ({ default: component })));
  function Preloaded(props: ComponentProps<T>) {
    "use no memo";
    const Shown = (loaded ?? Lazy) as ComponentType<ComponentProps<T>>;
    return createElement(Shown, props);
  }
  /** Its code, now: what must draw it in the very frame it opens (a view transition's last picture) waits for it. */
  Preloaded.load = get;
  return Preloaded;
}

/** Quiet time after the workspace mounts or the person last interacted with it. */
const PRELOAD_DELAY_MS = 4_000;
const PRELOAD_BATCH = 2;
const PRELOAD_PAUSE_MS = 1_500;

/**
 * An idle main thread does not mean an idle connection. A burst of all the optional chunks can
 * queue a chat's first video behind dozens of responses on a high-latency connection. Leave a
 * quiet interval after each interaction and allow one background import at a time. A real open
 * still calls get() immediately, even if its entry hasn't reached the front of this queue.
 */
export function preloadWhenQuiet(
  win: Window,
  imports: Iterable<() => Promise<unknown>>,
  initialDelay = PRELOAD_DELAY_MS,
) {
  const connection = (win.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (connection?.saveData || connection?.effectiveType?.endsWith("2g")) return;
  const events = [
    "focusin",
    "input",
    "click",
    "keydown",
    "pointerdown",
    "scroll",
    "wheel",
    "popstate",
    "visibilitychange",
  ];
  let after = win.performance.now() + initialDelay;
  let timer = 0;
  let idle: number | undefined;
  let closed = false;
  let inBatch = 0;
  let queue: (() => Promise<unknown>)[] | undefined;
  const activity = () => {
    after = win.performance.now() + PRELOAD_DELAY_MS;
  };
  const close = () => {
    closed = true;
    win.clearTimeout(timer);
    if (idle !== undefined) win.cancelIdleCallback?.(idle);
    for (const type of events) win.removeEventListener(type, activity, true);
  };
  function schedule(delay: number) {
    if (closed) return;
    timer = win.setTimeout(() => {
      if (typeof win.requestIdleCallback === "function")
        idle = win.requestIdleCallback(next, { timeout: PRELOAD_DELAY_MS });
      else next();
    }, delay);
  }
  function next() {
    idle = undefined;
    if (closed) return;
    const wait = after - win.performance.now();
    if (wait > 0) return schedule(Math.ceil(wait));
    if (
      win.document.hidden ||
      win.document.visibilityState === "hidden" ||
      Array.from(win.document.querySelectorAll<HTMLMediaElement>("video, audio")).some((m) => !m.paused && !m.ended)
    )
      return schedule(PRELOAD_DELAY_MS);
    queue ??= Array.from(imports);
    const load = queue.shift();
    if (!load) return close();
    // Even a serial queue can keep the link busy indefinitely. Leave room for
    // conversation data, images and playback after a small group of imports.
    const proceed = () => {
      if (!queue?.length) return close();
      inBatch = (inBatch + 1) % PRELOAD_BATCH;
      schedule(inBatch ? 200 : PRELOAD_PAUSE_MS);
    };
    void load().then(proceed, proceed);
  }
  for (const type of events) win.addEventListener(type, activity, { capture: true, passive: true });
  schedule(initialDelay);
  return close;
}

/** One queue for the workspace. A separate timer for chat could load its styles during a page switch. */
export function preloadWorkspace(conversations: readonly Load[]) {
  if (import.meta.env?.MODE === "test") return;
  return scheduleWorkspacePreloads(conversations, [...loaders]);
}

export function scheduleWorkspacePreloads(conversations: readonly Load[], dialogs: readonly Load[]) {
  return preloadWhenQuiet(window, [...conversations, ...dialogs]) ?? (() => {});
}
