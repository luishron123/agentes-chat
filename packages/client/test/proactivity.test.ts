import { expect, test } from "bun:test";
import {
  automaticCoverage,
  categories,
  days,
  initialPreferences,
  removeLimits,
  restoreDefaults,
  thisDevice,
  wallInstant,
  wallTime,
} from "../src/lib/proactivity";

test("automatic coverage keeps earlier exceptions, learning choices and the separate spending opt-in", () => {
  const p = initialPreferences();
  p.sources.calendar.mode = "selected";
  p.sources.calendar.include = ["calendar-event"];
  p.sources.tools.exclude = ["excluded"];
  p.sources.memory.exclude = ["private"];
  p.daily = 6;
  const auto = automaticCoverage(p, true);
  expect(auto.sources.calendar).toEqual(p.sources.calendar);
  expect(auto.sources.tools.exclude).toEqual(["excluded"]);
  expect(auto.sources.memory.exclude).toEqual(["private"]);
  expect(auto.sources.web.research).toBe(false);
  expect(auto.sources.notion.mode).toBe("off");
  expect(auto.sources.agents.mode).toBe("auto");
  expect(auto.sources.agents.lookbackDays).toBe(0);
  expect(auto.sources.mail.mode).toBe("auto");
  expect(auto).toMatchObject({
    mode: "off",
    ai: false,
    aiUnlimited: false,
    daily: 6,
    dailyCents: 0,
    currentMemory: true,
  });
  expect(automaticCoverage(auto, true)).toEqual(auto);
  const restricted = automaticCoverage(p, false);
  expect(restricted.currentMemory).toBe(false);
  expect(
    [restricted.sources.agents, restricted.sources.memory, restricted.sources.conversation].every(
      (v) => v.mode === "off",
    ),
  ).toBe(true);
  expect(p.sources.tools.mode).toBe("off");
});
test("date fields round-trip the chosen zone, reject impossible times and use one instant in a fold", () => {
  expect(wallInstant("2026-12-21 09:15", "America/Sao_Paulo")).toBe("2026-12-21T12:15:00.000Z");
  expect(wallTime("2026-12-21T16:30:00.000Z", "Asia/Tokyo")).toBe("2026-12-22 01:30");
  expect(wallInstant("2026-03-08 02:15", "America/New_York")).toBeNull();
  for (const v of ["2026-02-31 07:23", "2026-11-31 08:40", "2027-02-29 01:00", "2027-01-01 24:00", "12:30", ""])
    expect(wallInstant(v, "UTC")).toBeNull();
  expect(wallInstant("2026-12-21 09:00", "Mars/Base")).toBeNull();
  const fold = wallInstant("2026-11-01 01:15", "America/New_York");
  expect(["2026-11-01T05:15:00.000Z", "2026-11-01T06:15:00.000Z"]).toContain(fold ?? "");
  expect(wallTime(fold, "America/New_York")).toBe("2026-11-01 01:15");
});
test("lifting every frequency limit leaves privacy, muted topics and pauses alone, restore does not reset scope", () => {
  const p = initialPreferences("Europe/Lisbon");
  p.mode = "observe";
  p.weekly = 3;
  p.daily = 6;
  p.quiet = false;
  p.intervalHours = 6;
  p.sources.calendar.mode = "selected";
  p.sources.calendar.include = ["A"];
  p.silentUntil = "2026-12-21T02:00:00.000Z";
  for (const category of categories) p.categories[category].max = 2;
  p.categories.change.muted = true;
  p.categories.conflict.allowQuiet = true;
  p.windows.fri = null;
  const free = removeLimits(p);
  expect(free).toMatchObject({
    daily: null,
    weekly: null,
    intervalHours: 0,
    mode: "observe",
    quiet: false,
    silentUntil: p.silentUntil,
  });
  for (const category of categories) expect(free.categories[category].max).toBeNull();
  expect(free.categories.change.muted).toBe(true);
  expect(free.categories.conflict.allowQuiet).toBe(true);
  const reset = restoreDefaults(free);
  expect(reset).toMatchObject({
    daily: 2,
    weekly: null,
    intervalHours: 48,
    mode: "observe",
    quiet: true,
    silentUntil: p.silentUntil,
  });
  expect(reset.categories.change.muted).toBe(true);
  expect(reset.categories.conflict.allowQuiet).toBe(false);
  expect(reset.sources).toEqual(p.sources);
  for (const d of days) expect(reset.windows[d]).toMatchObject({ from: "21:00", to: "08:00", allDay: false });
  expect(p.categories.conflict.max).toBe(2);
});
test("the clock needs persistent storage, with a distinct id per installation", () => {
  let id: string | null = null;
  const device = {
    read: () => id,
    write: (v: string) => {
      id = v;
    },
  };
  expect(thisDevice({ read: () => null, write: () => {} })).toBeNull();
  const first = thisDevice(device);
  expect(first).toBeTruthy();
  expect(thisDevice(device)).toBe(first);
  id = null;
  expect(thisDevice(device)).not.toBe(first);
});
