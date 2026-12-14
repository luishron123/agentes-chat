import { expect, test } from "bun:test";
import { preloadWhenQuiet } from "@/lib/lazy-dialog";

function browser(saveData = false) {
  let now = 0;
  let id = 0;
  const jobs = new Map<number, { time: number; fn: () => void }>();
  const video = { paused: true, ended: false };
  const win = Object.assign(new EventTarget(), {
    navigator: { connection: { saveData } },
    performance: { now: () => now },
    document: { hidden: false, querySelectorAll: () => [video] },
    setTimeout(fn: () => void, delay: number) {
      jobs.set(++id, { time: now + delay, fn });
      return id;
    },
    clearTimeout(n: number) {
      jobs.delete(n);
    },
  });
  return {
    win: win as unknown as Window,
    video,
    jobs,
    next() {
      const timer = [...jobs][0];
      if (!timer) throw new Error("no timer");
      jobs.delete(timer[0]);
      now = timer[1].time;
      timer[1].fn();
    },
  };
}

test("optional chunks yield to navigation and playback, load one at a time, and stop on unmount", async () => {
  const { win, video, jobs, next } = browser();
  const starts: number[] = [];
  let finish = () => {};
  const choose = (n: number) => () => {
    starts.push(n);
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  };
  const close = preloadWhenQuiet(win, [choose(1), choose(2), choose(3)]);
  video.paused = false;
  next();
  expect(starts).toEqual([]);
  video.paused = true;
  next();
  expect(starts).toEqual([1]);
  expect(jobs.size).toBe(0);
  finish();
  await Promise.resolve();
  win.dispatchEvent(new Event("click"));
  next();
  expect(starts).toEqual([1]);
  next();
  expect(starts).toEqual([1, 2]);
  close?.();
  finish();
  await Promise.resolve();
  expect(jobs.size).toBe(0);
  expect(starts).toEqual([1, 2]);
});

test("a failed background import leaves the next available and data saver gets none", async () => {
  const lite = browser(true);
  const { win, jobs, next } = browser();
  const starts: number[] = [];
  const chunks = [
    async () => {
      throw Error("offline");
    },
    async () => {
      starts.push(2);
    },
  ];
  preloadWhenQuiet(lite.win, chunks);
  expect(lite.jobs.size).toBe(0);
  preloadWhenQuiet(win, chunks);
  next();
  await Promise.resolve();
  next();
  await Promise.resolve();
  expect(starts).toEqual([2]);
  expect(jobs.size).toBe(0);
});

test("the DM code may start sooner on an idle channel, but a click or leaving cancels that early slot", async () => {
  for (const action of ["idle", "click", "leave"]) {
    const { win, next, jobs } = browser();
    const starts: number[] = [];
    const close = preloadWhenQuiet(win, [async () => starts.push(win.performance.now())], 650);
    if (action === "leave") close?.();
    else {
      if (action === "click") win.dispatchEvent(new Event("pointerdown"));
      next();
      if (action === "click") {
        expect(starts).toEqual([]);
        next();
      }
    }
    await Promise.resolve();
    expect(starts).toEqual(action === "leave" ? [] : [action === "click" ? 4000 : 650]);
    expect(jobs.size).toBe(0);
  }
});

test("a long queue leaves a quiet window after each group and yields again to a real interaction", async () => {
  const { win, next, jobs } = browser();
  const starts: number[] = [];
  const close = preloadWhenQuiet(
    win,
    Array.from({ length: 9 }, () => async () => {
      starts.push(win.performance.now());
    }),
  );
  for (let i = 0; i < 5; i++) {
    next();
    await Promise.resolve();
  }
  expect(starts).toEqual([4000, 4200, 5700, 5900, 7400]);
  win.dispatchEvent(new Event("pointerdown"));
  next();
  expect(starts).toHaveLength(5);
  next();
  await Promise.resolve();
  expect(starts[5]).toBe(11400);
  close?.();
  expect(jobs.size).toBe(0);
});
