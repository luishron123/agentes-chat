import { type ComponentProps, type ComponentType, createElement, lazy } from "react";

const loaders = new Set<() => Promise<unknown>>();

/**
 * A dialog whose code comes when it first renders (React's `lazy`) and, before that, in the background once the
 * workspace's first page is up (`preloadDialogs`): the first page doesn't wait for it, and opening it doesn't either.
 * Once its code is here it renders directly: a `lazy` still suspends on its first render even with its code loaded,
 * and React holds suspended content back for a moment before showing it.
 */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function lazyDialog<T extends ComponentType<any>>(load: () => Promise<T>) {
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
  loaders.add(get);
  const Lazy = lazy(() => get().then((component) => ({ default: component })));
  function Dialog(props: ComponentProps<T>) {
    "use no memo";
    const Shown = (loaded ?? Lazy) as ComponentType<ComponentProps<T>>;
    return createElement(Shown, props);
  }
  return Dialog;
}

const PRELOAD_DELAY_MS = 2_500;

/**
 * An idle main thread does not mean an idle connection. A burst of all the optional chunks can
 * queue a chat's first video behind dozens of responses on a high-latency connection. Leave a
 * quiet interval after each interaction and allow one background import at a time. A real open
 * still calls get() immediately, even if its entry hasn't reached the front of this queue.
 */
export function preloadWhenQuiet(win: Window, imports: Iterable<() => Promise<unknown>>) {
  const connection = (win.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (connection?.saveData || connection?.effectiveType?.endsWith("2g")) return;
  const events = ["click", "keydown", "pointerdown", "wheel", "popstate", "visibilitychange"];
  let after = win.performance.now() + PRELOAD_DELAY_MS;
  let timer = 0;
  let idle: number | undefined;
  let closed = false;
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
      if (typeof win.requestIdleCallback === "function") idle = win.requestIdleCallback(next);
      else next();
    }, delay);
  }
  function next() {
    idle = undefined;
    if (closed) return;
    const wait = after - win.performance.now();
    if (wait > 0) return schedule(wait);
    if (
      win.document.hidden ||
      Array.from(win.document.querySelectorAll<HTMLMediaElement>("video, audio")).some((m) => !m.paused && !m.ended)
    )
      return schedule(PRELOAD_DELAY_MS);
    queue ??= Array.from(imports);
    const load = queue.shift();
    if (!load) return close();
    const proceed = () => (queue?.length ? schedule(200) : close());
    void load().then(proceed, proceed);
  }
  for (const type of events) win.addEventListener(type, activity, { capture: true, passive: true });
  schedule(PRELOAD_DELAY_MS);
  return close;
}

export function preloadDialogs() {
  if (import.meta.env?.MODE === "test") return;
  return preloadWhenQuiet(window, loaders);
}
