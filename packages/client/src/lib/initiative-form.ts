import { allZones } from "@agenteschat/ui/timezones";
import type { TFunction } from "i18next";
import { useState } from "react";
import { newClientId } from "../api/queries";
import {
  automaticCoverage,
  automaticSources,
  type Browsing,
  byKey,
  type Category,
  type Controller,
  categories,
  type Day,
  type DeviceStore,
  days,
  deliveryModes,
  type InitiativeAction,
  type InitiativeItem,
  type InitiativePanel,
  type InitiativeReply,
  initialPreferences,
  modes,
  nextOpen,
  notionPageId,
  type InitiativePreferences as Policy,
  panelPageSize,
  type Rating,
  ratings,
  removeLimits,
  restoreDefaults,
  type Source,
  sourceModes,
  sources,
  stampFor,
  thisDevice,
  useInitiatives,
  wallInstant,
  wallTime,
} from "./proactivity";
import { browserTimezone } from "./routines";
import { dayText } from "./team-week";

export type Option = { value: string; label: string };
export type Action = { label: string; run: () => void; danger?: boolean; disabled?: boolean; primary?: boolean };
type Common = { key: string; label: string; note?: string; disabled?: boolean };
export type Field = Common &
  (
    | { kind: "toggle"; value: boolean; change: (b: boolean) => void }
    | { kind: "select"; value: string; options: Option[]; change: (v: string) => void }
    | { kind: "text"; value: string; change: (v: string) => void; format?: "time" | "number" | "long" | "date" }
    | { kind: "actions"; actions: Action[] }
    | { kind: "read"; value?: string }
    | { kind: "draft"; text: string; destination: () => Promise<{ room: string; user: string } | null> }
  );
export type Group = { key: string; title: string; rows: Field[]; note?: string };
export const panels = ["overview", "coverage", "timing", "limits", "watch", "history"] as const;
export type Panel = (typeof panels)[number];
type Translate = (key: string, vars?: Record<string, string | number>) => string;
const details =
  (t: TFunction): Translate =>
  (k, v) =>
    (t as unknown as Translate)(`proactivity.${k}`, v);
const num = (v: string) => (/^\d+$/.test(v) ? Number(v) : Number.NaN);
const fromNow = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
const selected = (items: string[], item: string, on: boolean) =>
  on ? [...new Set([...items, item])] : items.filter((i) => i !== item);
const options = <T extends string>(ids: readonly T[], label: (s: T) => string) =>
  ids.map((value) => ({ value, label: label(value) }));
const sections = (name: string, rows: Field[], note?: string, key = rows[0]?.key ?? name): Group => ({
  key,
  title: name,
  rows,
  note,
});
const read = (key: string, label: string, value?: string, note?: string): Field => ({
  key,
  label,
  note,
  value,
  kind: "read",
});
const action = (label: string, run: () => void, disabled = false, danger = false, primary = false): Action => ({
  label,
  run,
  disabled,
  danger,
  primary,
});
const actions = (key: string, items: Action[], note?: string): Field => ({
  kind: "actions",
  key,
  label: "",
  actions: items,
  note,
});
const text = (
  key: string,
  label: string,
  value: string,
  change: (v: string) => void,
  format?: "time" | "number" | "long" | "date",
  note?: string,
): Field => ({ kind: "text", key, label, value, change, format, note });
const toggle = (
  key: string,
  label: string,
  value: boolean,
  change: (b: boolean) => void,
  note?: string,
  disabled = false,
): Field => ({ kind: "toggle", key, label, value, change, note, disabled });
const pick = <T extends string>(
  key: string,
  label: string,
  value: T,
  choices: Option[],
  change: (v: T) => void,
  note?: string,
): Field => ({ kind: "select", key, label, value, options: choices, change: (v) => change(v as T), note });
const numeric = (key: string, label: string, value: number, change: (n: number) => void, note?: string) =>
  text(key, label, Number.isNaN(value) ? "" : String(value), (v) => change(num(v)), "number", note);

type Environment = {
  c: Controller;
  p: Policy;
  data: InitiativePanel;
  w: Translate;
  locale: string;
  patch: (patch: Partial<Policy>) => void;
  time: (s: string | null) => string;
  store: DeviceStore;
};
const limit = (w: Translate, id: string, value: number | null, change: (v: number | null) => void, initial: number) => [
  toggle(id, w(id), value !== null, (on) => change(on ? initial : null), value === null ? w("unlimited") : undefined),
  ...(value === null ? [] : [numeric(`${id}Value`, w("maximum"), value, change)]),
];
const futureField = (e: Environment, key: "pauseUntil" | "silentUntil"): Field[] => {
  const { p, patch, w } = e,
    old = p[key];
  const on = old !== null && (!old.endsWith("Z") || !Number.isFinite(Date.parse(old)) || Date.parse(old) > Date.now());
  const set = (value: string | null) => patch({ [key]: value });
  const rows = [toggle(key, w(key), on, (b) => set(b ? fromNow(1) : null), w(`${key}Help`))];
  if (on)
    rows.push(
      text(
        `${key}At`,
        w("until"),
        wallTime(old, p.zone),
        (v) => set(wallInstant(v, p.zone) ?? v),
        "date",
        w("dateFormat", { zone: p.zone }),
      ),
      actions(
        `${key}Quick`,
        [1, 24, 168].map((h) => action(w(`hours${h}`), () => set(fromNow(h)))),
      ),
    );
  return rows;
};
const learns = (s: Source) => s === "memory" || s === "conversation" || s === "agents";
function coverageShortcut(e: Environment): Field[] {
  const { data, p, w, patch } = e;
  if (!data.connections) return [];
  const all = automaticSources.every((s) => p.sources[s].mode !== "off" || (!data.learningEnabled && learns(s)));
  if (all && (!data.learningEnabled || p.currentMemory)) return [];
  return [
    actions("useAll", [action(w("useAll"), () => patch(automaticCoverage(p, data.learningEnabled)))], w("allHelp")),
  ];
}

function overview(e: Environment, go: (tab: Panel) => void) {
  const { p, c, data, patch, w, time } = e;
  const enabled = sources.filter((s) => p.sources[s].mode !== "off" && (s !== "mail" || data.nativeMail !== false));
  const uniform = days.every((d) => JSON.stringify(p.windows[d]) === JSON.stringify(p.windows.sun));
  const band = p.windows.sun;
  const quietSummary =
    uniform && band
      ? w("dailyRange", { range: band.allDay ? w("allDay") : `${band.from} – ${band.to}`, zone: p.zone })
      : w("quietHint", { zone: p.zone });
  const extra = [
    p.weekly !== null ? `${w("weekly")} · ${p.weekly}` : "",
    p.intervalHours ? `${w("interval")} · ${p.intervalHours}` : "",
    ...categories.flatMap((c) =>
      p.categories[c].max !== null || p.categories[c].muted
        ? [`${w(`categories.${c}`)} · ${p.categories[c].muted ? w("muteCategory") : p.categories[c].max}`]
        : [],
    ),
  ].filter(Boolean);
  const open = c.valid ? nextOpen(p, new Date()) : null;
  const rows = [
    pick(
      "mode",
      w("mode"),
      p.mode,
      options(modes, (id) => w(`modes.${id}`)),
      (mode) => patch({ mode }),
      `${w(`modeHelp.${p.mode}`)} ${w("separate")}`,
    ),
    ...(data.hasPrevious && data.preferences.mode === "off" && p.mode !== "off"
      ? [toggle("resume", w("resume"), c.resume, c.setResume, w("resumeHelp"))]
      : []),
    actions(
      "sources",
      [action(w("chooseSources"), () => go("coverage"))],
      p.sources.tools.mode !== "off" && p.ai
        ? w("allHelp")
        : enabled.length
          ? enabled.map((s) => w(`sources.${s}`)).join(" · ")
          : w("noSource"),
    ),
    ...coverageShortcut(e),
    pick(
      "delivery",
      w("delivery"),
      p.delivery,
      options(deliveryModes, (id) => w(`deliveries.${id}`)),
      (delivery) => patch({ delivery }),
      p.delivery === "digest" && !data.digestEnabled ? w("digestOff") : w("deliveryHelp"),
    ),
    ...limit(w, "daily", p.daily, (daily) => patch({ daily }), 2),
    actions("limits", [action(w("limits"), () => go("limits"))], extra.join("\n") || w("limitHelp")),
    toggle(
      "quiet",
      w("quiet"),
      p.quiet,
      (quiet) => patch({ quiet }),
      p.quiet ? quietSummary : w("quietHint", { zone: p.zone }),
    ),
    ...(p.quiet ? [actions("timing", [action(w("adjustTime"), () => go("timing"))])] : []),
  ];
  const preview = open ? time(open.toISOString()) : w("noWindow");
  const tally = (n: number, max: number | null) => (max === null ? String(n) : w("used", { used: n, max }));
  const usage = [
    read("today", w("today"), tally(data.usedToday, p.daily), w("weekCount", { qty: tally(data.usedWeek, p.weekly) })),
    read("next", w("nextWindow"), preview, w("notScheduled")),
    read("check", w("nextCheck"), data.reviewing ? w("checking") : time(data.nextCheck) || w("modes.off")),
  ];
  return [
    sections(w("how"), rows, w("intro")),
    sections(w("pause"), [...futureField(e, "silentUntil"), ...futureField(e, "pauseUntil")]),
    sections(w("status"), usage, w("afterSave")),
  ];
}

function timing(e: Environment, day: Day, setDay: (day: Day) => void) {
  const { w, store, p, patch, locale, data, time } = e;
  const device = store.read(),
    here = browserTimezone();
  const sameDevice = p.followDevice && !!p.device && p.device === device;
  const zoneRows: Field[] = [
    toggle(
      "followDevice",
      w("followDevice"),
      sameDevice,
      (on) => {
        const id = on ? thisDevice(store) : null;
        if (on && (!id || !here)) return;
        patch({ followDevice: on, device: id, zone: on && here ? here : p.zone });
      },
      p.followDevice && !sameDevice
        ? w("otherDevice")
        : data.deviceSeenAt
          ? w("deviceSeen", { time: time(data.deviceSeenAt) })
          : w("deviceHelp"),
      !here,
    ),
    pick(
      "zone",
      w("zone"),
      p.zone,
      options([...new Set([p.zone, "UTC", ...allZones()])], (v) => v),
      (zone) => patch({ zone, device: null, followDevice: false }),
      w("fixed"),
    ),
  ];
  const current = p.windows[day];
  const suggested = initialPreferences().windows[day];
  const change = (window: typeof current) => patch({ windows: { ...p.windows, [day]: window } });
  const apply = (group: "all" | "weekdays" | "weekend") =>
    patch({
      windows: byKey(days, (d) =>
        group === "all" || (group === "weekend") === (d === "sun" || d === "sat") ? current : p.windows[d],
      ),
    });
  const describe = (d: Day) => {
    const v = p.windows[d];
    return `${dayText(locale, days.indexOf(d))} · ${!v ? w("modes.off") : v.allDay ? w("allDay") : `${v.from} / ${v.to}`}`;
  };
  const rows: Field[] = [toggle("quiet", w("quiet"), p.quiet, (quiet) => patch({ quiet }))];
  if (p.quiet) {
    rows.push(
      pick("weekday", w("weekday"), day, options(days, describe), setDay),
      toggle("enabled", w("quietDay"), !!current, (on) => change(on ? suggested : null)),
    );
    if (current) {
      rows.push(toggle("allDay", w("allDay"), current.allDay, (allDay) => change({ ...current, allDay })));
      if (!current.allDay)
        rows.push(
          text("from", w("from"), current.from, (from) => change({ ...current, from }), "time"),
          text("to", w("to"), current.to, (to) => change({ ...current, to }), "time", w("crossMidnight")),
        );
    }
    rows.push(
      actions(
        "apply",
        (["all", "weekdays", "weekend"] as const).map((k) => action(w(k), () => apply(k))),
        w("apply"),
      ),
    );
  }
  return [sections(w("zone"), zoneRows), sections(w("quiet"), rows, w("quietPreview"))];
}
function limits(e: Environment, category: Category, setCategory: (value: Category) => void) {
  const { p, c, patch, w, data } = e;
  const current = p.categories[category];
  const change = (v: Partial<typeof current>) =>
    patch({ categories: { ...p.categories, [category]: { ...current, ...v } } });
  const rows = [
    ...limit(w, "daily", p.daily, (daily) => patch({ daily }), 2),
    ...limit(w, "weekly", p.weekly, (weekly) => patch({ weekly }), 7),
    numeric("interval", w("interval"), p.intervalHours, (intervalHours) => patch({ intervalHours }), w("intervalHelp")),
    actions("reset", [
      action(w("removeLimits"), () => c.update(removeLimits(p))),
      action(w("defaults"), () => c.update(restoreDefaults(p))),
    ]),
  ];
  const specific = [
    pick(
      "category",
      w("category"),
      category,
      options(categories, (k) => w(`categories.${k}`)),
      setCategory,
    ),
    toggle("mute", w("muteCategory"), current.muted, (muted) => change({ muted })),
    ...limit(w, "categoryLimit", current.max, (max) => change({ max }), 1),
    toggle("allowQuiet", w("allowQuiet"), current.allowQuiet, (allowQuiet) => change({ allowQuiet }), w("urgentOnly")),
    toggle("allowQuota", w("allowQuota"), current.allowQuota, (allowQuota) => change({ allowQuota }), w("urgentOnly")),
  ];
  const models = data.analysisModels ?? [];
  const chosen = models.find((m) => m.id === p.analysisModel && m.binding === p.analysisBinding);
  const changed = p.ai && (data.analysisModels ? !chosen : p.analysisBinding !== data.binding);
  const name = chosen ? `${chosen.provider} · ${chosen.label}` : (data.model ?? "");
  const ai = [
    ...(data.chatModel ? [read("chatModel", w("chatModel"), data.chatModel)] : []),
    toggle(
      "ai",
      w("ai"),
      p.ai,
      (ai) =>
        patch({
          ai,
          analysisModel: ai ? data.model : null,
          analysisBinding: ai ? data.binding : null,
          aiUnlimited: false,
        }),
      changed ? w("changedModel") : data.hasAi ? w("aiHelp", { model: name }) : w("noAi"),
      !p.ai && !data.hasAi,
    ),
    ...(p.ai && models.length
      ? [
          pick(
            "analysisModel",
            w("analysisModel"),
            chosen?.binding ?? "",
            models.map((m) => ({ value: m.binding, label: `${m.provider} · ${m.label}` })),
            (binding: string) => {
              const m = models.find((o) => o.binding === binding);
              if (m) patch({ analysisBinding: m.binding, analysisModel: m.id });
            },
            chosen && chosen.pricing !== "known" ? w("uncertainPrice") : undefined,
          ),
        ]
      : []),
    ...(p.ai && data.analysisModels
      ? [
          toggle(
            "aiUnlimited",
            w("aiUnlimited"),
            p.aiUnlimited,
            (aiUnlimited) =>
              patch({
                aiUnlimited,
                dailyCents:
                  Number.isInteger(p.dailyCents) && p.dailyCents >= 0 && p.dailyCents <= 100000 ? p.dailyCents : 0,
              }),
            p.aiUnlimited ? w("uncappedHelp") : undefined,
          ),
        ]
      : []),
    ...(p.ai && !p.aiUnlimited
      ? [numeric("cents", w("cents"), p.dailyCents, (dailyCents) => patch({ dailyCents }), w("budgetHint"))]
      : []),
    read(
      "cost",
      w("cost"),
      new Intl.NumberFormat(e.locale, { style: "currency", currency: "USD", maximumFractionDigits: 5 }).format(
        data.costNanoUsd / 1e9,
      ),
    ),
  ];
  return [
    sections(w("limits"), rows, w("limitHelp")),
    sections(w("category"), specific, w("urgentHelp")),
    sections(w("reviews"), [
      pick(
        "reviews",
        w("reviews"),
        p.reviews,
        options(["off", "daily", "weekly", "both"], (k) => w(`review.${k}`)),
        (reviews) => patch({ reviews }),
        w("reviewHelp"),
      ),
      numeric("lead", w("lead"), p.leadMinutes, (leadMinutes) => patch({ leadMinutes }), w("leadHelp")),
      numeric(
        "tolerance",
        w("tolerance"),
        p.toleranceMinutes,
        (toleranceMinutes) => patch({ toleranceMinutes }),
        w("toleranceHelp"),
      ),
    ]),
    sections(w("ai"), ai, w("apiUsage")),
  ];
}

function pages(w: Translate, offset: number, more: boolean, move: (offset: number) => void): Field[] {
  return offset || more
    ? [
        actions("paginate", [
          action(w("back"), () => move(Math.max(0, offset - panelPageSize)), !offset),
          action(w("next"), () => move(offset + panelPageSize), !more),
        ]),
      ]
    : [];
}
/** The default page shows everything together. Browsing one source is only for advanced exceptions. */
function coverage(
  e: Environment,
  browse: Browsing,
  move: (v: Browsing) => void,
  accounts: string | undefined,
  expand: (id?: string) => void,
) {
  const { p, w, data, patch, time } = e;
  if (browse.source)
    return [
      sections(w("coverage"), [actions("all", [action(w("showAll"), () => move({}))])]),
      ...advancedCoverage(e, browse.source, browse, move),
    ];
  const sourceSwitch = (s: Source) => {
    const rule = p.sources[s];
    const blocked = learns(s) && !data.learningEnabled;
    const status = data.overview.find((v) => v.source === s);
    const note = blocked
      ? w("learnOff")
      : s === "tools"
        ? w("about.tools")
        : s === "agents"
          ? w("about.agents")
          : status && status.status !== "off"
            ? w(`health.${status.status}`)
            : undefined;
    return toggle(
      `source-${s}`,
      w(`sources.${s}`),
      rule.mode !== "off",
      (on) => {
        const old = data.preferences.sources[s].mode;
        const mode = on ? (old === "off" ? "auto" : old) : "off";
        patch({ sources: { ...p.sources, [s]: { ...rule, mode } } });
      },
      note,
      blocked && rule.mode === "off",
    );
  };
  const tools = p.sources.tools;
  const active = tools.mode !== "off";
  const change = (id: string, on: boolean, account = false) => {
    const include = account
      ? tools.include
      : selected(tools.include, id, on && (tools.mode === "selected" || tools.include.length > 0));
    // Removing the last entry from an allowlist must not turn it into "all other connections".
    const mode = tools.include.length && !include.length ? "selected" : tools.mode;
    patch({ sources: { ...p.sources, tools: { ...tools, mode, include, exclude: selected(tools.exclude, id, !on) } } });
  };
  const connections: Field[] = [sourceSwitch("tools")];
  if (active) {
    if (!p.ai || (!p.aiUnlimited && !p.dailyCents)) connections.push(read("requiresAi", w("needsAnalysis")));
    for (const item of data.connections ?? []) {
      const enabled =
        !tools.exclude.includes(item.id) &&
        (tools.include.length ? tools.include.includes(item.id) : tools.mode !== "selected");
      const status = item.state === "off" && enabled ? "waiting" : item.state;
      const services = [
        ...new Set(item.accounts.flatMap((a) => (a.service && !tools.exclude.includes(a.id) ? [a.service] : []))),
      ].map((name) => {
        const group = item.accounts.filter((a) => a.service === name && !tools.exclude.includes(a.id));
        return `${name} (${group.filter((a) => a.read).length}/${group.length})`;
      });
      const note =
        enabled && p.mode !== "off"
          ? [
              w(`health.${status}`),
              ...services,
              item.reads ? w("lookups", { qty: item.reads }) : "",
              time(item.checkedAt),
            ]
              .filter(Boolean)
              .join(" · ")
          : undefined;
      connections.push(toggle(`connector-${item.id}`, item.label, enabled, (on) => change(item.id, on), note));
      if (enabled && item.accounts.length) {
        const open = accounts === item.id;
        connections.push(
          actions(`accounts-${item.id}`, [
            action(open ? w("hide") : w("accounts", { qty: item.accounts.length }), () =>
              expand(open ? undefined : item.id),
            ),
          ]),
        );
        if (open)
          for (const a of item.accounts) {
            connections.push(
              toggle(
                `account-${a.id}`,
                a.label,
                !tools.exclude.includes(a.id),
                (on) => change(a.id, on, true),
                tools.exclude.includes(a.id)
                  ? w("health.off")
                  : a.error
                    ? w(a.read ? "health.limited" : "health.error")
                    : w(a.read ? "health.ready" : "health.waiting"),
              ),
            );
          }
      }
    }
  }
  const local = automaticSources
    .filter((s) => s !== "tools" && (s !== "mail" || data.nativeMail !== false))
    .map(sourceSwitch);
  return [
    sections(w("coverage"), [...coverageShortcut(e), ...connections], w("scopeHelp")),
    sections(w("internal"), local),
    sections(w("advanced"), [actions("advanced", [action(w("adjustSource"), () => move({ source: "calendar" }))])]),
  ];
}
function advancedCoverage(e: Environment, source: Source, browse: Browsing, move: (v: Browsing) => void) {
  const { p, data, w, patch, time } = e;
  const r = p.sources[source],
    stats = data.overview.find((o) => o.source === source);
  if (!stats) return [];
  const choose = (value: Source) => move({ source: value, scopeOffset: 0 });
  const change = (v: Partial<typeof r>) => patch({ sources: { ...p.sources, [source]: { ...r, ...v } } });
  const name = (s: Source) => w(`sources.${s}`);
  const learnBlocked = learns(source) && !data.learningEnabled;
  const account =
    (source === "mail" && !(r.mode === "auto" && p.sources.tools.mode === "auto" && !r.include.length)) ||
    source === "connected" ||
    source === "notion";
  const modeChoices = learnBlocked ? ["off" as const] : sourceModes;
  const choices = options(
    sources.filter((s) => data.overview.some((o) => o.source === s)),
    (s) => `${name(s)} · ${w(`health.${data.overview.find((o) => o.source === s)?.status ?? "waiting"}`)}`,
  );
  const metrics = stats.checkedAt ? w("lastRead", { at: time(stats.checkedAt), qty: stats.count }) : w("notRead");
  const rows: Field[] = [
    pick("source", w("source"), source, choices, choose, w(`about.${source}`)),
    pick(
      "mode",
      w("tracking"),
      r.mode,
      options(modeChoices, (id) => w(`permissions.${id}`)),
      (mode) => change({ mode }),
      learnBlocked ? w("learnOff") : w("permissionsHelp"),
    ),
    read(
      "last",
      w(`health.${stats.status}`),
      metrics,
      stats.nextAt
        ? w("sourceNext", { at: time(stats.nextAt), until: time(stats.validUntil) || w("notRead") })
        : undefined,
    ),
  ];
  if (r.mode === "off") return [sections(w("coverage"), rows, w("scopeHelp"))];
  if (stats.attempts)
    rows.push(read("attempts", w("checks"), w("checksCount", { total: stats.attempts, failed: stats.failures ?? 0 })));
  const selectedRows: Field[] = [];
  if (source === "web") {
    selectedRows.push(
      toggle("research", w("research"), r.research, (research) => change({ research }), w("researchHelp")),
      text(
        "urls",
        w("urls"),
        p.pages.join("\n"),
        (value) => patch({ pages: value ? value.split("\n") : [] }),
        "long",
        w("urlHelp"),
      ),
    );
  }
  if (source === "notion") {
    selectedRows.push(
      text(
        "notionPages",
        w("notionPages"),
        p.notionPages.join("\n"),
        (value) =>
          patch({
            notionPages: value ? value.split("\n").map((line) => notionPageId(line) ?? line) : [],
          }),
        "long",
        w("notionHelp"),
      ),
    );
  }
  if (!data.options.length && source !== "web")
    selectedRows.push(read("empty", w(account ? "missingAccount" : "noOptions")));
  for (const opt of data.options) {
    const v = r.exclude.includes(opt.id) ? "exclude" : r.include.includes(opt.id) ? "include" : "default";
    selectedRows.push(
      pick(
        `scope${opt.id}`,
        opt.group && source !== "agents"
          ? w(source === "tasks" ? "project" : "folder", { name: opt.label })
          : opt.label,
        v,
        options(["default", "include", "exclude"], (k) =>
          w(k === "default" && (account || r.mode === "selected") ? "unselected" : k),
        ),
        (value) =>
          change({
            include:
              source === "notion" && value === "include" ? [opt.id] : selected(r.include, opt.id, value === "include"),
            exclude: selected(r.exclude, opt.id, value === "exclude"),
          }),
      ),
    );
  }
  selectedRows.push(
    ...pages(w, browse.scopeOffset ?? 0, data.scopeMore, (scopeOffset) => move({ source, scopeOffset })),
  );
  if (r.include.length || r.exclude.length)
    selectedRows.push(actions("clear", [action(w("clearScope"), () => change({ include: [], exclude: [] }))]));
  const policy: Field[] = [
    pick(
      "delivery",
      w("delivery"),
      r.delivery ?? "inherit",
      options(["inherit", ...deliveryModes], (k) => w(`deliveries.${k}`)),
      (delivery) => change({ delivery: delivery === "inherit" ? null : delivery }),
      r.delivery === "digest" && !data.digestEnabled ? w("digestOff") : undefined,
    ),
    toggle("prepare", w("prepare"), r.prepare, (prepare) => change({ prepare }), w("prepareHelp")),
    toggle("consult", w("consult"), r.consult, (consult) => change({ consult }), w("consultHelp")),
  ];
  if (source === "memory")
    policy.push(
      toggle("currentMemory", w("currentMemory"), p.currentMemory, (currentMemory) => patch({ currentMemory })),
    );
  if (
    !["calendar", "connected", "web", "notion", "documents"].includes(source) &&
    !(source === "memory" && p.currentMemory)
  )
    policy.push(
      numeric("history", w("lookback"), r.lookbackDays, (lookbackDays) => change({ lookbackDays }), w("lookbackHelp")),
    );
  return [
    sections(w("coverage"), rows, w("scopeHelp")),
    sections(
      w("choose"),
      selectedRows,
      account ? w("accountHelp") : w("selectionHelp", { include: r.include.length, exclude: r.exclude.length }),
    ),
    sections(name(source), policy),
  ];
}

type Entry = {
  title: string;
  until: string;
  condition: string;
  expectedAt: string;
  travel: number;
  margin: number;
  ref: string;
  requestId: string;
};
const emptyEntry = (): Entry => ({
  title: "",
  until: "",
  condition: "",
  expectedAt: "",
  travel: 0,
  margin: 0,
  ref: "",
  requestId: newClientId(),
});
function addForm(
  e: Environment,
  form: Entry,
  set: (entry: Entry) => void,
  browse: Browsing,
  move: (b: Browsing) => void,
) {
  const { c, data, p, w } = e;
  const source = browse.source;
  const choices = sources.filter(
    (s) => p.sources[s].mode !== "off" && !["tools", "mail", "web", "connected", "notion"].includes(s),
  );
  const setForm = (v: Partial<Entry>) => set({ ...form, ...v });
  const when = wallInstant(form.until, p.zone),
    expectedAt = wallInstant(form.expectedAt, p.zone);
  const dateNote = w("dateFormat", { zone: p.zone });
  const rows = [
    text("title", w("topic"), form.title, (title) => setForm({ title })),
    text("condition", w("condition"), form.condition, (condition) => setForm({ condition }), "long"),
    text("until", w("until"), form.until, (until) => setForm({ until }), "date", dateNote),
    pick(
      "source",
      w("bind"),
      source ?? "",
      [{ value: "", label: w("noLink") }, ...options(choices, (s) => w(`sources.${s}`))],
      (v) => {
        setForm({ ref: "", expectedAt: "", travel: 0, margin: 0 });
        move({ source: v || undefined, scopeOffset: 0, link: "1" });
      },
      w("bindingHelp"),
    ),
  ];
  if (source) {
    rows.push(
      pick(
        "ref",
        w("bindItem"),
        form.ref,
        [
          { value: "", label: w("choose") },
          ...data.options.map((o) => ({ label: o.slot ? `${o.label} · ${e.time(o.slot)}` : o.label, value: o.id })),
        ],
        (ref) => {
          const event = data.options.find((o) => o.id === ref);
          setForm({
            ref,
            travel: 0,
            margin: 0,
            ...(source === "calendar" && event?.slot && !form.until ? { until: wallTime(event.slot, p.zone) } : {}),
          });
        },
      ),
    );
    rows.push(
      ...pages(w, browse.scopeOffset ?? 0, data.scopeMore, (scopeOffset) => move({ source, scopeOffset, link: "1" })),
    );
  }
  if (source === "routines")
    rows.push(
      text("expected", w("expected"), form.expectedAt, (expectedAt) => setForm({ expectedAt }), "date", dateNote),
    );
  const option = data.options.find((o) => o.id === form.ref);
  const slot = option?.slot;
  const timed = source === "calendar" && option?.version && slot;
  const trip = form.travel !== 0;
  if (timed) {
    rows.push(
      toggle("travel", w("travel"), trip, (on) => setForm({ travel: on ? Number.NaN : 0, margin: 0 }), w("travelHelp")),
    );
    if (trip)
      rows.push(
        numeric("travelMinutes", w("minutes"), form.travel, (travel) => setForm({ travel })),
        numeric("margin", w("margin"), form.margin, (margin) => setForm({ margin })),
      );
  }
  const departure = slot ? Date.parse(slot) - (form.travel + form.margin) * 60_000 : 0;
  const validTrip = !!(
    timed &&
    form.travel > 0 &&
    form.travel <= 1440 &&
    form.margin >= 0 &&
    form.margin <= 1440 &&
    departure > Date.now()
  );
  if (trip && validTrip)
    rows.push(
      read(
        "leave",
        w("nextStep"),
        w("facts.leaveBy", { time: `${e.time(new Date(departure).toISOString())} · ${p.zone}` }),
      ),
    );
  if (trip && !validTrip) rows.push(read("leave", w("invalid")));
  const ready =
    (!trip || validTrip) &&
    !!when &&
    Date.parse(when) > Date.now() &&
    !!form.title.trim() &&
    !!form.condition.trim() &&
    (!source || !!form.ref) &&
    (source !== "routines" ||
      (!!expectedAt && !!slot && expectedAt >= slot && Date.parse(expectedAt) > Date.now() && expectedAt < when));
  rows.push(
    actions("save", [
      action(
        w("track"),
        () => {
          if (!when) return;
          c.save.mutate(
            {
              op: "add",
              requestId: form.requestId,
              revision: data.revision,
              title: form.title,
              condition: form.condition,
              until: when,
              ...(source ? { source, ref: form.ref } : {}),
              ...(trip && validTrip && option?.version
                ? { travel: { minutes: form.travel, margin: form.margin, version: option.version } }
                : {}),
              ...(source === "routines" && expectedAt ? { expectedAt } : {}),
            },
            {
              onSuccess: () => {
                set(emptyEntry());
                move({});
              },
            },
          );
        },
        !ready || c.dirty,
        false,
        true,
      ),
    ]),
  );
  return sections(w("add"), rows, w("manualHelp"));
}

type OpenItem = {
  id: string;
  edit?: "later" | "correct" | "remove" | "remind" | "consult";
  value?: string;
  target?: string;
  goal?: string;
  preview?: InitiativeReply["preview"];
};
type Operation = Exclude<
  Extract<InitiativeAction, { id: string }>["op"],
  "bind" | "previewReminder" | "confirmReminder" | "rate"
>;
function itemGroup(
  e: Environment,
  i: InitiativeItem,
  open: OpenItem | undefined,
  show: (i?: OpenItem) => void,
  browse: Browsing,
  move: (b: Browsing) => void,
) {
  const { c, w, time, p } = e;
  const expanded = open?.id === i.id;
  const rows = [read("fact", w(`states.${i.state}`), i.fact, w(`reasons.${i.reason}`))];
  if (!expanded) rows.push(actions("why", [action(w("why"), () => show({ id: i.id }))]));
  else {
    const op = (op: Operation, extra: { until?: string; title?: string } = {}) =>
      c.save.mutate({ op, id: i.id, revision: i.revision, ...extra }, { onSuccess: () => show() });
    const edit = (edit: OpenItem["edit"], value = "") => show({ id: i.id, edit, value });
    rows.push(
      read("why", w("why"), i.why, w("confidence", { qty: i.confidence })),
      read("next", w("nextStep"), i.next, i.condition || undefined),
      read("until", w("until"), time(i.until), i.reviewAt ? w("reviewAt", { time: time(i.reviewAt) }) : undefined),
    );
    for (const [n, r] of i.references.entries()) {
      rows.push(read(`ref${n}`, w(`sources.${r.source}`), r.label || time(r.at), r.label ? time(r.at) : undefined));
    }
    if (i.prepared) rows.push(read("draft", w("prepared"), i.prepared, w("draftHelp")));
    if (i.canConsult && open.edit === "consult") {
      const target = e.data.consultants.find((t) => t.key === open.target);
      const plain = (s: string) => s.trim().slice(0, 280).replaceAll("@", "＠").replace(/\s+/g, " ");
      const question = plain(open.value ?? ""),
        goal = plain(open.goal ?? "");
      const params = {
        name: target ? `${plain(target.name)} (${target.handle})` : "",
        question,
        goal,
        time: `${time(i.until)} · ${p.zone}`,
      };
      const body = w(target ? "facts.consultRequest" : "facts.reviewRequest", params);
      rows.push(
        pick(
          "who",
          w("consultant"),
          open.target ?? "",
          [
            { value: "", label: w("myAssistant") },
            ...e.data.consultants.map((a) => ({ value: a.key, label: `${a.name} · ${a.handle}` })),
          ],
          (target) => show({ ...open, target }),
        ),
        text(
          "request",
          w("objective"),
          open.value ?? "",
          (value) => show({ ...open, value: value.slice(0, 280) }),
          "long",
          w("consultNote"),
        ),
        text("goal", w("criterion"), open.goal ?? "", (goal) => show({ ...open, goal: goal.slice(0, 280) }), "long"),
      );
      if (question && goal && (!open.target || target))
        rows.push(read("requestPreview", w("prepared"), body), {
          kind: "draft",
          key: "consult",
          label: w("reviewDraft"),
          text: body,
          note: w("askHelp"),
          disabled: c.dirty,
          destination: () => c.destination(i.id, i.revision, target?.key),
        });
      rows.push(actions("cancel", [action(w("cancel"), () => show({ id: i.id }))]));
    }
    if (i.reminderAt) rows.push(read("scheduled", w("remindDone"), time(i.reminderAt), w("remindNotice")));
    if (open.edit === "remind" && i.canRemind) {
      const v = open.value ?? "",
        at = wallInstant(v, p.zone);
      const preview = open.preview;
      const cancel = action(w("cancel"), () => show({ id: i.id }));
      if (preview) {
        rows.push(
          read("review", w("remindPreview"), preview.text, w("remindNotice")),
          read(
            "time",
            w("remindWhen"),
            `${time(preview.at)} · ${preview.zone}`,
            w("remindCost", { time: time(preview.expires) }),
          ),
          actions("send", [
            cancel,
            action(
              w("confirmRemind"),
              () => {
                const { id, revision, at, token, expires } = preview;
                c.save.mutate(
                  { op: "confirmReminder", id, revision, at, token, expires },
                  { onSuccess: () => show({ id }) },
                );
              },
              c.dirty || preview.revision !== i.revision || Date.parse(preview.expires) <= Date.now(),
              false,
              true,
            ),
          ]),
        );
      } else
        rows.push(
          text(
            "remindAt",
            w("remindWhen"),
            v,
            (value) => show({ ...open, value }),
            "date",
            w("dateFormat", { zone: p.zone }),
          ),
          actions(
            "preview",
            [
              cancel,
              action(
                w("remindPreview"),
                () => {
                  if (!at) return;
                  c.save.mutate(
                    { op: "previewReminder", id: i.id, revision: i.revision, at },
                    { onSuccess: ({ preview }) => show({ ...open, preview }) },
                  );
                },
                c.dirty || !at || Date.parse(at) <= Date.now() || Date.parse(at) >= Date.parse(i.until),
                false,
                true,
              ),
            ],
            w("remindNotice"),
          ),
        );
    } else if (open.edit && open.edit !== "remind" && open.edit !== "consult") {
      const v = open.value ?? "";
      const next = wallInstant(v, p.zone);
      if (open.edit !== "remove")
        rows.push(
          text(
            "input",
            w(open.edit),
            v,
            (value) => show({ ...open, value }),
            open.edit === "later" ? "date" : undefined,
            open.edit === "later" ? w("dateFormat", { zone: p.zone }) : undefined,
          ),
        );
      const valid =
        open.edit === "later"
          ? !!next && Date.parse(next) > Date.now() && Date.parse(next) < Date.parse(i.until)
          : open.edit === "correct"
            ? !!v.trim()
            : true;
      rows.push(
        actions(
          "edit",
          [
            action(w("cancel"), () => show({ id: i.id })),
            action(
              w("confirm"),
              () => {
                if (open.edit === "remove") op("remove");
                else if (open.edit === "later" && next) op("later", { until: next });
                else if (open.edit === "correct") op("correct", { title: v });
              },
              !valid || c.dirty,
              open.edit === "remove",
            ),
          ],
          open.edit === "remove" ? w("removeHelp") : undefined,
        ),
      );
    } else {
      const list: Action[] = [];
      if (i.state === "proposed" && i.requiresLink) {
        const choices = (["calendar", "tasks", "documents"] as const).filter((s) => p.sources[s].mode !== "off");
        const source = choices.find((s) => s === browse.source);
        const change = (source?: Source, scopeOffset = 0) => {
          show({ id: i.id });
          move({ ...browse, link: "1", source, scopeOffset });
        };
        if (!choices.length) rows.push(read("link", w("linkNeed")));
        else
          rows.push(
            pick(
              "orig",
              w("bind"),
              source ?? "",
              [{ value: "", label: w("choose") }, ...options(choices, (s) => w(`sources.${s}`))],
              (v) => change(v || undefined),
              w("linkHelp"),
            ),
          );
        if (source) {
          const ref = open.value ?? "";
          rows.push(
            pick(
              "ref",
              w("bindItem"),
              ref,
              [{ value: "", label: w("choose") }, ...e.data.options.map((o) => ({ label: o.label, value: o.id }))],
              (value) => show({ ...open, value }),
            ),
          );
          rows.push(...pages(w, browse.scopeOffset ?? 0, e.data.scopeMore, (offset) => change(source, offset)));
          list.push(
            action(
              w("linkAction"),
              () =>
                c.save.mutate(
                  { op: "bind", source, ref, id: i.id, revision: i.revision },
                  {
                    onSuccess: () => {
                      show();
                      move({});
                    },
                  },
                ),
              c.dirty || !ref,
              false,
              true,
            ),
          );
        }
      } else if (i.state === "proposed") list.push(action(w("accept"), () => op("accept"), c.dirty, false, true));
      if (i.canConsult && open.edit !== "consult") list.push(action(w("ask"), () => edit("consult"), c.dirty));
      if (i.canRemind) list.push(action(w("remind"), () => edit("remind"), c.dirty));
      if (!i.prepared && i.canPrepare) list.push(action(w("prepareNow"), () => op("prepare"), c.dirty));
      list.push(
        action(w("later"), () => edit("later"), c.dirty),
        action(w("correct"), () => edit("correct", i.title), c.dirty),
      );
      rows.push(
        actions("action", list),
        ...(c.dirty
          ? []
          : [
              pick<Rating>(
                "rate",
                w("rate"),
                i.rating ?? "unrated",
                options(ratings, (v) => w(`reasons.${v}`)),
                (rating) => c.act({ op: "rate", rating, id: i.id, revision: i.revision }),
                w("rateHint"),
              ),
            ]),
        actions(
          "feedback",
          (["more", "less"] as const).map((v) => action(w(i.feedback === v ? "undo" : v), () => op(v), c.dirty)),
        ),
        actions("close", [
          action(w("resolve"), () => op("resolve"), c.dirty),
          action(w("mute"), () => op("mute"), c.dirty),
          action(w("remove"), () => edit("remove"), c.dirty, true),
          action(w("hide"), () => show()),
        ]),
      );
    }
  }
  return sections(
    i.title,
    rows,
    w(`categories.${i.category}`) +
      " · " +
      (i.manual && !i.references.length ? w("manualSource") : w(`sources.${i.source}`)),
    i.id,
  );
}

export function useInitiativeForm(
  orgId: string,
  store: DeviceStore,
  t: TFunction,
  locale: string,
  start: Panel = "overview",
  itemId?: string,
  digest?: string,
) {
  const [tab, setTab] = useState<Panel>(start);
  const [day, setDay] = useState<Day>("mon");
  const [category, setCategory] = useState<Category>("conflict");
  const [adding, setAdding] = useState(false);
  const [accounts, expand] = useState<string>();
  const [entry, setEntry] = useState(emptyEntry);
  const [open, show] = useState<OpenItem | undefined>(itemId ? { id: itemId } : undefined);
  const [browse, move] = useState<Browsing>(itemId ? { item: itemId } : digest ? { digest } : {});

  const c = useInitiatives(orgId, tab === "history" ? { ...browse, reports: "1" } : browse);
  const { data, value: p } = c;
  const w = details(t);
  const switchTab = (value: Panel) => {
    setTab(value);
    move({});
    expand(undefined);
    show(undefined);
    setAdding(false);
  };
  const tabs = options(panels, (k) => w(k));
  let groups: Group[] = [];
  if (data && p) {
    const time = (iso: string | null) => stampFor({ ...data, preferences: p }, locale, iso);
    const e = { c, p, data, w, locale, time, store, patch: (patch: Partial<Policy>) => c.update({ ...p, ...patch }) };
    if (tab === "overview") groups = overview(e, switchTab);
    if (tab === "coverage") groups = coverage(e, browse, move, accounts, expand);
    if (tab === "timing") groups = timing(e, day, setDay);
    if (tab === "limits") groups = limits(e, category, setCategory);
    if (tab === "watch") {
      const visible = data.items;
      const filtered = !!(browse.prepared || browse.item || browse.digest || browse.review);
      const stopped =
        data.preferences.mode === "off" ||
        (!!data.preferences.pauseUntil && Date.parse(data.preferences.pauseUntil) > Date.now());
      const manage = [
        action(
          w(adding ? "cancel" : "add"),
          () => {
            setAdding(!adding);
            show(undefined);
            move({});
          },
          stopped || c.dirty,
        ),
        action(w(filtered ? "showAll" : "prepared"), () => {
          show(undefined);
          move(filtered ? {} : { prepared: "1" });
        }),
      ];
      if (data.hasMuted)
        manage.push(
          action(w("restoreMuted"), () => c.act({ op: "restoreMuted", revision: data.revision }), stopped || c.dirty),
        );
      const rows: Field[] = [actions("manage", manage)];
      if (!visible.length) rows.push(read("empty", w(stopped ? "stopped" : browse.item ? "expiredItem" : "empty")));
      const heading = browse.review
        ? w(`review.${browse.review}`)
        : browse.prepared
          ? w("prepared")
          : browse.digest
            ? w("summary")
            : w("watch");
      groups = [
        sections(heading, rows, w("private")),
        ...(adding && !stopped ? [addForm(e, entry, setEntry, browse, move)] : []),
        ...visible.map((i) => itemGroup(e, i, open, show, browse, move)),
      ];
      const start = browse.offset ?? 0;
      const pager = pages(w, start, data.total > start + panelPageSize, (offset) => move({ ...browse, offset }));
      if (pager.length) groups.push(sections(w("watch"), pager));
    }
    if (tab === "history") {
      const rows = data.decisions.map((r, i) =>
        read(
          `d${i}`,
          w(`reasons.${r.reason}`),
          time(r.at),
          [
            r.simulated ? w("modes.observe") : "",
            categories.includes(r.category as Category)
              ? w(`categories.${r.category}`)
              : sources.includes(r.category as Source)
                ? w(`sources.${r.category}`)
                : "",
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      const paging = pages(w, browse.decisionOffset ?? 0, data.decisionMore, (decisionOffset) =>
        move({ decisionOffset }),
      );
      groups = [
        sections(w("reviews"), [
          ...(["daily", "weekly"] as const).map((review) => {
            const at = review === "daily" ? data.lastReview : data.lastWeek;
            if (!at) return read(review, w(`review.${review}`), w("notRead"));
            return actions(
              review,
              [
                action(w(`review.${review}`), () => {
                  switchTab("watch");
                  move({ review });
                }),
              ],
              time(at),
            );
          }),
        ]),
        ...(data.reports ?? []).map((report) =>
          sections(
            `${w("lastSeven")} · ${w(report.simulated ? "modes.observe" : "modes.active")}`,
            [
              read(
                "alerts",
                w(report.simulated ? "reasons.wouldSend" : "reasons.sent"),
                w("alertCount", { countAlerts: report.alerts, topics: report.topics }),
                report.meanMinutes === null ? undefined : w("meanLead", { minutes: report.meanMinutes }),
              ),
              read(
                "ratings",
                w("ratings"),
                w("ratedCount", { helpful: report.helpful, unneeded: report.unneeded, missed: report.missed }),
              ),
              read("resolved", w("resolvedCount"), String(report.resolved)),
            ],
            w("rateHint"),
            report.simulated ? "simulated" : "actual",
          ),
        ),
        sections(w("history"), rows.length ? [...rows, ...paging] : [read("empty", w("empty"))], w("private")),
      ];
    }
  }
  return { tab, switchTab, tabs, groups, c, w };
}
