import { expect, test } from "bun:test";
import type { Routine, RoutineRun } from "../src/api/types";
import { routineException, routineExceptions } from "../src/lib/routine-exceptions";

const now = Date.UTC(2026, 0, 2);
const ago = (m: number) => new Date(now - m * 60_000).toISOString();
const row = (m: number, status: RoutineRun["status"], summary = "") =>
  ({ id: String(m), at: ago(m), status, summary, finishedAt: null }) as RoutineRun;
const mock = (recentRuns: RoutineRun[], changes: Partial<Routine> = {}) =>
  ({
    id: "r",
    recentRuns,
    state: "active",
    active: true,
    health: { failed: 0, missed: 0 },
    failuresInRow: 0,
    canSeeDetails: true,
    report: "always",
    ...changes,
  }) as Routine;

test("one incident amid quiet runs and the same entry after recovery, including older failures", () => {
  const history = [row(5, "failed"), row(6, "missed"), row(7, "reported", "before")];
  const other = Array.from({ length: 40 }, (_, i) => mock([row(1, "silent")], { id: String(i) }));
  expect(routineExceptions([...other, mock(history)], now)).toMatchObject([
    { kind: "trouble", incidents: 2, lastGood: { summary: "before" } },
  ]);
  expect(routineException(mock([row(1, "silent"), ...history]), now)).toMatchObject({
    kind: "recovered",
    routine: { id: "r" },
    incidents: 2,
  });
  const older = mock([row(1, "reported")]);
  older.health.failed = 1;
  expect(routineException(older, now)?.kind).toBe("recovered");
});
test("changes use visible reports only and ignore delivery time, repeated reports and stale data", () => {
  const history = [row(2, "reported", "10:00  Count 2"), row(3, "reported", "09:30 Count 1")];
  expect(routineException(mock(history), now)).toMatchObject({ kind: "changed", lastGood: { id: "3" } });
  expect(routineException(mock(history, { canSeeDetails: false }), now)).toBeNull();
  expect(routineException(mock(history), now + 86400000)).toBeNull();
  expect(routineException(mock([row(1, "reported", "11:59 count 2"), ...history]), now)).toBeNull();
  expect(routineException(mock([row(1, "silent"), ...history]), now)).toBeNull();
});
test("scheduled work gets a grace period, active long runs and voluntary pauses stay quiet", () => {
  expect(routineException(mock([], { nextRunAt: ago(6) }), now)?.kind).toBe("late");
  expect(routineException(mock([], { nextRunAt: ago(3) }), now)).toBeNull();
  expect(routineException(mock([row(30, "running")], { state: "running", nextRunAt: ago(6) }), now)).toBeNull();
  expect(routineException(mock([row(20, "queued")]), now)?.kind).toBe("late");
  expect(routineException(mock([], { active: false, state: "paused", nextRunAt: ago(60) }), now)).toBeNull();
  expect(routineException(mock([], { state: "waiting_computer" }), now)?.kind).toBe("trouble");
});
