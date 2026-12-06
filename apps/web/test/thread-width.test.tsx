import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { THREAD_MIN } from "@/components/live/FileConversation";
import { SidePanel } from "@/components/SidePanel";
import { THREAD_SIZED, ThreadGrip } from "@/components/threads/ThreadGrip";
import { storage } from "@/lib/storage";
import { atRule, builtCss, declarations, rules, topLevel } from "./built-css";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

/**
 * A thread's side panel sized by the person (`ThreadGrip` on the official `TalkGrip`, `THREAD_DOCK`): its width set on
 * <body> while it is open, threads.css reading it, the stylesheet's own width standing without it.
 */

const px = () => {
  const value = document.body.style.getPropertyValue("--thread-w");
  return value ? Number.parseFloat(value) : null;
};

/** The panel's width as the browser lays it out from threads.css (happy-dom lays out nothing): the person's or 640. */
function laidOut(this: HTMLElement) {
  const width = this.matches(".thread-panel") ? (px() ?? 640) : 0;
  return { x: 1600 - 8 - width, y: 8, left: 1600 - 8 - width, right: 1592, top: 8, bottom: 892, width, height: 884 };
}

let native: HTMLElement["getBoundingClientRect"];
let own: PropertyDescriptor | undefined;
beforeEach(() => {
  native = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = laidOut as never;
  own = Object.getOwnPropertyDescriptor(window, "innerWidth");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
  for (const key of Object.keys(localStorage)) if (key.startsWith("agentes.thread.")) storage.remove(key);
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.getBoundingClientRect = native;
  if (own) Object.defineProperty(window, "innerWidth", own);
  else delete (window as { innerWidth?: number }).innerWidth;
});

let setOpen: (open: boolean) => void = () => {};
/** A thread's side panel, as a channel and the Threads page open one. */
function Thread() {
  const [open, openIt] = useState(true);
  setOpen = openIt;
  if (!open) return null;
  return (
    <SidePanel className={THREAD_SIZED} label="Thread" onClose={() => openIt(false)}>
      <div className="thread-panel__chat" />
      <ThreadGrip />
    </SidePanel>
  );
}
const mount = () => renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });

const grip = () => screen().getByRole("separator", { name: "Largura da thread" });
/** Drags the panel's left edge `by` px to the left (rightwards when negative). */
function drag(by: number) {
  const handle = grip();
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 900 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 - by });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 - by });
}
const width = () =>
  (document.querySelector(".thread-panel:not([data-leaving])") as HTMLElement).getBoundingClientRect().width;
/** One frame, for the width shown while the pointer moves. */
const frame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));

describe("a thread panel's width", () => {
  test("dragging its left edge widens it, and a reload brings the same width back", async () => {
    const page = await mount();
    expect(width()).toBe(640);
    expect(grip().getAttribute("title")).toBe("Arraste para mudar a largura · clique duas vezes para voltar ao padrão");
    drag(120);
    expect(width()).toBe(760);
    expect(grip().getAttribute("aria-valuenow")).toBe("760");
    // A reload: the page goes and comes back, the browser's storage stays.
    page.unmount();
    expect(px()).toBeNull();
    await mount();
    expect(width()).toBe(760);
  });

  test("never under the narrowest, never past what leaves 200 px of the conversation", async () => {
    await mount();
    drag(-1000);
    expect(width()).toBe(THREAD_MIN);
    drag(5000);
    // 1600 wide, 8 to the window's edge, no sidebar in this page: 200 of the conversation stay.
    expect(width()).toBe(1600 - 8 - 200);
  });

  test("a double click gives back the default", async () => {
    await mount();
    drag(100);
    expect(width()).toBe(740);
    fireEvent.doubleClick(grip());
    await settle();
    expect(width()).toBe(640);
    expect(px()).toBeNull();
  });

  test("the keys size it too, and closing the panel takes the width off the page", async () => {
    await mount();
    fireEvent.keyDown(grip(), { key: "ArrowLeft" });
    expect(width()).toBe(656);
    fireEvent.keyDown(grip(), { key: "Home" });
    expect(width()).toBe(THREAD_MIN);
    await act(async () => setOpen(false));
    expect(px()).toBeNull();
  });

  test("while it moves, the page lets frames pass the pointer, and a lost capture ends the drag", async () => {
    await mount();
    const handle = grip();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 900 });
    expect(document.documentElement.hasAttribute("data-grip-resizing")).toBe(true);
    expect(handle.hasAttribute("data-active")).toBe(true);
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 800 });
    await frame();
    // The release went somewhere else (out of the window, into a frame): the capture goes, and the drag with it.
    fireEvent(handle, new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
    await settle();
    expect(document.documentElement.hasAttribute("data-grip-resizing")).toBe(false);
    expect(handle.hasAttribute("data-active")).toBe(false);
    expect(width()).toBe(740);
    // A move after it changes nothing.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 600 });
    await frame();
    expect(width()).toBe(740);
  });

  test("closing the panel mid-drag takes the mark off the page", async () => {
    await mount();
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, clientX: 900 });
    expect(document.documentElement.hasAttribute("data-grip-resizing")).toBe(true);
    await act(async () => setOpen(false));
    expect(document.documentElement.hasAttribute("data-grip-resizing")).toBe(false);
  });

  test("a panel that isn't a thread's has no handle and keeps the stylesheet's width", async () => {
    await renderPage(
      <SidePanel label="Tarefa" onClose={() => {}}>
        <div />
      </SidePanel>,
      { api: createFakeApi(seedState()), org: true },
    );
    expect(document.querySelector(".thread-grip")).toBeNull();
    expect(px()).toBeNull();
  });
});

test("a channel's thread has the handle on its panel", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`, { api: createFakeApi(state) });
  await settle(12);
  const panel = document.querySelector(`aside.thread-panel.${THREAD_SIZED}`) as HTMLElement;
  expect(panel).toBeTruthy();
  expect(panel.querySelector(":scope > .lf-talk-grip.thread-grip")).toBeTruthy();
});

test("every width the CSS gives a thread reads the person's, its own standing without it; the handle is the computer's", async () => {
  const css = await builtCss("src/components/threads/threads.css", "src/components/live/talk-grip.css");
  // Wherever the stylesheet sizes the panel (a wide window, a smaller one), the width the handle set comes first and
  // the panel's own is the fallback: no window size drops the person's width. Its sizes are the Geometry check's.
  const widths = rules(css)
    .filter((r) => r.selectors.includes(".thread-panel"))
    .flatMap((r) => r.declarations)
    .filter(([property, value]) => property === "width" && value !== "auto")
    .map(([, value]) => value.replace(/\s+/g, ""));
  expect(widths.length).toBeGreaterThanOrEqual(2);
  for (const width of widths) expect(width).toMatch(/^min\(var\(--thread-w,/);
  // On the panel's own edge, hidden on a narrow window (the panel is the whole screen) and under a finger.
  const grip = Object.fromEntries(declarations(topLevel(css), ".lf-talk-grip.thread-grip"));
  expect(grip.inset).toBe("0 auto 0 0");
  for (const narrowOrTouch of ["@media (max-width: 860px)", "@media (hover: none)"])
    expect(Object.fromEntries(declarations(atRule(css, narrowOrTouch), ".lf-talk-grip.thread-grip")).display).toBe(
      "none",
    );
  const text = css.replace(/\s+/g, "");
  // No frame takes the pointer while any grip moves (a thread's, a file's conversation, a file beside a conversation).
  expect(text).toContain("html[data-grip-resizing]iframe{pointer-events:none}");
});
