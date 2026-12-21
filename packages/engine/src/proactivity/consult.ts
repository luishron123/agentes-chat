import { planningContext } from "./analysis";
import type { Observation } from "./detect";
import { inventory, selectedConnection } from "./inventory";
import { analysisAgent } from "./models";
import { hour, key, minute, type Signal } from "./policy";
import { observations } from "./read-output";
import { availableChoices, executeRead, selectReads, windowOf } from "./read-plan";
import { toolSession, withDeadline } from "./read-tools";
import type { Collection } from "./scan";
import { type Claim, context, type InitiativeDeps, validClaim } from "./service";
import { type ConnectionReport, indexOf, initialCursor, progress, type State } from "./state";

function trigger(o: Observation, due: boolean) {
  const changed = o.signals
    .filter((s) => !s.external && (s.state !== "agent" || s.source !== "agents"))
    .map((s) => [indexOf(s), s.version])
    .sort();
  return key(changed, due);
}

/** A new turn, material change, upcoming interruption or review can bring forward the hourly check.
 * Merely opening a panel never runs this path. One connection failing leaves all other sources usable. */
export async function consult(
  deps: InitiativeDeps,
  claim: Claim,
  o: Observation,
  data: Collection,
  next: State,
  review: boolean,
  due: boolean,
  guard: () => Promise<boolean>,
  suppressed: (s: Signal) => boolean,
) {
  if (o.p.sources.tools.mode === "off") return;
  const now = o.now;
  const ctx = context(deps.db, claim.profile, now, next);
  const previous = next.readings.tools ?? initialCursor(ctx.enabledAt);
  data.skipped.add("tools");
  if (!o.p.ai || !deps.gateway || (!o.p.aiUnlimited && !o.p.dailyCents) || (o.previous.retry ?? 0) > +now) return;
  const results = new Map<string, Signal>();
  const reports: Record<string, ConnectionReport> = {};
  const sessions: ReturnType<typeof toolSession>[] = [];
  let fingerprint = "";
  const wake = trigger(o, due);
  const finish = (status: "error" | "limited" | "ready" | "waiting" | "missing") => {
    const signals = [...results.values()];
    const after = new Date(+now + (status === "error" ? 20 * minute : hour));
    const cursor = progress(previous, now, after, signals, status);
    // Stale subaccount grants and old excerpts must never validate a new lookup.
    next.readings.tools = { ...cursor, inventory: fingerprint, reports, trigger: wake, turn: (previous.turn ?? 0) + 1 };
    if (status === "error" || status === "missing") data.blocked.add("tools");
    if (status === "limited") data.partial.add("tools");
    if (status === "ready" || status === "limited") {
      data.skipped.delete("tools");
      data.signals.push(...signals);
    }
  };
  try {
    const sources = (await inventory(ctx, deps)).filter((r) => selectedConnection(ctx, r));
    fingerprint = key(sources.map((s) => s.stamp));
    const different = fingerprint !== previous.inventory;
    if (
      !different &&
      !review &&
      previous.next &&
      Date.parse(previous.next) > +now &&
      (wake === previous.trigger || !previous.checked || +now - Date.parse(previous.checked) < 5 * minute)
    )
      return;
    if (!sources.length) return finish("missing");
    if (!(await analysisAgent(ctx.db, ctx, ctx.p)) || !(await guard())) return finish("waiting");
    const turn = previous.turn ?? 0;
    const choices: ReturnType<typeof availableChoices>[] = [];
    const mentions = planningContext(o)
      .filter((e) => e.source === "conversation" || e.source === "agents" || e.source === "memory")
      .map((e) => e.content)
      .join(" ");
    const end = AbortSignal.timeout(90_000);
    const offset = (turn * 8) % sources.length;
    // Source order rotates for installations with many servers. Never discover outside the fresh grants.
    for (const [i, r] of [...sources.slice(offset), ...sources.slice(0, offset)].entries()) {
      const report: ConnectionReport = { stamp: r.stamp, state: "waiting", reads: 0, checkedAt: null, accounts: [] };
      reports[r.id] = report;
      if (!r.tools.length) {
        report.state = "missing";
        continue;
      }
      if (i >= 8 || end.aborted) {
        const last = previous.reports?.[r.id];
        if (last?.stamp === r.stamp) reports[r.id] = { ...last, state: "waiting", reads: 0 };
        continue;
      }
      const session = toolSession(ctx, deps, r, report, async () => !!(await validClaim(ctx.db, deps, claim)), end);
      sessions.push(session);
      report.checkedAt = now.toISOString();
      try {
        const reads = await withDeadline(
          (signal) => session.discover(turn, signal, mentions),
          r.kind === "router" ? 24_000 : 10_000,
        );
        const menu = availableChoices(ctx, r, reads, i, turn);
        if (!menu.length) {
          if (!report.accounts.length) report.state = "missing";
          continue;
        }
        choices.push(menu);
      } catch {
        report.state = "error";
        await session.close();
      }
    }
    if (end.aborted) return finish("error");
    if (!choices.length) {
      const all = Object.values(reports);
      return finish(
        all.some((r) => r.state === "error")
          ? "error"
          : all.every((r) => r.state === "missing")
            ? "missing"
            : "waiting",
      );
    }
    const valid = async () => {
      if (end.aborted || !(await guard())) return false;
      const current = await inventory(ctx, deps);
      return sources.every((r) => current.some((a) => a.stamp === r.stamp));
    };
    const requests = await selectReads(deps, claim, o, choices, turn, valid, review);
    if (!requests) return finish((o.previous.retry ?? 0) > +now ? "waiting" : "error");
    if (!requests.length) return finish("waiting");
    let ok = 0;
    for (const request of requests) {
      if (end.aborted) break;
      const { source, read } = request.option;
      const report = reports[source.id];
      if (!report) continue;
      const account = report.accounts.find((a) => read.scope === `${source.scope}.${a.id}`);
      try {
        const raw = await withDeadline((signal) => executeRead(ctx, request, turn, signal), 12_000);
        const reading = observations(raw, read.name, read.scope, now, windowOf(ctx).since);
        for (const s of reading.signals) if (!suppressed(s)) results.set(indexOf(s), s);
        if (account) account.read = true;
        report.reads++;
        ok++;
        report.state = reading.partial || report.state === "limited" || report.state === "error" ? "limited" : "ready";
      } catch {
        if (account) account.error = true;
        report.state = report.reads ? "limited" : "error";
      }
    }
    const limited =
      ok < requests.length || Object.values(reports).some((r) => ["limited", "error", "missing"].includes(r.state));
    finish(!ok ? "error" : limited ? "limited" : "ready");
  } catch {
    finish("error");
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
  }
}
