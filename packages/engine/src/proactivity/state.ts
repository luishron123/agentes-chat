import type { Source } from "@agenteschat/extensions/proactivity";
import { z } from "zod";
import { day, key, type Profile, type Signal } from "./policy";

const cursor = z.object({
  // Hashed indexes allow comparison without retaining source content.
  versions: z
    .record(
      z.string(),
      z.object({
        version: z.string(),
        material: z.string().optional(),
        state: z.string().optional(),
        pending: z.boolean().optional(),
        deadline: z.string().optional(),
      }),
    )
    .default({}),
  start: z.string(),
  ok: z.string().optional(),
  checked: z.string().optional(),
  until: z.string().optional(),
  next: z.string().optional(),
  status: z.enum(["ready", "waiting", "limited", "missing", "error"]),
  count: z.number().default(0),
  attempts: z.number().optional(),
  failures: z.number().optional(),
});
const stateSchema = z.object({
  readings: z.record(z.string(), cursor).default({}),
  deviceSeenAt: z.string().optional(),
  daily: z.string().optional(),
  weekly: z.string().optional(),
  dailyFrom: z.string().optional(),
  weeklyFrom: z.string().optional(),
  analysis: z.string().optional(),
  evaluated: z.record(z.string(), z.string()).optional(),
  retry: z.number().optional(),
  lease: z.string().optional(),
  leasedUntil: z.number().optional(),
});
export type Cursor = z.infer<typeof cursor>;
export type State = z.infer<typeof stateSchema>;
export const stateOf = (p?: Pick<Profile, "checkpoints">): State =>
  stateSchema.catch({ readings: {} }).parse(p?.checkpoints ?? {});
export const indexOf = (s: Pick<Signal, "ref" | "source">) => key(s.source, s.ref);
export const before = (state: State, s: Signal) => state.readings[s.source]?.versions[indexOf(s)];
export const different = (state: State, s: Signal) => before(state, s)?.version !== s.version;
export function initialCursor(start: Date): Cursor {
  return { versions: {}, status: "waiting", start: start.toISOString(), count: 0 };
}
export function progress(previous: Cursor, now: Date, next: Date, signals: Signal[], status: Cursor["status"]): Cursor {
  const check = {
    checked: now.toISOString(),
    next: next.toISOString(),
    status,
    attempts: (previous.attempts ?? 0) + 1,
    failures: (previous.failures ?? 0) + (status === "error" || status === "missing" ? 1 : 0),
  };
  if (status === "missing") return { ...initialCursor(now), ...check };
  if (status === "error" || status === "waiting") return { ...previous, ...check };
  const versions = Object.fromEntries(
    signals.map((s) => [
      indexOf(s),
      {
        version: s.version,
        material: s.material,
        state: s.state,
        pending: s.source === "tasks" && !!s.action,
        deadline: s.deadline,
      },
    ]),
  );
  return {
    ...previous,
    ...check,
    versions,
    ok: check.checked,
    count: signals.length,
    until: new Date(Math.min(+next + Math.max(60_000, +next - +now), +now + day)).toISOString(),
  };
}
export function sourceCurrent(state: State, s: Source, at: Date) {
  const c = state.readings[s];
  return !!(c?.ok && c.until && Date.parse(c.until) > +at && ["ready", "limited"].includes(c.status));
}
