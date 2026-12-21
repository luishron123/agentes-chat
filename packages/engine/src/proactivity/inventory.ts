import { and, eq, inArray, isNull, schema } from "@agenteschat/db";
import type { InitiativePanel } from "@agenteschat/extensions/proactivity";
import { CONNECTOR_CATALOG, connectorScope } from "../connectors/catalog";
import { actionLevel, classifyByRules, nameWords, verbIndex } from "../connectors/classify";
import { composioServiceOf } from "../connectors/composio";
import { type ConnectorConnection, toolPrefixOfConnection } from "../connectors/connections";
import { COMPOSIO_EXECUTOR, customScope, isCustom } from "../connectors/custom";
import { exposedToolName } from "../connectors/mcp";
import { NATIVE_SERVICES } from "../connectors/native/services";
import { isOwnGitAccount } from "../connectors/own-github";
import { composioAction, presetForServer } from "../connectors/presets";
import { alwaysAsks } from "../tools/gateway";
import { ALL_TOOLS, freshGrantedKeys, grantKey, isAllowed, toolAccess } from "../tools/scopes";
import type { ExternalDeps } from "./external";
import type { ReadContext } from "./native";
import { allowed, cleanText, key } from "./policy";
import type { State } from "./state";

export const discovery = "COMPOSIO_SEARCH_TOOLS";
export const schemas = "COMPOSIO_GET_TOOL_SCHEMAS";
const { connectorConnections, customTools, connectorToolPins, agents } = schema;
type Tool = { name: string; fingerprint: string | null };
export interface Connection {
  c: ConnectorConnection;
  id: string;
  stamp: string;
  scope: string;
  kind: "native" | "mcp" | "toolkit" | "router";
  tools: Tool[];
}

// A read label alone is insufficient. Reuse the gateway's action classifier and also reject
// interpreters, arbitrary requests, secrets and account administration even when advertised as reads.
const unsafe =
  /^(?:run|write|create|edit|update|delete|remove|append|drop|cancel|approve|submit|send|set|add|mark|assign|sign|open|trigger|commit|start|sync|execute|exec|code|scripts?|filesystems?|shell|cli|commands?|query|sql|graphql|webhooks?|requests?|http|urls?|proxies|proxy|tokens?|secrets?|keys?|credentials?|settings|passwords?|access|auth|oauth|authorize|revoke|invalidate|erase|reset|install|restore|change|attach|request|forward|rename|emailing|subscribe|unsubscribe|unlock|invoke|login|permissions?|download|export|connect|connections?|admin|archive|unreadmark|publish|charge|payments?|billing|transfer|invite|share|post|generate|purchase|mailbody|attachments?)$/;
export function readName(name: string) {
  if (!/^[a-zA-Z][\w.-]{1,90}$/.test(name) || /^composio[_-]/i.test(name) || alwaysAsks(name)) return false;
  const words = nameWords(name),
    i = verbIndex(words),
    verb = words[i];
  if (!verb || words.length < 2 || words.some((w) => unsafe.test(w))) return false;
  return actionLevel(["APP", verb, ...words.filter((_, j) => j !== i)].join("_").toUpperCase()) === "read";
}

function host(c: ConnectorConnection) {
  try {
    const url = new URL(c.serverUrl);
    // Registration is not network authorization. The live session applies the same local MCP
    // rules as the connection screen before resolving any credentials or contacting a server.
    const supported = url.protocol === "https:" || (isCustom(c) && url.protocol === "http:");
    return supported && !url.username && !url.password ? url.host : "";
  } catch {
    return "";
  }
}
function routerHost(c: ConnectorConnection) {
  return ["connect.composio.dev", "mcp.composio.dev", "mcp.composio.com"].includes(host(c));
}
export function selectedConnection(ctx: ReadContext, r: Connection) {
  return allowed(ctx.p, "tools", r.id, r.scope);
}

/** Database only. Never refresh tokens, contact a vendor or open a run in a settings request.
 * Read current permissions and pins (including per-tool denials) on each use, without a directory cache. */
export async function inventory(ctx: ReadContext, deps: ExternalDeps, only?: string): Promise<Connection[]> {
  const { db, userId, orgId, agentId } = ctx;
  if (!deps.connectors) return [];
  const [agent] = await db
    .select({ level: agents.approvalsLevel })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.id, agentId),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        isNull(agents.operatorHoldAt),
      ),
    );
  if (!agent || agent.level === "always") return [];
  const all = await freshGrantedKeys(db, orgId, agentId);
  const own = new Set(all);
  own.delete(grantKey(null, ALL_TOOLS));
  const connections = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.orgId, orgId),
        eq(connectorConnections.createdByUserId, userId),
        eq(connectorConnections.status, "active"),
        isNull(connectorConnections.revokedAt),
        only ? eq(connectorConnections.id, only) : undefined,
      ),
    )
    .orderBy(connectorConnections.id);
  const visible = connections.filter(
    (c) =>
      !isOwnGitAccount(c) &&
      (!c.ownerUserId || c.ownerUserId === userId) &&
      c.authType !== "github_app" &&
      !deps.connectors?.interactiveHosts?.has(host(c)),
  );
  if (!visible.length) return [];
  const ids = visible.map((c) => c.id);
  const pins = await db
    .select({
      id: connectorToolPins.connectionId,
      name: connectorToolPins.toolName,
      hash: connectorToolPins.fingerprint,
    })
    .from(connectorToolPins)
    .where(and(eq(connectorToolPins.orgId, orgId), inArray(connectorToolPins.connectionId, ids)));
  const index = new Map(pins.map((p) => [`${p.id}|${p.name}`, p.hash]));
  const t = customTools;
  const custom = await db
    .select({
      id: t.connectionId,
      name: t.name,
      level: t.access,
      read: t.readOnlyHint,
      sensitive: t.sensitive,
      destructive: t.destructiveHint,
      confirmed: t.confirmedAt,
    })
    .from(t)
    .where(and(eq(t.orgId, orgId), inArray(t.connectionId, ids), isNull(t.removedAt)));
  const result: Connection[] = [];
  for (const c of visible) {
    const definition = CONNECTOR_CATALOG[c.connector];
    const native = definition?.native === true;
    const toolkit = composioServiceOf(c.serverUrl);
    const router = isCustom(c) && routerHost(c) && !toolkit;
    const kind = native ? "native" : toolkit ? "toolkit" : router ? "router" : "mcp";
    if (!native && !toolkit && !host(c)) continue;
    if (toolkit ? !c.composioAccountId || !deps.connectors.composio || !deps.connectors.connect : !!c.composioAccountId)
      continue;
    const prefix = native ? toolPrefixOfConnection(c).replace(/-/g, "_") : toolPrefixOfConnection(c);
    const canRead = (name: string, scope: string) =>
      isAllowed(
        toolAccess(c.ownerUserId ? own : all, {
          name: exposedToolName(prefix, name),
          scope,
          connectionId: c.id,
        }),
      );
    const tools: Tool[] = [];
    if (isCustom(c)) {
      if (!c.reviewedAt) continue;
      const preset = presetForServer(c.serverUrl);
      for (const row of custom) {
        if (row.id !== c.id || !row.level || row.level === "off" || !canRead(row.name, customScope(c.id, "read")))
          continue;
        const fingerprint = index.get(`${c.id}|${row.name}`) ?? null;
        if (!fingerprint && !toolkit) continue;
        // The Composio gateway evaluates the inner action. This one envelope is never itself offered to a model.
        if (router && row.name === COMPOSIO_EXECUTOR) {
          tools.push({ name: row.name, fingerprint });
          continue;
        }
        if (
          row.level !== "read" ||
          row.sensitive ||
          row.destructive ||
          row.read === false ||
          (!row.read && !row.confirmed && !toolkit)
        )
          continue;
        if (router ? ![discovery, schemas].includes(row.name) : !readName(row.name)) continue;
        // Explicit limits on a dedicated page/calendar source win over a broader generic search.
        if (row.name.startsWith("notion-")) {
          const calendar = row.name.startsWith("notion-calendar-");
          const rule = calendar ? ctx.p.sources.connected : ctx.p.sources.notion;
          if (
            rule.mode !== "off" ||
            rule.include.length ||
            rule.exclude.length ||
            (!calendar && ctx.p.notionPages.length)
          )
            continue;
        }
        const suggested = classifyByRules(
          { name: row.name, readOnlyHint: row.read, destructiveHint: row.destructive },
          preset?.readTools,
          [],
          preset?.askTools,
        );
        if (suggested && suggested.level !== "read") continue;
        if (toolkit) {
          const slug = composioAction(toolkit.way, row.name);
          if (!slug || actionLevel(slug) !== "read" || toolkit.way.ask?.includes(slug)) continue;
        }
        tools.push({ name: row.name, fingerprint });
      }
      if (router && (!tools.some((t) => t.name === discovery) || !tools.some((t) => t.name === COMPOSIO_EXECUTOR)))
        tools.length = 0;
    } else if (definition) {
      for (const [name, tool] of Object.entries(definition.tools)) {
        if (
          !readName(name) ||
          tool.sensitive ||
          tool.askAlways ||
          !tool.scope.endsWith(".read") ||
          !canRead(name, connectorScope(definition.id, tool.scope))
        )
          continue;
        const fingerprint = index.get(`${c.id}|${name}`) ?? null;
        if (native) {
          const local = NATIVE_SERVICES[c.connector]?.tools[name];
          // Never silently initiate a separately metered vendor action.
          if (!local || local.most) continue;
        } else if (tool.ours || !fingerprint) continue;
        tools.push({ name, fingerprint });
      }
    }
    const keys = c.ownerUserId ? own : all;
    if (!tools.length && ![...keys].some((k) => k.startsWith(`${c.id}|`) && !k.includes("|deny:"))) continue;
    tools.sort((a, b) => a.name.localeCompare(b.name));
    const id = key("connector", c.id);
    const stamp = key(
      c.id,
      c.serverUrl,
      c.ownerUserId,
      c.accountId,
      c.accountLabel,
      c.oauthScopes,
      c.resource,
      c.composioAccountId,
      c.authType,
      c.headerNames,
      c.toolPrefix,
      kind,
      toolkit?.way.version,
      tools,
    );
    result.push({ c, id, stamp, scope: `${id}.${stamp}`, kind, tools });
  }
  return result;
}

export function activeScopes(ctx: ReadContext, connections: Connection[], state: State) {
  const scopes = new Set<string>();
  for (const r of connections) {
    if (!r.tools.length || !selectedConnection(ctx, r)) continue;
    const report = state.readings.tools?.reports?.[r.id];
    if (r.kind !== "router") scopes.add(r.scope);
    if (report?.stamp !== r.stamp) continue;
    for (const account of report.accounts) {
      const scope = `${r.scope}.${account.id}`;
      if (allowed(ctx.p, "tools", account.id, scope)) scopes.add(scope);
    }
  }
  return scopes;
}
export function connectionViews(
  ctx: ReadContext,
  connections: Connection[],
  state: State,
): NonNullable<InitiativePanel["connections"]> {
  return connections.map((r) => {
    const previous = state.readings.tools?.reports?.[r.id];
    const report = previous?.stamp === r.stamp ? previous : undefined;
    const off = ctx.p.mode === "off" || !selectedConnection(ctx, r);
    return {
      id: r.id,
      label: cleanText(r.c.label, 96),
      state: off ? "off" : !r.tools.length ? "missing" : (report?.state ?? "waiting"),
      reads: off ? 0 : (report?.reads ?? 0),
      checkedAt: report?.checkedAt ?? null,
      accounts: (report?.accounts ?? []).map((a) => ({
        ...a,
        included: allowed(ctx.p, "tools", a.id, `${r.scope}.${a.id}`),
      })),
    };
  });
}
