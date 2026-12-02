import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { SidePanel } from "@/components/SidePanel";
import { THREAD_MIN } from "@/components/threads/ThreadGrip";
import { storage } from "@/lib/storage";
import { builtCss, declarations, topLevel } from "./built-css";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage, screen, settle } from "./render";

const root = () => document.documentElement.style;
const px = (name: string) => {
  const value = root().getPropertyValue(name);
  return value ? Number.parseFloat(value) : null;
};

/**
 * The panel's width as the browser lays it out from threads.css and expanded.css (happy-dom lays out nothing): the
 * thread's own width or 640, and while something is open large in it the wide one, or 900 (wider if the thread is).
 */
function laidOut(this: HTMLElement) {
  let width = 0;
  if (this.matches(".thread-panel")) {
    const thread = px("--thread-panel-w");
    width = this.querySelector(".chat-expanded")
      ? (px("--thread-panel-wide-w") ?? Math.max(900, thread ?? 0))
      : (thread ?? 640);
  }
  return {
    x: 1600 - 10 - width,
    y: 10,
    left: 1600 - 10 - width,
    right: 1590,
    top: 10,
    bottom: 890,
    width,
    height: 880,
  };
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

let setLarge: (large: boolean) => void = () => {};
let setOpen: (open: boolean) => void = () => {};
/** A channel's thread panel, with a document that can be opened large in it and closed again. */
function Thread() {
  const [open, openIt] = useState(true);
  const [large, largeIt] = useState(false);
  setOpen = openIt;
  setLarge = largeIt;
  if (!open) return null;
  return (
    <SidePanel resizable label="Thread" onClose={() => openIt(false)}>
      <div className="thread-panel__chat">{large && <div className="chat-expanded">Documento</div>}</div>
    </SidePanel>
  );
}

const grip = () => screen().getByRole("separator", { name: "Largura da thread" });
/** Drags the panel's left edge `by` px to the left (rightwards when negative). */
function drag(by: number) {
  const handle = grip();
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 900 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 - by });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 - by });
}
const width = () => (document.querySelector(".thread-panel") as HTMLElement).getBoundingClientRect().width;

describe("a thread panel's width", () => {
  test("dragging its left edge widens it, and a reload brings the same width back", async () => {
    const page = await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    expect(width()).toBe(640);
    drag(120);
    expect(width()).toBe(760);
    expect(grip().getAttribute("aria-valuenow")).toBe("760");
    // A reload: the page goes and comes back, the browser's storage stays.
    page.unmount();
    expect(px("--thread-panel-w")).toBeNull();
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    expect(width()).toBe(760);
  });

  test("never under the narrowest, never past what leaves 200 px of the conversation", async () => {
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    drag(-1000);
    expect(width()).toBe(THREAD_MIN);
    drag(5000);
    // 1600 wide, 10 to the window's edge, no sidebar in this page: 200 of the conversation stay.
    expect(width()).toBe(1600 - 10 - 200);
  });

  test("a double click gives back the default", async () => {
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    drag(100);
    expect(width()).toBe(740);
    fireEvent.doubleClick(grip());
    await settle();
    expect(width()).toBe(640);
    expect(px("--thread-panel-w")).toBeNull();
  });

  test("something open large has its own width, and closing it gives back the thread's", async () => {
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    drag(60);
    expect(width()).toBe(700);
    await act(async () => setLarge(true));
    expect(width()).toBe(900);
    drag(200);
    expect(width()).toBe(1100);
    await act(async () => setLarge(false));
    expect(width()).toBe(700);
    // Open large again: the width chosen for it.
    await act(async () => setLarge(true));
    expect(width()).toBe(1100);
    // Its double click resets only its own.
    fireEvent.doubleClick(grip());
    await settle();
    expect(width()).toBe(900);
    await act(async () => setLarge(false));
    expect(width()).toBe(700);
  });

  test("the keys size it too, and closing the panel takes the widths off the page", async () => {
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    fireEvent.keyDown(grip(), { key: "ArrowLeft" });
    expect(width()).toBe(656);
    fireEvent.keyDown(grip(), { key: "Home" });
    expect(width()).toBe(THREAD_MIN);
    await act(async () => setOpen(false));
    expect(px("--thread-panel-w")).toBeNull();
  });

  test("while it moves, the page lets frames pass the pointer, and a lost capture ends the drag", async () => {
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    const handle = grip();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 900 });
    expect(document.documentElement.hasAttribute("data-thread-resizing")).toBe(true);
    expect(handle.hasAttribute("data-active")).toBe(true);
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 800 });
    // The release went somewhere else (out of the window, into a frame): the capture goes, and the drag with it.
    fireEvent(handle, new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
    await settle();
    expect(document.documentElement.hasAttribute("data-thread-resizing")).toBe(false);
    expect(handle.hasAttribute("data-active")).toBe(false);
    expect(width()).toBe(740);
    // A move after it changes nothing.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 600 });
    await settle();
    expect(width()).toBe(740);
  });

  test("closing the panel mid-drag takes the mark off the page", async () => {
    await renderPage(<Thread />, { api: createFakeApi(seedState()), org: true });
    fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, clientX: 900 });
    expect(document.documentElement.hasAttribute("data-thread-resizing")).toBe(true);
    await act(async () => setOpen(false));
    expect(document.documentElement.hasAttribute("data-thread-resizing")).toBe(false);
  });

  test("a panel that isn't a thread's has no handle", async () => {
    await renderPage(
      <SidePanel label="Tarefa" onClose={() => {}}>
        <div />
      </SidePanel>,
      { api: createFakeApi(seedState()), org: true },
    );
    expect(document.querySelector(".thread-grip")).toBeNull();
  });
});

test("the CSS reads the widths, with the defaults standing without them, and the handle is the computer's", async () => {
  const css = await builtCss("src/components/threads/threads.css", "src/chat/expanded.css");
  const flat = (s: string | undefined) => s?.replace(/\s+/g, "");
  const top = Object.fromEntries(declarations(topLevel(css), ".thread-panel"));
  expect(flat(top.width)).toBe("min(var(--thread-panel-w,640px),calc(100vw-20px))");
  const text = css.replace(/\s+/g, "");
  expect(text).toContain(".thread-panel{width:min(var(--thread-panel-w,560px),calc(100vw-20px))}");
  expect(text).toContain(
    ".thread-panel:not(.lf-talk):has(.chat-expanded){width:min(var(--thread-panel-wide-w,max(900px,var(--thread-panel-w,0px))),calc(100vw-20px))}",
  );
  // Hidden on a narrow window (the panel is the whole screen) and under a finger.
  expect(text).toContain("@media(width<=860px),(hover:none){.thread-grip{display:none}}");
  // Over what is open large in the thread, and no frame takes the pointer while it moves.
  const z = (selector: string) => Number(Object.fromEntries(declarations(topLevel(css), selector))["z-index"]);
  expect(z(".thread-grip")).toBeGreaterThan(z(".chat-expanded"));
  expect(text).toContain("html[data-thread-resizing]iframe{pointer-events:none}");
});
