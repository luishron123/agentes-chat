import { and, eq, inArray, isNull, schema } from "@agenteschat/db";
import { type InitiativePanel, type Source, sources } from "@agenteschat/extensions/proactivity";
import { forPerson } from "./access";
import { autoMail, remoteSources, remotes } from "./external";
import { activeScopes, inventory } from "./inventory";
import { EMPTY, nativeSources, otherRooms, type ReadContext, type Reading, readNative } from "./native";
import { allowed, cleanText, cycle, type Detail, hour, inputAllowed, key, minute, type Signal } from "./policy";
import { type Claim, context, type InitiativeDeps, validClaim } from "./service";
import { indexOf, initialCursor, progress, type State, sourceCurrent } from "./state";

export interface Collection {
  signals: Signal[];
  blocked: Set<Source>;
  partial: Set<Source>;
  skipped: Set<Source>;
}
export const byRef = (rows: Signal[]) => new Map(rows.map((s) => [indexOf(s), s]));
export const activeSources = (ctx: ReadContext) => sources.filter((s) => ctx.p.sources[s].mode !== "off");
export const elapsed = (s: Source) => (s === "web" || s === "notion" ? hour : cycle);

async function bounded<T>(fn: () => Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The same tombstones protect background work, manual linking, and projections before the next sweep. */
export async function exclusions(ctx: ReadContext) {
  const w = schema.initiativeItems;
  const hidden = await ctx.db
    .select({ topic: w.topic })
    .from(w)
    .where(and(forPerson(w, ctx), eq(w.state, "muted"), inArray(w.source, ["origin", "optout"])));
  const topics = new Set(hidden.map((h) => h.topic));
  return (ref: Pick<Signal, "ref" | "source">) => topics.has(key("exclude", indexOf(ref)));
}

async function readExternal(
  ctx: ReadContext,
  deps: InitiativeDeps,
  source: Source,
  claim: Claim,
  suppressed: Awaited<ReturnType<typeof exclusions>>,
): Promise<Reading> {
  // An explicit page has its own endpoint. Don't contact it again after that origin was removed.
  const account = ctx.p.sources.notion.include[0];
  if (source === "notion" && account && ctx.p.notionPages.length) {
    const notionPages = ctx.p.notionPages.filter((id) => !suppressed({ source, ref: key(account, id) }));
    if (!notionPages.length) return EMPTY;
    ctx = { ...ctx, p: { ...ctx.p, notionPages } };
  }
  const options = await remotes(ctx, deps, source);
  if (!options.length) return { ...EMPTY, unavailable: true };
  let partial = source !== "web" && options.length < ctx.p.sources[source].include.length;
  let success = 0;
  const signals: Signal[] = [];
  for (const option of options) {
    if (source === "web" && suppressed({ source, ref: option.id })) {
      success++;
      continue;
    }
    let live = true;
    const guard = async () =>
      live &&
      !!(await validClaim(deps.db, deps, claim)) &&
      (await remotes(ctx, deps, source)).some((o) => o.id === option.id);
    try {
      const reading = await bounded(() => option.read(guard), 12_000);
      if (reading.unavailable) {
        partial = true;
        continue;
      }
      success++;
      partial ||= !!reading.partial;
      signals.push(...reading.signals.filter((s) => s.scope === option.id && allowed(ctx.p, s.source, s.ref, s.scope)));
    } catch {
      partial = true;
    } finally {
      live = false;
    }
    if (!(await validClaim(deps.db, deps, claim))) throw Error("ended");
  }
  if (!success) throw Error("incomplete");
  return { signals: signals.slice(0, 180), partial: partial || signals.length > 180 };
}

/** No database locks over network I/O. Capture minimal version cursors, never whole documents. */
export async function collect(deps: InitiativeDeps, claim: Claim, now: Date, next: State): Promise<Collection | null> {
  const ctx = context(deps.db, claim.profile, now, next);
  const data: Collection = { signals: [], blocked: new Set(), partial: new Set(), skipped: new Set() };
  const suppressed = await exclusions(ctx);
  for (const source of activeSources(ctx)) {
    if (source === "tools") continue; // Consulted after collecting context.
    if (!(await validClaim(deps.db, deps, claim))) return null;
    const cursor = next.readings[source] ?? initialCursor(ctx.enabledAt);
    const external = remoteSources.includes(source);
    if (external && cursor.next && Date.parse(cursor.next) > +now) {
      data.skipped.add(source);
      continue;
    }
    let nextAt = new Date(+now + elapsed(source));
    try {
      const r = external ? await readExternal(ctx, deps, source, claim, suppressed) : await readNative(ctx, source);
      if (r.unavailable) data.blocked.add(source);
      else if (r.partial) data.partial.add(source);
      const status = r.unavailable ? "missing" : r.partial ? "limited" : "ready";
      const signals = r.signals.filter(
        (s) =>
          !suppressed(s) &&
          s.validUntil > +now &&
          (s.source !== "agents" || !s.origin || !suppressed({ source, ref: s.origin })),
      );
      next.readings[source] = progress(cursor, now, nextAt, signals, status);
      data.signals.push(...signals);
    } catch {
      data.blocked.add(source);
      if (external) nextAt = new Date(+now + (cursor.status === "error" ? hour : 20 * minute));
      next.readings[source] = progress(cursor, now, nextAt, [], "error");
    }
  }
  return data;
}

/** Access for projections is checked again on every read, approval, and immediately before the commit.
 * External projections require a still-authorized origin and its latest unexpired version, never a new network
 * call in a transaction or in response to a panel GET. */
export async function visibility(
  ctx: ReadContext,
  deps: InitiativeDeps,
  state: State,
  needed: Source[],
  opts: { listing?: boolean; link?: boolean } = {},
) {
  const suppressed = needed.length ? await exclusions(ctx) : () => false;
  const entries = new Map<string, Signal>();
  const options: InitiativePanel["options"] = [];
  const scopes = new Set<string>();
  const denied = new Set<Source>();
  for (const source of new Set(needed)) {
    if (ctx.p.sources[source].mode === "off" && !opts.listing) continue;
    if (source === "tools") {
      const list = await inventory(ctx, deps);
      if (opts.listing) for (const r of list) options.push({ source, id: r.id, label: cleanText(r.c.label) });
      const ready = activeScopes(ctx, list, state);
      if (!ready.size) denied.add(source);
      for (const id of ready) scopes.add(id);
    } else if (remoteSources.includes(source)) {
      const list = await remotes(ctx, deps, source, opts.listing);
      if (!list.length) denied.add(source);
      for (const remote of list) {
        scopes.add(remote.id);
        options.push({ source, id: remote.id, label: remote.label });
      }
    } else if (nativeSources.includes(source) && ctx.p.sources[source].mode !== "off") {
      if (source === "agents" && opts.listing && !opts.link) {
        const rooms = await otherRooms(ctx);
        if (!rooms) denied.add(source);
        for (const r of rooms ?? []) options.push({ source, id: r.id, label: cleanText(r.name), group: true });
        continue;
      }
      const result = await readNative(ctx, source, opts.listing);
      if (result.unavailable) denied.add(source);
      if (opts.listing && !opts.link && !result.unavailable) {
        const { db, orgId } = ctx;
        const groups = [...new Set(result.signals.flatMap((s) => (s.scope !== s.ref ? [s.scope] : [])))];
        if (groups.length && source === "tasks") {
          const table = schema.issueProjects;
          const rows = await db
            .select({ id: table.id, label: table.name })
            .from(table)
            .where(and(eq(table.orgId, orgId), inArray(table.id, groups), isNull(table.archivedAt)))
            .orderBy(table.name);
          options.push(...rows.map((r) => ({ source, id: r.id, label: cleanText(r.label), group: true })));
        }
        if (groups.length && source === "documents") {
          const table = schema.driveFolders;
          const rows = await db
            .select({ id: table.id, label: table.name })
            .from(table)
            .where(and(eq(table.orgId, orgId), inArray(table.id, groups)))
            .orderBy(table.name);
          options.push(...rows.map((r) => ({ source, id: r.id, label: cleanText(r.label), group: true })));
        }
      }
      for (const s of result.signals) {
        const permitted = allowed(ctx.p, source, s.ref, s.scope) && !suppressed(s);
        if (opts.listing && (!opts.link || (permitted && s.state !== "done" && s.state !== "canceled"))) {
          if (source === "routines" && !opts.link) {
            if (!options.some((v) => v.id === s.scope)) options.push({ source, id: s.scope, label: s.label });
          } else if (source !== "routines" || (s.slot && s.slot > +ctx.now)) {
            const start = s.state === "timed" ? s.start : s.slot;
            options.push({
              source,
              id: s.ref,
              label: s.label || s.at,
              slot: start ? new Date(start).toISOString() : undefined,
              version: source === "calendar" && s.state === "timed" ? s.version : undefined,
            });
          }
        }
        if (permitted) entries.set(indexOf(s), s);
      }
    }
  }
  const sees = (detail: Detail) =>
    inputAllowed(ctx.p, detail) &&
    (!detail.analysis || ctx.p.ai) &&
    detail.refs.every((e) => {
      if (suppressed(e) || denied.has(e.source) || e.validUntil <= +ctx.now) return false;
      if (!e.external) return entries.get(indexOf(e))?.version === e.version;
      return (
        scopes.has(e.scope) &&
        (e.source === "web" ||
          e.source === "tools" ||
          (e.source === "mail" && autoMail(ctx.p)) ||
          ctx.p.sources[e.source].include.includes(e.scope)) &&
        sourceCurrent(state, e.source, ctx.now) &&
        state.readings[e.source]?.versions[indexOf(e)]?.version === e.version
      );
    });
  return { sees, options, entries, scopes, denied };
}
