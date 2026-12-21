import { and, eq, isNull, schema } from "@agenteschat/db";
import { type Source, safePage } from "@agenteschat/extensions/proactivity";
import { z } from "zod";
import { connectorKeyOf, countToolCall } from "../connector-usage";
import { type ConnectorDeps, connectionHeaders, toolPrefixOfConnection } from "../connectors/connections";
import { customScope, isCustom } from "../connectors/custom";
import { connectOverHttp, exposedToolName, type McpCallResult, type McpConnect } from "../connectors/mcp";
import { toolFingerprint } from "../connectors/pins";
import {
  connectorFor,
  MAIL_SCOPES,
  type MailDeps,
  mailSlugs,
  openAccount,
  orgMailAccounts,
  usableAccount,
} from "../mail/accounts";
import { agentMailPolicy } from "../mail/policies";
import { messageRefusal } from "../mail/tools";
import { assertPublicHttpsUrl, fetchPublicDocument, isPublicHostName } from "../net-guard";
import { freshGrantedKeys, grantKey, isAllowed, toolAccess } from "../tools/scopes";
import { EMPTY, type ReadContext, type Reading, signal, since } from "./native";
import { pageReading } from "./notion";
import { allowed, cleanText, day, hour, key, minute, type Policy, type Signal } from "./policy";

export type ExternalDeps = {
  connectors?: ConnectorDeps;
  mail?: MailDeps;
  connect?: McpConnect;
  page?: typeof fetchPublicDocument;
};
export type Remote = {
  source: Source;
  id: string;
  label: string;
  read: (guard: () => Promise<boolean>) => Promise<Reading>;
};
export const remoteSources: Source[] = ["mail", "connected", "notion", "web"];
const calendarTool = "notion-calendar-list-events",
  pageTool = "notion-fetch";
const { connectorConnections: connections, connectorToolPins: pins, customTools: tools } = schema;
const instant = z.iso.datetime({ offset: true });
const calendarDate = z.union([instant, z.object({ dateTime: instant }).transform((x) => x.dateTime)]);
const entry = z.object({
  id: z.string().min(1).max(1024),
  title: z.string().optional(),
  summary: z.string().optional(),
  start: calendarDate,
  end: calendarDate,
  location: z.string().optional(),
  status: z.string().optional(),
  responseStatus: z.string().optional(),
  selfResponseStatus: z.string().optional(),
  isAllDay: z.boolean().optional(),
  allDay: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  timeZone: z.string().optional(),
  recurringEventId: z.string().optional(),
  originalStartTime: calendarDate.optional(),
});
// Treat malformed or truncated pages as incomplete. In particular, never infer cancellation from absence.
const list = z.object({
  events: z.array(z.unknown()),
  hasMore: z.boolean().optional(),
  nextPageToken: z.string().nullish(),
});
export function calendarPage(
  result: Pick<McpCallResult, "isError" | "structuredContent" | "content">,
  id: string,
  now: Date,
): Reading {
  if (result.isError || result.content.length > 1024 * 1024) throw Error("calendar");
  const raw: unknown = result.structuredContent ?? JSON.parse(result.content);
  const page = list.parse(Array.isArray(raw) ? { events: raw } : raw);
  let partial = !!page.nextPageToken || !!page.hasMore || page.events.length > 120;
  const signals: Signal[] = [];
  for (const row of page.events.slice(0, 120)) {
    const r = entry.safeParse(row);
    if (!r.success) {
      partial = true;
      continue;
    }
    const e = r.data;
    if (
      e.allDay ||
      e.isAllDay ||
      e.cancelled ||
      ["cancelled", "canceled", "declined"].includes(e.status ?? "") ||
      e.responseStatus === "declined" ||
      e.selfResponseStatus === "declined"
    )
      continue;
    const start = Date.parse(e.start),
      end = Date.parse(e.end);
    if (start <= +now || end <= start || start > +now + 14 * day) continue;
    const label = cleanText(e.summary ?? e.title ?? "", 150);
    if (!label) {
      partial = true;
      continue;
    }
    const ref = key(id, e.recurringEventId ?? e.id, e.originalStartTime ?? e.id);
    signals.push(
      signal("connected", ref, label, now, +now + 30 * minute, {
        scope: id,
        start,
        end,
        zone: e.timeZone,
        external: true,
        state: "timed",
        version: key(start, end, e.location, label, e.timeZone),
        material: key(start, end, e.location, e.timeZone),
        snippet: cleanText(e.location ?? ""),
      }),
    );
  }
  return { signals, partial };
}

/** Supported connected actions have fixed parameters and a reviewed read-only pin.
 * No model, input field or server listing can nominate an operation. A changed pin needs a new selection. */
async function connected(
  ctx: ReadContext,
  deps: ExternalDeps,
  keys: Set<string>,
  source: "notion" | "connected",
): Promise<Remote[]> {
  const operation = source === "connected" ? calendarTool : pageTool;
  const setup = deps.connectors;
  if (!setup) return [];
  const { db, orgId, userId, now, p } = ctx;
  const rows = await db
    .select({ c: connections, t: tools, print: pins.fingerprint })
    .from(connections)
    .innerJoin(tools, and(eq(tools.connectionId, connections.id), eq(tools.orgId, orgId), eq(tools.name, operation)))
    .innerJoin(pins, and(eq(pins.connectionId, connections.id), eq(pins.orgId, orgId), eq(pins.toolName, tools.name)))
    .where(
      and(
        eq(connections.orgId, orgId),
        isNull(connections.revokedAt),
        eq(connections.status, "active"),
        eq(connections.createdByUserId, userId),
        eq(tools.access, "read"),
        eq(tools.readOnlyHint, true),
        eq(tools.sensitive, false),
        isNull(tools.removedAt),
      ),
    );
  const out: Remote[] = [];
  for (const { c, t, print } of rows) {
    if (
      !isCustom(c) ||
      c.composioAccountId ||
      !c.reviewedAt ||
      t.destructiveHint ||
      (c.ownerUserId && c.ownerUserId !== userId)
    )
      continue;
    const name = exposedToolName(toolPrefixOfConnection(c), t.name);
    const scope = customScope(c.id, "read");
    if (!isAllowed(toolAccess(keys, { name, scope, connectionId: c.id }))) continue;
    const id = key(c.id, c.accountId, c.accountLabel, c.oauthScopes, c.ownerUserId, c.serverUrl, t.id, print);
    out.push({
      source,
      id,
      label: cleanText(`${c.label} · ${t.label}`),
      async read(guard) {
        await assertPublicHttpsUrl(c.serverUrl, setup.resolveHost);
        if (!(await guard())) return { ...EMPTY, unavailable: true };
        const headers = await connectionHeaders(setup, c);
        if (!(await guard())) return { ...EMPTY, unavailable: true };
        const session = await (deps.connect ?? connectOverHttp)(c, headers);
        try {
          const current = (await session.listTools()).find((x) => x.name === operation);
          if (
            current?.readOnlyHint !== true ||
            current.destructiveHint ||
            toolFingerprint(current) !== print ||
            !(await guard())
          )
            return { ...EMPTY, unavailable: true };
          const call = async (args: Record<string, unknown>) => {
            const result = await session.callTool(operation, args);
            await countToolCall(db, {
              orgId,
              agentId: ctx.agentId,
              connector: { key: connectorKeyOf(c), via: "mcp", tool: operation },
              calls: 1,
              errors: result.isError ? 1 : 0,
            });
            return result;
          };
          if (source === "connected") {
            const args = {
              timeMin: now.toISOString(),
              timeMax: new Date(+now + 14 * day).toISOString(),
              timeZone: p.zone,
              includeDeclinedInvites: false,
            };
            return calendarPage(await call(args), id, now);
          }
          const signals: Signal[] = [];
          let partial = false,
            read = 0;
          for (const page of p.notionPages) {
            if (!(await guard())) return { ...EMPTY, unavailable: true };
            try {
              const result = pageReading(await call({ id: page }), id, page, now);
              signals.push(...result.signals);
              partial ||= !!result.partial;
              read++;
            } catch {
              partial = true;
            }
          }
          if (!read) throw Error("page");
          return { signals, partial };
        } finally {
          await session.close().catch(() => {});
        }
      },
    });
  }
  return out;
}

async function mailboxes(ctx: ReadContext, deps: ExternalDeps, keys: Set<string>): Promise<Remote[]> {
  const mail = deps.mail;
  if (!mail) return [];
  const { db, orgId, agentId, userId, now } = ctx;
  const rows = await orgMailAccounts(db, orgId);
  const slugs = mailSlugs(rows.filter((r) => r.address));
  const out: Remote[] = [];
  for (const a of rows) {
    if (
      !usableAccount(a) ||
      a.createdByUserId !== userId ||
      !connectorFor(mail, a.via) ||
      a.offActions.includes("search") ||
      a.askActions.includes("search")
    )
      continue;
    const name = `mail_${slugs.get(a.id)}_search`;
    if (
      !keys.has(grantKey(a.id, MAIL_SCOPES.read)) ||
      !isAllowed(toolAccess(keys, { name, scope: MAIL_SCOPES.read, connectionId: a.id }))
    )
      continue;
    const policy = await agentMailPolicy(db, orgId, agentId, a.id);
    for (const folder of policy.folders.length ? policy.folders : [undefined]) {
      const id = key(a.id, a.externalAccountId, a.address, folder, policy.senders, policy.windowDays);
      out.push({
        source: "mail",
        id,
        label: cleanText(a.address + (folder ? ` · ${folder}` : "")),
        async read(guard) {
          const start = new Date(Math.max(+since(ctx, "mail"), +now - (policy.windowDays ?? 30) * day));
          if (!(await guard())) return { ...EMPTY, unavailable: true };
          const provider = await openAccount(mail, a);
          try {
            if (!(await guard())) return { ...EMPTY, unavailable: true };
            const result = await provider.search({ folder, since: start.toISOString(), limit: 50 });
            const signals: Signal[] = [];
            for (const m of result.slice(0, 50)) {
              const at = new Date(m.date);
              if (
                messageRefusal(policy, m, now) ||
                !Number.isFinite(+at) ||
                at < start ||
                at > now ||
                (folder && !(m.folders ?? [m.folder]).includes(folder))
              )
                continue;
              const ref = key(id, m.id);
              signals.push(
                signal("mail", ref, "", at, +now + 30 * minute, {
                  scope: id,
                  external: true,
                  snippet: cleanText(`${m.subject} ${m.snippet}`, 450),
                  version: key(ref, m.subject, m.snippet, m.hasAttachments),
                }),
              );
            }
            return { signals, partial: result.length >= 50 };
          } finally {
            await provider.close().catch(() => {});
          }
        },
      });
    }
  }
  return out;
}

// Only URLs entered in preferences. No query, credentials, redirects, tracking parameters or agent-built path.
function pages(ctx: ReadContext, deps: ExternalDeps, keys: Set<string>): Remote[] {
  if (!ctx.p.sources.web.research || !isAllowed(toolAccess(keys, { scope: "", name: "web_fetch" }))) return [];
  return [...new Set(ctx.p.pages)].filter(safePage).flatMap((raw) => {
    const url = new URL(raw),
      id = key(url.href);
    if (!isPublicHostName(url.hostname)) return [];
    return [
      {
        source: "web" as const,
        id,
        label: url.host + url.pathname,
        async read(guard: () => Promise<boolean>) {
          if (!(await guard())) return { ...EMPTY, unavailable: true };
          const { body, contentType } = await (deps.page ?? fetchPublicDocument)(url, {
            maxBytes: 320 * 1024,
            timeoutMs: 4500,
          });
          if (!contentType || !/^text\/(?:html|plain)(?:;|$)/i.test(contentType)) throw Error("format");
          const text = cleanText(
            body
              .toString("utf8")
              .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
              .replace(/<[^>]{0,4096}>/g, " "),
            12000,
          );
          if (!text) throw Error("empty");
          return {
            signals: [
              signal("web", id, url.host + url.pathname, ctx.now, +ctx.now + 2 * hour, {
                external: true,
                version: key(text),
                snippet: text.slice(0, 750),
              }),
            ],
          };
        },
      },
    ];
  });
}

export const autoMail = (p: Policy) =>
  p.sources.tools.mode === "auto" && p.sources.mail.mode === "auto" && !p.sources.mail.include.length;
export async function remotes(ctx: ReadContext, deps: ExternalDeps, source: Source, listing = false) {
  const { db, orgId, agentId } = ctx;
  const [agent] = await db
    .select({ level: schema.agents.approvalsLevel })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
  if (!agent || agent.level === "always") return [];
  const keys = await freshGrantedKeys(db, orgId, agentId);
  const options =
    source === "mail"
      ? await mailboxes(ctx, deps, keys)
      : source === "connected" || source === "notion"
        ? await connected(ctx, deps, keys, source)
        : source === "web"
          ? pages(ctx, deps, keys)
          : [];
  // Existing selections remain restrictive. Automatic inbox coverage requires both explicit switches.
  if (source === "notion" && !listing && !ctx.p.notionPages.length) return [];
  return options.filter(
    (o) =>
      listing ||
      ((source === "web" || (source === "mail" && autoMail(ctx.p)) || ctx.p.sources[source].include.includes(o.id)) &&
        allowed(ctx.p, source, o.id)),
  );
}
