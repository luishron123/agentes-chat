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
  changed?: boolean;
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
  // A scheduled slot can be spread by up to ten minutes. The list uses the same expression as the worker.
  const due = r.nextFireAt ?? r.nextRunAt;
  if (r.active && r.state !== "running" && due && now - Date.parse(due) >= GRACE)
    return { ...base, kind: "late", run: null, since: due };
  if (!latest || !good(latest)) return null;
  // A recent issue should not mask a changed report for a full week. Keep both signals in one row.
  const recovered = incidents > 0 && at(latest) >= now - 7 * DAY;
  if (r.canSeeDetails && latest.status === "reported" && at(latest) >= now - DAY) {
    const previous = runs.find((x) => x.status === "reported" && x.id !== latest.id);
    const words = significant(latest.summary);
    if (words && (previous ? words !== significant(previous.summary) : r.report === "when_new"))
      return {
        ...base,
        kind: recovered ? "recovered" : "changed",
        changed: true,
        run: latest,
        lastGood: previous ?? null,
        since: latest.at,
      };
  }
  if (!recovered) return null;
  const previous = runs.find((x) => good(x) && x.id !== latest.id);
  return { ...base, kind: "recovered", run: latest, lastGood: previous ?? null, since: latest.at };
}

const order = { trouble: 0, late: 1, changed: 2, recovered: 3 };
export function routineExceptions(routines: readonly Routine[], now: number) {
  return routines
    .flatMap((r) => routineException(r, now) ?? [])
    .sort((a, b) => order[a.kind] - order[b.kind] || Date.parse(b.since) - Date.parse(a.since));
}
