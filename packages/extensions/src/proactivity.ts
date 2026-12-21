/** Shared, versioned contract for the private assistant. All controls are member choices, never agent tools. */
import { z } from "zod";

export const sources = [
  "conversation",
  "agents",
  "memory",
  "tools",
  "calendar",
  "tasks",
  "routines",
  "work",
  "mail",
  "documents",
  "connected",
  "notion",
  "web",
] as const;
export const categories = ["change", "deadline", "conflict", "opportunity", "dependency", "preparation"] as const;
export const sourceModes = ["off", "selected", "suggest", "auto"] as const;
export const deliveryModes = ["now", "digest", "panel"] as const;
export const modes = ["off", "observe", "active"] as const;
export const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export const watchStates = ["watching", "proposed", "later", "ready", "done", "muted"] as const;
export const ratings = ["unrated", "helpful", "unneeded", "missed"] as const;
export type Rating = (typeof ratings)[number];
export const reasons = [
  ...ratings,
  "new",
  "seen",
  "low",
  "silent",
  "limit",
  "wait",
  "closed",
  "superseded",
  "digest",
  "panel",
  "unavailable",
  "restricted",
  "proposed",
  "sent",
  "wouldSend",
  "refused",
  "budget",
  "analysis",
  "error",
  "disabled",
  "partial",
  "stale",
  "busy",
  "noDestination",
  "wrongTime",
  "manual",
  "invalid",
  "paused",
  "watching",
  "expired",
  "revised",
  "duplicate",
  "review",
  "prepared",
  "confirmed",
  "declined",
  "weeklyLimit",
  "topicLimit",
  "categoryLimit",
  "accepted",
  "removed",
  "muted",
  "more",
  "less",
  "correct",
  "later",
  "resolve",
  "prepare",
] as const;
export const kinds = ["calendar", "mail", "documents", "tasks", "web"] as const;
export type Source = (typeof sources)[number];
export type Category = (typeof categories)[number];
export type Reason = (typeof reasons)[number];
export type Day = (typeof days)[number];
export type Mode = (typeof modes)[number];
export type ConnectionKind = (typeof kinds)[number];

const limit = z.int().positive().max(100000).nullable();
const instant = z.iso.datetime({ offset: true });
const label = z.string().trim().min(1).max(240);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export function isTimeZone(zone: string) {
  if (!zone || /^[+-]/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
const zone = z.string().min(1).max(80).refine(isTimeZone);
const silence = z
  .strictObject({ from: clock, to: clock, allDay: z.boolean() })
  .refine((w) => w.allDay || w.from !== w.to);
const scopeIds = z.array(z.string().trim().min(1).max(220)).max(100);
const sourcePolicy = z
  .strictObject({
    mode: z.enum(sourceModes),
    delivery: z.enum(deliveryModes).nullable(),
    prepare: z.boolean(),
    research: z.boolean(),
    consult: z.boolean(),
    // IDs are opaque references. No arbitrary endpoints, prompts or model-supplied queries.
    include: scopeIds,
    exclude: scopeIds,
    lookbackDays: z.int().min(0).max(30),
  })
  .refine((s) => new Set([...s.include, ...s.exclude]).size === s.include.length + s.exclude.length);
const off = (): z.infer<typeof sourcePolicy> => ({
  mode: "off",
  delivery: null,
  prepare: false,
  research: false,
  consult: false,
  include: [],
  exclude: [],
  lookbackDays: 0,
});
// Earlier profiles granted neither chat sharing nor tool discovery. Never infer either from another source.
const sourcePolicies = z.preprocess(
  (raw) => (raw && typeof raw === "object" && !Array.isArray(raw) ? { agents: off(), tools: off(), ...raw } : raw),
  z.record(z.enum(sources), sourcePolicy),
);
const categoryPolicy = z.strictObject({
  max: limit,
  muted: z.boolean(),
  allowQuiet: z.boolean(),
  allowQuota: z.boolean(),
});
export function safePage(raw: string) {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      url.hostname.includes(".") &&
      !url.hostname.endsWith(".local") &&
      !url.hostname.endsWith(".internal") &&
      !/^(?:[\d.]+|\[.+\])$/.test(url.hostname) &&
      !url.pathname.includes("@") &&
      !/%40/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}
// Accept a personal page link for convenience. Only its canonical id goes into preferences or an API call.
export function notionPageId(input: string): string | null {
  let ref = input.trim();
  if (/^https:\/\//i.test(ref)) {
    try {
      const url = new URL(ref);
      if (
        !["notion.so", "www.notion.so", "notion.com", "www.notion.com", "app.notion.com"].includes(url.hostname) ||
        url.username ||
        url.password ||
        url.port ||
        url.hash ||
        url.pathname.endsWith("/")
      )
        return null;
      ref = url.pathname.split("/").at(-1) ?? "";
      const suffix = ref.match(/-([a-f0-9]{32})$/i);
      if (suffix?.[1]) ref = suffix[1];
    } catch {
      return null;
    }
  }
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(ref)) return null;
  return ref.replaceAll("-", "").toLowerCase();
}
export const preferencesSchema = z
  .strictObject({
    mode: z.enum(modes),
    zone,
    followDevice: z.boolean(),
    device: z.string().max(80).nullable(),
    quiet: z.boolean(),
    windows: z.record(z.enum(days), silence.nullable()),
    daily: limit,
    weekly: limit,
    intervalHours: z.int().min(0).max(8760),
    delivery: z.enum(deliveryModes),
    pauseUntil: instant.nullable(),
    silentUntil: instant.nullable(),
    sources: sourcePolicies,
    currentMemory: z.boolean().default(false),
    categories: z.record(z.enum(categories), categoryPolicy),
    ai: z.boolean(),
    analysisModel: z.string().min(1).max(180).nullable(),
    analysisBinding: z.string().length(64).nullable(),
    // An absent field, zero or an invalid number must never opt into uncapped spending.
    aiUnlimited: z.boolean().default(false),
    dailyCents: z.int().min(0).max(100000),
    // One public URL per watch. A page is always fetched through the server's outbound guard.
    pages: z
      .array(
        z
          .url({ protocol: /^https$/ })
          .max(1024)
          .refine(safePage),
      )
      .max(12),
    notionPages: z.array(z.string().regex(/^[a-f0-9]{32}$/)).max(8),
    reviews: z.enum(["off", "daily", "weekly", "both"]),
    leadMinutes: z.int().min(5).max(10080),
    toleranceMinutes: z.int().min(0).max(1440),
  })
  .refine((p) => p.sources.notion.include.length <= 1 && new Set(p.notionPages).size === p.notionPages.length)
  .refine((p) => !p.followDevice || !!p.device)
  .refine((p) => !p.ai || (!!p.analysisModel && !!p.analysisBinding));
export type InitiativePreferences = z.infer<typeof preferencesSchema>;
export type SourcePolicy = InitiativePreferences["sources"][Source];
export type QuietWindow = NonNullable<InitiativePreferences["windows"][Day]>;

export function byKey<K extends string, V>(keys: readonly K[], fn: (k: K) => V) {
  return Object.fromEntries(keys.map((k) => [k, fn(k)])) as Record<K, V>;
}
export function initialPreferences(timezone = "UTC"): InitiativePreferences {
  return {
    mode: "off",
    zone: isTimeZone(timezone) ? timezone : "UTC",
    followDevice: false,
    device: null,
    quiet: true,
    windows: byKey(days, () => ({ from: "21:00", to: "08:00", allDay: false })),
    daily: 2,
    weekly: null,
    intervalHours: 48,
    delivery: "now",
    pauseUntil: null,
    silentUntil: null,
    sources: byKey(sources, off),
    currentMemory: false,
    categories: byKey(categories, () => ({ max: null, muted: false, allowQuiet: false, allowQuota: false })),
    ai: false,
    analysisModel: null,
    analysisBinding: null,
    aiUnlimited: false,
    dailyCents: 0,
    pages: [],
    notionPages: [],
    reviews: "off",
    leadMinutes: 90,
    toleranceMinutes: 20,
  };
}

// One explicit opt-in. Keep existing restrictions, delivery choices, pauses and spending limits.
// Public URLs, hand-picked pages and preparation or write permissions are never added by this shortcut.
export const automaticSources = [
  "conversation",
  "agents",
  "memory",
  "tools",
  "calendar",
  "tasks",
  "documents",
  "routines",
  "work",
  "mail",
] as const;
export function automaticCoverage(p: InitiativePreferences, learning: boolean): InitiativePreferences {
  const rules = { ...p.sources };
  for (const source of automaticSources) {
    if (!learning && ["conversation", "agents", "memory"].includes(source)) continue;
    const rule = rules[source];
    if (rule.mode === "off") rules[source] = { ...rule, mode: "auto" };
  }
  return { ...p, sources: rules, currentMemory: learning || p.currentMemory };
}

export const initiativeEditSchema = z.strictObject({
  revision: z.int().nonnegative(),
  preferences: preferencesSchema,
  resume: z.boolean().optional(),
});
export const initiativeActionSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("stop") }),
  z.strictObject({ op: z.literal("restoreMuted"), revision: z.int().nonnegative() }),
  z.strictObject({ op: z.literal("device"), device: z.string().min(1).max(80), zone, revision: z.int().nonnegative() }),
  z.strictObject({
    op: z.literal("add"),
    revision: z.int().nonnegative(),
    title: label,
    until: instant,
    condition: label,
    requestId: z.uuid(),
    expectedAt: instant.optional(),
    travel: z
      .strictObject({
        minutes: z.int().min(1).max(1440),
        margin: z.int().min(0).max(1440),
        version: z.string().length(64),
      })
      .optional(),
    source: z.enum(sources).optional(),
    ref: z.string().trim().min(1).max(220).optional(),
  }),
  z.strictObject({ op: z.literal("rate"), id: z.uuid(), revision: z.int().positive(), rating: z.enum(ratings) }),
  z.strictObject({ op: z.literal("previewReminder"), id: z.uuid(), revision: z.int().positive(), at: instant }),
  z.strictObject({
    op: z.literal("confirmReminder"),
    id: z.uuid(),
    revision: z.int().positive(),
    at: instant,
    expires: instant,
    token: z.string().length(64),
  }),
  z.strictObject({
    op: z.literal("bind"),
    id: z.uuid(),
    revision: z.int().positive(),
    source: z.enum(["tasks", "calendar", "documents"]),
    ref: z.string().min(1).max(220),
  }),
  z.strictObject({
    op: z.enum(["accept", "later", "resolve", "mute", "remove", "correct", "more", "less", "prepare"]),
    id: z.uuid(),
    revision: z.int().positive(),
    until: instant.optional(),
    title: label.optional(),
  }),
]);
export const initiativeReplySchema = z.object({
  revision: z.int(),
  preview: z
    .object({
      id: z.uuid(),
      revision: z.int(),
      at: instant,
      expires: instant,
      token: z.string(),
      text: z.string(),
      zone: z.string(),
      cost: z.literal(0),
    })
    .optional(),
});
export type InitiativeReply = z.infer<typeof initiativeReplySchema>;
export type InitiativeAction = z.infer<typeof initiativeActionSchema>;
export type InitiativeEdit = z.infer<typeof initiativeEditSchema>;
export const itemViewSchema = z.object({
  id: z.string(),
  revision: z.number(),
  source: z.enum(sources),
  state: z.enum(watchStates),
  category: z.enum(categories),
  title: z.string(),
  fact: z.string(),
  next: z.string(),
  why: z.string(),
  until: z.string(),
  reviewAt: z.string().nullable(),
  prepared: z.string(),
  references: z.array(z.object({ source: z.enum(sources), label: z.string(), at: z.string() })),
  reason: z.enum(reasons),
  feedback: z.enum(["more", "less"]).nullable(),
  rating: z.enum(ratings).optional(),
  condition: z.string(),
  confidence: z.number(),
  // For supported native hand-offs, a click opens an editable draft. It never submits a request.
  canConsult: z.boolean(),
  canPrepare: z.boolean(),
  canRemind: z.boolean(),
  reminderAt: instant.nullable(),
  requiresLink: z.boolean(),
  manual: z.boolean(),
});
export type InitiativeItem = z.infer<typeof itemViewSchema>;
export const panelSchema = z.object({
  preferences: preferencesSchema,
  revision: z.number(),
  agentId: z.string(),
  room: z.string().nullable(),
  consultants: z.array(z.object({ key: z.string(), name: z.string(), handle: z.string() })),
  nextCheck: z.string().nullable(),
  nextWindow: z.string().nullable(),
  costNanoUsd: z.number(),
  reports: z
    .array(
      z.object({
        simulated: z.boolean(),
        alerts: z.number(),
        topics: z.number(),
        resolved: z.number(),
        helpful: z.number(),
        unneeded: z.number(),
        missed: z.number(),
        meanMinutes: z.number().nullable(),
      }),
    )
    .optional(),
  // A local projection. Opening settings never connects or performs a lookup.
  nativeMail: z.boolean().optional(),
  connections: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        state: z.enum(["ready", "waiting", "limited", "missing", "error", "off"]),
        reads: z.number(),
        checkedAt: z.string().nullable(),
        accounts: z.array(
          z.object({
            id: z.string(),
            label: z.string(),
            included: z.boolean(),
            service: z.string().optional(),
            read: z.boolean().optional(),
            error: z.boolean().optional(),
          }),
        ),
      }),
    )
    .optional(),
  usedToday: z.number(),
  usedWeek: z.number(),
  overview: z.array(
    z.object({
      source: z.enum(sources),
      status: z.enum(["off", "ready", "waiting", "limited", "missing", "error", "paused"]),
      checkedAt: z.string().nullable(),
      nextAt: z.string().nullable(),
      validUntil: z.string().nullable(),
      count: z.number(),
      attempts: z.number().optional(),
      failures: z.number().optional(),
    }),
  ),
  options: z.array(
    z.object({
      source: z.enum(sources),
      id: z.string(),
      label: z.string(),
      group: z.boolean().optional(),
      slot: z.string().optional(),
      version: z.string().optional(),
    }),
  ),
  items: z.array(itemViewSchema),
  total: z.number(),
  decisions: z.array(
    z.object({ at: z.string(), reason: z.enum(reasons), category: z.string(), simulated: z.boolean() }),
  ),
  digestEnabled: z.boolean(),
  learningEnabled: z.boolean(),
  hasAi: z.boolean(),
  chatModel: z.string().nullable().optional(),
  analysisModels: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        provider: z.string(),
        binding: z.string().length(64),
        pricing: z.enum(["known", "estimated", "unknown"]),
      }),
    )
    .optional(),
  model: z.string().nullable(),
  binding: z.string().nullable(),
  reviewing: z.boolean(),
  hasPrevious: z.boolean(),
  deviceSeenAt: z.string().nullable(),
  lastReview: z.string().nullable(),
  lastWeek: z.string().nullable(),
  scopeMore: z.boolean(),
  hasMuted: z.boolean(),
  decisionMore: z.boolean(),
});
/** Unrefreshed clients have a strict preferences object and a closed source enum. Their
 * projection must omit the new controls and items based on them. */
const legacySources = z.enum(sources).exclude(["tools", "agents"]);
const { currentMemory: _currentMemory, ...earlier } = preferencesSchema.shape;
export const panelResponseSchema = z.union([
  panelSchema,
  panelSchema.extend({
    preferences: z.strictObject({ ...earlier, sources: z.record(legacySources, sourcePolicy) }),
  }),
]);
export function earlierPanel(panel: InitiativePanel) {
  const { connections: _connections, nativeMail: _mail, preferences, ...rest } = panel;
  const { currentMemory: _memory, sources: rules, ...p } = preferences;
  const { tools: _tools, agents: _agents, ...sources } = rules;
  const old = (s: Source) => s !== "tools" && s !== "agents";
  const items = rest.items.filter((item) => old(item.source) && item.references.every((r) => old(r.source)));
  return {
    ...rest,
    preferences: { ...p, sources },
    items,
    total: rest.total - (rest.items.length - items.length),
    options: rest.options.filter((o) => old(o.source)),
    overview: rest.overview.filter((o) => old(o.source)),
    decisions: rest.decisions.filter((d) => d.category !== "tools" && d.category !== "agents"),
  };
}
export const browsingSchema = z.object({
  offset: z.coerce.number().int().min(0).max(100000).optional(),
  scopeOffset: z.coerce.number().int().min(0).max(100000).optional(),
  reports: z.literal("1").optional(),
  decisionOffset: z.coerce.number().int().min(0).max(100000).optional(),
  source: z.enum(sources).optional(),
  link: z.literal("1").optional(),
  item: z.uuid().optional(),
  digest: z.uuid().optional(),
  review: z.enum(["daily", "weekly"]).optional(),
  prepared: z.literal("1").optional(),
});
export type Browsing = z.infer<typeof browsingSchema>;
export type InitiativePanel = z.infer<typeof panelSchema>;
export type ProfilePatch = Partial<InitiativePreferences>;

/** Calendar days follow the effective zone, with no mutable counter reset on zone changes. */
const formatters = new Map<string, Intl.DateTimeFormat>();
export function localClock(at: Date, timezone: string) {
  let format = formatters.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    if (formatters.size > 40) formatters.clear();
    formatters.set(timezone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
  const date = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const weekday = new Date(date).getUTCDay();
  return { date, weekday, week: date - ((weekday + 6) % 7) * 86400000, clock: `${parts.hour}:${parts.minute}` };
}
/** First real instant in the next civil day or week, including a skipped midnight. */
export function nextBoundary(now: Date, zone: string, period: "date" | "week") {
  const current = localClock(now, zone)[period];
  let lo = Math.floor(+now / 60000),
    hi = lo + (period === "date" ? 3 : 9) * 1440;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    if (localClock(new Date(mid * 60000), zone)[period] === current) lo = mid;
    else hi = mid;
  }
  return hi * 60000;
}
export function quietAt(p: InitiativePreferences, at: Date) {
  if (!p.quiet) return false;
  const { weekday, clock } = localClock(at, p.zone);
  const today = p.windows[days[weekday] as Day],
    yesterday = p.windows[days[(weekday + 6) % 7] as Day];
  if (yesterday && !yesterday.allDay && yesterday.from > yesterday.to && clock < yesterday.to) return true;
  if (!today) return false;
  return today.allDay || (clock >= today.from && (today.from > today.to || clock < today.to));
}
export const future = (time: string | null, now: Date) => time !== null && Date.parse(time) > now.getTime();

/** Scan actual instants so a missing local minute or a repeated hour cannot create a second delivery. */
export function nextOpen(p: InitiativePreferences, now: Date): Date | null {
  const start = Math.max(
    now.getTime(),
    p.pauseUntil ? Date.parse(p.pauseUntil) : 0,
    p.silentUntil ? Date.parse(p.silentUntil) : 0,
  );
  const first = new Date(start);
  if (!quietAt(p, first)) return first;
  if (days.every((day) => p.windows[day]?.allDay)) return null;
  const minute = Math.floor(start / 60000);
  for (let i = 1; i <= 8 * 1440; i++) {
    const candidate = new Date((minute + i) * 60000);
    if (!quietAt(p, candidate)) return candidate;
  }
  return null;
}
