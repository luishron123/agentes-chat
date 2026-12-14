import type { PlanUsage, PlanWindow, PlanWindowKind } from "@agenteschat/adapters";
import { and, type Database, eq, gte, lt, or, schema, sql } from "@agenteschat/db";
import { catalogModelOf, modelInfo, nanoUsdToUsd } from "@agenteschat/providers";
import { planModelById, planModelMaker } from "@agenteschat/providers/plans";
import { agentIdsWithDetails } from "./audience";
import { requirePermission } from "./organizations";
import {
  apiNano,
  currentAccountKey,
  hourlyPlanRows,
  loadUsageContext,
  type PlanAccountInfo,
  type PlanAccountUsage,
  planUsageForView,
  planWindowParts,
  planWindowRows,
  planWindowStart,
  readUsageRows,
  sourceKeyOf,
  tokensOf,
  type UsageContext,
  type UsageRow,
  usageAccountOf,
} from "./plan-usage";
import { agentBudgetsThisMonth, canViewCost, monthStartUtc } from "./usage";
import { WEB_USAGE_PROVIDER } from "./web-tools";

const { usageRecords } = schema;

/*
 * Configurações › IA e uso › Uso (ADR 0296). It answers one question first: will the agents' AI last until it
 * renews? For the plan accounts the agents think with now, each weekly or monthly window goes on at the pace it had
 * since it started; the one that reaches its limit first, else the one that ends fullest, is the answer, with its
 * window drawn so far (the account's use since the window started, priced as in its agents' parts, scaled to the
 * percent the provider gave). On the API alone the answer is the month's spend against the agents' budgets. Then
 * how much was used over a period: by day and model, by model, by agent, and the tokens by kind. Everyone sees
 * tokens and percentages; money only `view_usage`, and without it only the agents whose details the viewer sees.
 */

export const USAGE_OVERVIEW_PERIODS = ["month", "last7", "last30", "lastMonth"] as const;
export type UsageOverviewPeriod = (typeof USAGE_OVERVIEW_PERIODS)[number];

const DAY = 86_400_000;
const HOUR = 3_600_000;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

interface Span {
  from: number;
  until: number;
}

/**
 * A period's span (whole UTC days), the last day its chart shows (this month: its last, the days after today still
 * to come), and the span just before it to compare with (this month: the same days of the last one).
 */
export function overviewSpan(period: UsageOverviewPeriod, now: Date): { span: Span; last: string; before: Span } {
  // A span that runs to now takes in now's own millisecond (`until` is exclusive): a Date is cut to milliseconds, and
  // so is PGlite's `now()` (tests, native mode), so a row recorded in that millisecond carries now itself.
  const t = now.getTime() + 1;
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const today = Date.UTC(y, m, now.getUTCDate());
  if (period === "last7" || period === "last30") {
    const n = period === "last7" ? 7 : 30;
    const from = today - (n - 1) * DAY;
    return { span: { from, until: t }, last: dayOf(today), before: { from: from - n * DAY, until: from } };
  }
  const month = Date.UTC(y, m, 1);
  const prev = Date.UTC(y, m - 1, 1);
  if (period === "lastMonth")
    return {
      span: { from: prev, until: month },
      last: dayOf(month - DAY),
      before: { from: Date.UTC(y, m - 2, 1), until: prev },
    };
  return {
    span: { from: month, until: t },
    last: dayOf(Date.UTC(y, m + 1, 1) - DAY),
    before: { from: prev, until: Math.min(month, prev + (t - month)) },
  };
}

export interface UsageOverviewModel {
  /** The catalog's id, or the name as the program wrote it when the catalog has no price for it. */
  key: string;
  /** The catalog's name; null for a model it doesn't know. */
  label: string | null;
  /** Its maker, or the program that ran it, for the logo. */
  provider: string;
  tokens: number;
  /** `view_usage` only: what it cost through an API key, plus what its use on plans would cost there; null: no price. */
  usd?: number | null;
  /** Part of `usd` is that estimate. */
  estimate?: boolean;
}

export interface UsageOverviewAgent {
  agentId: string;
  name: string;
  tokens: number;
  usd?: number | null;
  estimate?: boolean;
}

/** Where the agents' AI stands: a plan's window, or the API's month against the agents' budgets. */
export interface UsageOutlook {
  kind: "plan" | "api";
  /** At this pace it reaches its limit before it renews. */
  short: boolean;
  /** The plan account; null on the API. */
  account: PlanAccountInfo | null;
  /** The plan's window; null on the API (the month). */
  window: PlanWindowKind | null;
  start: string;
  /** When it renews. */
  end: string;
  /** Percent of the limit (or of the budgets) used now. */
  used: number;
  /** So far, from the start (0) to now (`used`). */
  points: { at: string; percent: number }[];
  /** When it reaches 100% at this pace, before it renews; null when it renews first. */
  full: string | null;
  /** Where it ends at this pace when it renews (percent). */
  ends: number;
  /** The agents that think with it now. */
  agents: { agentId: string; name: string }[];
  /**
   * Who used it so far: each agent's estimated part of `used` (a plan's window as its agents' parts are, ADR 0063; the
   * API's spend against the budgets), biggest first, archived agents too.
   */
  parts: { agentId: string; name: string; percent: number }[];
  /**
   * Who used it when, for the chart's bars: by hour over a week, else by UTC day (the API's month too), each agent's
   * part of `used` in that step; an agent's steps add up to its part. Only the agents `parts` names, the rest `others`.
   */
  steps: UsageStep[];
  /** API and `view_usage` only. */
  spentUsd?: number;
  budgetUsd?: number;
}

/** A step of a window's use: when it starts, and what each agent used in it (percent of the limit). */
export interface UsageStep {
  at: string;
  agents: Record<string, number>;
  /** What agents `parts` doesn't name used in it. */
  others?: number;
}

export interface UsageOverviewAccount {
  account: PlanAccountInfo;
  /** Its windows as last reported, each with who used it so far (the agents' estimated parts, as Contas de IA has them). */
  usage: PlanAccountUsage["usage"];
  agents: { agentId: string; name: string }[];
}

export interface UsageOverview {
  period: UsageOverviewPeriod;
  /** The chart's first and last days (`YYYY-MM-DD`, UTC); this month's last is its end, the days after `today` to come. */
  from: string;
  to: string;
  /** The last day used so far: today, or `to` for a period that ended. */
  today: string;
  money: boolean;
  /** Every day from `from` to today (or `to`, for a period that ended): tokens by model key. */
  days: { date: string; tokens: Record<string, number> }[];
  tokens: number;
  kinds: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** The runs that called a model. */
  responses: number;
  /** Tokens over the span just before; null when nothing was used then. */
  before: number | null;
  /** `view_usage` only: everything at the API's price (an estimate for the plans); null: no price. */
  usd?: number | null;
  /** `view_usage` only: what the API keys charged. */
  billedUsd?: number;
  /** Biggest first. */
  models: UsageOverviewModel[];
  agents: UsageOverviewAgent[];
  outlook: UsageOutlook | null;
  /** The workspace's other plan accounts: the ones agents think with now first, then the rest. */
  accounts: UsageOverviewAccount[];
  /**
   * The API's month, when agents use it and the outlook is a plan's: where it stands, where it ends at this pace
   * (`ends`, percent of the budgets) and when it passes them before the month ends (`full`).
   */
  api: {
    percent: number;
    ends: number;
    full: string | null;
    spentUsd?: number;
    budgetUsd?: number;
    agents: { agentId: string; name: string }[];
    /** Who spent it so far, as the outlook's `parts`: only the agents whose spend the viewer sees. */
    parts: { agentId: string; name: string; percent: number }[];
  } | null;
}

/** What a row would cost through the API: what it cost there, or its use on a plan at the list price. */
const pricedNano = (r: UsageRow) => (r.plan ? apiNano(r.model, r) : r.costNano);

interface Sum {
  tokens: number;
  nano: number | null;
  estimate: boolean;
}
function add(s: Sum, r: UsageRow) {
  s.tokens += tokensOf(r);
  const n = pricedNano(r);
  if (n === null) return;
  s.nano = (s.nano ?? 0) + n;
  if (r.plan && n > 0) s.estimate = true;
}
const sumOf = (): Sum => ({ tokens: 0, nano: null, estimate: false });
const moneyOf = (s: Sum, money: boolean) =>
  money ? { usd: s.nano === null ? null : nanoUsdToUsd(s.nano), estimate: s.estimate } : {};

/** The windows a pace says something about: a week or a month. Five hours renew before anyone needs to plan for them. */
const FORECAST: readonly PlanWindowKind[] = ["seven_day", "seven_day_opus", "seven_day_sonnet", "monthly"];

interface Forecast {
  start: number;
  end: number;
  used: number;
  full: number | null;
  ends: number;
}

/** Where `used` percent goes at the pace it had since `start`: when it reaches 100 before `end`, and where it ends. */
export function forecastOf(used: number, start: number, end: number, now: number): Forecast {
  if (used >= 100) return { start, end, used, full: now, ends: used };
  // Under an hour in, a pace says nothing yet.
  const pace = now - start >= HOUR ? used / (now - start) : 0;
  const ends = used + pace * Math.max(0, end - now);
  const full = pace > 0 ? now + (100 - used) / pace : null;
  return { start, end, used, full: full !== null && full < end ? full : null, ends };
}

/**
 * The window so far: the account's use since it started, by hour and priced, scaled to the percent it reached; and
 * who used it when (`steps`), weighed the same way, so an agent's steps add up to its part.
 */
function windowUse(w: PlanWindow, key: string, hourly: UsageRow[], f: Forecast, now: number) {
  const rows = planWindowRows(w, key, hourly, now) ?? [];
  // A model without a price weighs its tokens at the priced rows' average, as the agents' parts do.
  let pricedTokens = 0;
  let priced = 0;
  for (const r of rows) {
    const n = apiNano(r.model, r);
    if (n === null) continue;
    priced += n;
    pricedTokens += tokensOf(r);
  }
  const rate = pricedTokens > 0 ? priced / pricedTokens : 1;
  const weighed = rows.map((r) => ({ r, weight: apiNano(r.model, r) ?? tokensOf(r) * rate }));
  const byHour = new Map<string, number>();
  for (const { r, weight } of weighed) byHour.set(r.bucket, (byHour.get(r.bucket) ?? 0) + weight);
  // A week's chart puts each day's bar between local midnights: hours say where they fall. A longer window's bars
  // are weeks, which UTC days fill well enough at a twentieth of the size.
  const daily = f.end - f.start > STEP_DAYS_AFTER;
  return {
    points: cumulative(
      [...byHour].map(([hour, weight]) => ({ at: Date.parse(`${hour}:00:00Z`) + HOUR, weight })),
      f,
      now,
    ),
    steps: stepsOf(
      weighed.map(({ r, weight }) => ({
        at: Date.parse(daily ? `${r.bucket.slice(0, 10)}T00:00:00Z` : `${r.bucket}:00:00Z`),
        agentId: r.agentId,
        weight,
      })),
      f.used,
    ),
  };
}

/** Past a week and a day, a window's steps are days, not hours (`windowUse`). */
const STEP_DAYS_AFTER = 8 * DAY;

/**
 * Who used a window when: each step's weight by agent, scaled as `cumulative` scales the points (all of it is `used`),
 * in time order. An agent's part to three decimals, so a quiet hour still adds up.
 */
function stepsOf(entries: { at: number; agentId: string; weight: number }[], used: number): UsageStep[] {
  const total = entries.reduce((s, e) => s + e.weight, 0);
  if (total <= 0 || used <= 0) return [];
  const byStep = new Map<number, Map<string, number>>();
  for (const e of entries) {
    const step = byStep.get(e.at) ?? new Map<string, number>();
    step.set(e.agentId, (step.get(e.agentId) ?? 0) + e.weight);
    byStep.set(e.at, step);
  }
  return [...byStep]
    .sort(([a], [b]) => a - b)
    .flatMap(([at, agents]) => {
      const parts = [...agents].flatMap(([id, weight]) => {
        const percent = Math.round((weight / total) * used * 1000) / 1000;
        return percent > 0 ? [[id, percent] as const] : [];
      });
      return parts.length > 0 ? [{ at: new Date(at).toISOString(), agents: Object.fromEntries(parts) }] : [];
    });
}

/**
 * A step's agents as the viewer may see them, as `parts` has them: an agent `parts` doesn't name (out of sight, or too
 * small to name) joins `others`.
 */
function namedSteps(steps: UsageStep[], named: ReadonlySet<string>): UsageStep[] {
  return steps.map(({ at, agents, others: before = 0 }) => {
    const shown: Record<string, number> = {};
    let others = before;
    for (const [id, percent] of Object.entries(agents)) {
      if (named.has(id)) shown[id] = percent;
      else others += percent;
    }
    return others > 0 ? { at, agents: shown, others: Math.round(others * 1000) / 1000 } : { at, agents: shown };
  });
}

/** From the start at 0 to now at `used`, each step's weight scaled so the steps add up to it. */
function cumulative(steps: { at: number; weight: number }[], f: Forecast, now: number) {
  const total = steps.reduce((s, p) => s + p.weight, 0);
  const points = [{ at: new Date(f.start).toISOString(), percent: 0 }];
  let sum = 0;
  for (const s of [...steps].sort((a, b) => a.at - b.at)) {
    sum += s.weight;
    const at = Math.min(now, Math.max(f.start, s.at));
    if (at >= now || total <= 0) continue;
    points.push({ at: new Date(at).toISOString(), percent: round1((sum / total) * f.used) });
  }
  points.push({ at: new Date(now).toISOString(), percent: round1(f.used) });
  return points;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

const outlookOf = (
  base: Pick<UsageOutlook, "kind" | "account" | "window" | "agents" | "points" | "parts" | "steps">,
  f: Forecast,
  extra: Pick<UsageOutlook, "spentUsd" | "budgetUsd"> = {},
): UsageOutlook => ({
  ...base,
  short: f.full !== null,
  start: new Date(f.start).toISOString(),
  end: new Date(f.end).toISOString(),
  used: round1(f.used),
  full: f.full === null ? null : new Date(f.full).toISOString(),
  ends: round1(f.ends),
  ...extra,
});

/** The plan accounts the agents think with now, each with the agents and the window that binds first. */
function planOutlooks(
  ctx: UsageContext,
  inUse: Map<string, string[]>,
  viewer: string,
  hourly: UsageRow[],
  now: number,
) {
  const nameOf = (agentId: string) => ctx.agents.get(agentId)?.name ?? "";
  const named = (ids: string[]) => ids.map((agentId) => ({ agentId, name: nameOf(agentId) }));
  return [...inUse].flatMap(([key, ids]) => {
    const found = usageAccountOf(ctx, key, viewer);
    if (!found) return [];
    let best: { w: PlanWindow; f: Forecast } | null = null;
    for (const w of found.usage?.windows ?? []) {
      if (!FORECAST.includes(w.kind) || !w.resetsAt) continue;
      const start = planWindowStart(w, now);
      const end = Date.parse(w.resetsAt);
      if (start === null || end <= now) continue;
      const f = forecastOf(w.usedPercent, start, end, now);
      const sooner = best && f.full !== null && (best.f.full === null || f.full < best.f.full);
      const fuller = best && best.f.full === null && f.full === null && f.ends > best.f.ends;
      if (!best || sooner || fuller) best = { w, f };
    }
    const use = best ? windowUse(best.w, key, hourly, best.f, now) : null;
    const parts = best
      ? (planWindowParts(best.w, key, hourly, now, (r) => r.agentId) ?? []).map((p) => ({
          agentId: p.id,
          name: nameOf(p.id),
          percent: p.percent,
        }))
      : [];
    const outlook =
      best && use
        ? outlookOf(
            {
              kind: "plan",
              account: found.info,
              window: best.w.kind,
              agents: named(ids),
              points: use.points,
              parts,
              steps: namedSteps(use.steps, new Set(parts.map((p) => p.agentId))),
            },
            best.f,
          )
        : null;
    return [{ key, found, agents: named(ids), outlook }];
  });
}

/** The API's month: the agents on it (or that spent on it this month) against the sum of their budgets. */
async function apiOutlook(
  db: Database,
  orgId: string,
  ctx: UsageContext,
  money: boolean,
  monthRows: () => Promise<UsageRow[]>,
  now: Date,
): Promise<UsageOutlook | null> {
  const budgets = await agentBudgetsThisMonth(db, orgId, now);
  const on = [...budgets].filter(([id, b]) => {
    const a = ctx.agents.get(id);
    return a && !a.archived && (a.brain === "model" || b.spentNanoUsd > 0);
  });
  const budget = on.reduce((s, [, b]) => s + b.budgetNanoUsd, 0);
  if (on.length === 0 || budget <= 0) return null;
  const spent = on.reduce((s, [, b]) => s + b.spentNanoUsd, 0);
  const start = monthStartUtc(now).getTime();
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const f = forecastOf((spent / budget) * 100, start, end, now.getTime());
  const byDay = new Map<string, number>();
  const charged = (await monthRows()).filter((r) => !r.plan);
  for (const r of charged) byDay.set(r.bucket, (byDay.get(r.bucket) ?? 0) + r.costNano);
  const points = cumulative(
    [...byDay].map(([day, weight]) => ({ at: Date.parse(`${day}T00:00:00Z`) + DAY, weight })),
    f,
    now.getTime(),
  );
  const steps = stepsOf(
    charged.map((r) => ({ at: Date.parse(`${r.bucket}T00:00:00Z`), agentId: r.agentId, weight: r.costNano })),
    f.used,
  );
  const parts = on
    .map(([agentId, b]) => ({
      agentId,
      name: ctx.agents.get(agentId)?.name ?? "",
      percent: round1((b.spentNanoUsd / budget) * 100),
    }))
    .filter((p) => p.percent > 0)
    .sort((a, b) => b.percent - a.percent);
  return outlookOf(
    {
      kind: "api",
      account: null,
      window: null,
      agents: on.map(([agentId]) => ({ agentId, name: ctx.agents.get(agentId)?.name ?? "" })),
      points,
      parts,
      steps: namedSteps(steps, new Set(parts.map((p) => p.agentId))),
    },
    f,
    money ? { spentUsd: nanoUsdToUsd(spent), budgetUsd: nanoUsdToUsd(budget) } : {},
  );
}

/** Of the plan's and the API's outlooks, the answer: whichever reaches its limit first, else the plan's. */
function answerOf(plans: (UsageOutlook | null)[], api: UsageOutlook | null): UsageOutlook | null {
  const known = plans.filter((o): o is UsageOutlook => o !== null);
  const short = [...known, ...(api ? [api] : [])]
    .filter((o) => o.full !== null)
    .sort((a, b) => Date.parse(a.full ?? "") - Date.parse(b.full ?? ""));
  if (short[0]) return short[0];
  return known.sort((a, b) => b.ends - a.ends)[0] ?? api;
}

/**
 * Who makes a model, for its logo: the catalog's provider, else the maker a plan's list names (a plan row's provider
 * is the account's kind: MiniMax M3 on OpenCode Go through Claude Code says `claude`), else that kind.
 */
const makerOf = (model: string, kind: string) => modelInfo(model)?.provider ?? planModelMaker(model) ?? kind;

export async function orgUsageOverview(
  db: Database,
  userId: string,
  orgId: string,
  period: UsageOverviewPeriod = "month",
  now = new Date(),
): Promise<UsageOverview> {
  await requirePermission(db, userId, orgId, "read");
  const { span, last, before } = overviewSpan(period, now);
  const counted = (s: Span) =>
    and(
      eq(usageRecords.orgId, orgId),
      gte(usageRecords.createdAt, new Date(s.from)),
      lt(usageRecords.createdAt, new Date(s.until)),
      sql`${usageRecords.agentId} is not null`,
      // As the usage views read them (`readUsageRows`): plans' rows and the agents' own calls.
      or(eq(usageRecords.billedTo, "plan"), eq(usageRecords.kind, "agent")),
      sql`${usageRecords.provider} <> ${WEB_USAGE_PROVIDER}`,
    );
  const [ctx, money, rows, [answers], [earlier]] = await Promise.all([
    loadUsageContext(db, orgId),
    canViewCost(db, userId, orgId),
    readUsageRows(db, orgId, new Date(span.from), { until: new Date(span.until) }),
    db
      .select({ n: sql<string>`count(distinct ${usageRecords.runId})` })
      .from(usageRecords)
      .where(counted(span)),
    db
      .select({
        n: sql<string>`coalesce(sum(${usageRecords.inputTokens}::bigint + ${usageRecords.outputTokens} + ${usageRecords.cacheReadTokens} + ${usageRecords.cacheWriteTokens}), 0)`,
      })
      .from(usageRecords)
      .where(counted(before)),
  ]);

  const total = sumOf();
  const kinds = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const models = new Map<string, Sum & { provider: string }>();
  const agentSums = new Map<string, Sum>();
  const perDay = new Map<string, Record<string, number>>();
  let billed = 0;
  for (const r of rows) {
    add(total, r);
    kinds.input += r.input;
    kinds.output += r.output;
    kinds.cacheRead += r.cacheRead;
    kinds.cacheWrite += r.cacheWrite;
    if (!r.plan) billed += r.costNano;
    const key = catalogModelOf(r.model) ?? r.model ?? r.kind;
    const model = models.get(key) ?? { ...sumOf(), provider: makerOf(key, r.kind) };
    add(model, r);
    models.set(key, model);
    const agent = agentSums.get(r.agentId) ?? sumOf();
    add(agent, r);
    agentSums.set(r.agentId, agent);
    const day = perDay.get(r.bucket) ?? {};
    day[key] = (day[key] ?? 0) + tokensOf(r);
    perDay.set(r.bucket, day);
  }
  const days: UsageOverview["days"] = [];
  for (let t = span.from; t < span.until; t += DAY) days.push({ date: dayOf(t), tokens: perDay.get(dayOf(t)) ?? {} });

  // Without `view_usage`, only the agents whose details the viewer sees, as the API's list (`orgPlanUsage`).
  const seen = money ? null : await agentIdsWithDetails(db, userId, orgId);
  const agentList = [...agentSums]
    .filter(([id]) => !seen || seen.has(id))
    .map(([agentId, s]) => ({
      agentId,
      // Archived agents too: their use still counts.
      name: ctx.agents.get(agentId)?.name ?? "",
      tokens: s.tokens,
      ...moneyOf(s, money),
    }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  const modelList = [...models]
    .map(([key, s]) => ({
      key,
      label: modelInfo(key)?.label ?? planModelById(key)?.label ?? null,
      provider: s.provider,
      tokens: s.tokens,
      ...moneyOf(s, money),
    }))
    .sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));

  // The accounts the agents think with now.
  const inUse = new Map<string, string[]>();
  for (const [id, a] of ctx.agents) {
    if (a.archived) continue;
    const key = currentAccountKey(ctx, id);
    if (key) inUse.set(key, [...(inUse.get(key) ?? []), id]);
  }
  // Every account the workspace has, as Uso's list by account has them: the ones no agent thinks with now too (their
  // limits still count for whoever moves an agent onto them), and those that thought in this period.
  const idle = new Set<string>();
  for (const { row } of ctx.accounts.values()) idle.add(sourceKeyOf(row.machineId, row.kind, row.id));
  for (const r of rows) if (r.machineId && r.plan) idle.add(r.key);
  for (const key of inUse.keys()) idle.delete(key);
  const usages = [...inUse.keys(), ...idle].map((k) => usageAccountOf(ctx, k, userId)?.usage ?? null);
  const hourly = await hourlyPlanRows(db, orgId, usages, now);
  const plans = planOutlooks(ctx, inUse, userId, hourly, now.getTime());
  const month = overviewSpan("month", now).span;
  const spent = await apiOutlook(
    db,
    orgId,
    ctx,
    money,
    async () =>
      period === "month"
        ? rows
        : await readUsageRows(db, orgId, new Date(month.from), { until: new Date(month.until) }),
    now,
  );
  // Each agent's spend only where the viewer sees it, as the API's list by agent (`orgPlanUsage`): the rest is "others".
  const shownParts = spent?.parts.filter((p) => !seen || seen.has(p.agentId)) ?? [];
  const api = spent && {
    ...spent,
    parts: shownParts,
    steps: namedSteps(spent.steps, new Set(shownParts.map((p) => p.agentId))),
  };
  const outlook = answerOf(
    plans.map((p) => p.outlook),
    api,
  );
  const fullest = (u: PlanUsage | null) => Math.max(0, ...(u?.windows.map((w) => w.usedPercent) ?? []));
  const parted = (key: string, usage: PlanUsage | null) =>
    usage ? planUsageForView(ctx, key, usage, hourly, now) : null;
  const accounts = [
    ...plans.map((p) => ({ account: p.found.info, usage: p.found.usage, agents: p.agents })),
    ...[...idle].flatMap((key) => {
      const found = usageAccountOf(ctx, key, userId);
      return found ? [{ account: found.info, usage: found.usage, agents: [] }] : [];
    }),
  ]
    .filter((a) => !(outlook?.kind === "plan" && outlook.account?.key === a.account.key))
    .sort(
      (a, b) =>
        Number(b.agents.length > 0) - Number(a.agents.length > 0) ||
        fullest(b.usage) - fullest(a.usage) ||
        a.account.key.localeCompare(b.account.key),
    )
    .map((a) => ({ ...a, usage: parted(a.account.key, a.usage) }));

  const beforeTokens = Number(earlier?.n ?? 0);
  return {
    period,
    from: dayOf(span.from),
    to: last,
    today: dayOf(Math.min(now.getTime(), span.until - 1)),
    money,
    days,
    tokens: total.tokens,
    kinds,
    responses: Number(answers?.n ?? 0),
    before: beforeTokens > 0 ? beforeTokens : null,
    ...(money ? { usd: total.nano === null ? null : nanoUsdToUsd(total.nano), billedUsd: nanoUsdToUsd(billed) } : {}),
    models: modelList,
    agents: agentList,
    outlook,
    accounts,
    api:
      api && outlook?.kind !== "api"
        ? {
            percent: api.used,
            ends: api.ends,
            full: api.full,
            agents: api.agents,
            parts: api.parts,
            ...(api.spentUsd !== undefined && api.budgetUsd !== undefined
              ? { spentUsd: api.spentUsd, budgetUsd: api.budgetUsd }
              : {}),
          }
        : null,
  };
}
