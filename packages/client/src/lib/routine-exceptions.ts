import type { Routine, RoutineRun } from "../api/types";

const DAY = 86_400_000;
const WAIT = 15 * 60_000;
const GRACE = 5 * 60_000;
const good = (x: RoutineRun) => x.status === "reported" || x.status === "silent";
const failure = (x: RoutineRun) => x.status === "failed" || x.status === "missed";
const at = (x: RoutineRun) => Date.parse(x.finishedAt ?? x.at);
const significant = (text: string) =>
  text
    .toLowerCase()
    .replace(/\b\d{4}-\d\d-\d\d(?:t|\s)?|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b\d\d?:\d\d(?::\d\d)?z?\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export interface RoutineException {
  routine: Routine;
  kind: "trouble" | "late" | "changed" | "recovered";
  run: RoutineRun | null;
  lastGood: RoutineRun | null;
  incidents: number;
  since: string;
}

/** One entry per routine. The seven-day counters also cover failures older than the fourteen previews.
 * Compare reports only when the person can read them. Nothing here acknowledges a notice or runs a job. */
export function routineException(r: Routine, now: number): RoutineException | null {
  const runs = r.recentRuns.length ? r.recentRuns : r.lastRun ? [r.lastRun] : [];
  const recent = runs.filter((x) => at(x) >= now - 7 * DAY);
  const first = runs[0];
  const lastGood = runs.find(good) ?? null;
  const incidents = Math.max(r.health.failed + r.health.missed, recent.filter(failure).length);
  const latest = runs.find((x) => good(x) || failure(x));
  const openProblem =
    r.state === "failing" ||
    r.state === "waiting_person" ||
    r.state === "waiting_computer" ||
    r.state === "usage_paused" ||
    (r.state === "paused" && Boolean(r.pausedReason)) ||
    (latest && failure(latest) && (r.active || at(latest) >= now - 7 * DAY));
  const base = { routine: r, lastGood, incidents, run: first ?? null, since: first?.at ?? r.createdAt };
  if (openProblem)
    return { ...base, kind: "trouble", run: latest && failure(latest) && !first?.approvalId ? latest : base.run };
  if (
    r.active &&
    first &&
    (first.status === "waiting" || first.status === "queued") &&
    now - Date.parse(first.at) >= WAIT
  )
    return { ...base, kind: "late" };
  if (r.active && r.state !== "running" && r.nextRunAt && now - Date.parse(r.nextRunAt) >= GRACE)
    return { ...base, kind: "late", run: null, since: r.nextRunAt };
  if (incidents && latest && good(latest) && at(latest) >= now - 7 * DAY)
    return { ...base, kind: "recovered", run: latest, since: latest.at };
  // A routine set to report only news already filters quiet runs. For daily reports, compare the two actual
  // summaries, ignoring delivery times and whitespace. Only the most recent day enters the changes list.
  if (!r.canSeeDetails || !latest || latest.status !== "reported" || at(latest) < now - DAY) return null;
  const previous = runs.find((x) => x.status === "reported" && x.id !== latest.id);
  const words = significant(latest.summary);
  if (!words || (previous ? words === significant(previous.summary) : r.report !== "when_new")) return null;
  return { ...base, kind: "changed", run: latest, lastGood: previous ?? null, since: latest.at };
}

const order = { trouble: 0, late: 1, changed: 2, recovered: 3 };
export function routineExceptions(routines: readonly Routine[], now: number) {
  return routines
    .flatMap((r) => routineException(r, now) ?? [])
    .sort((a, b) => order[a.kind] - order[b.kind] || Date.parse(b.since) - Date.parse(a.since));
}
