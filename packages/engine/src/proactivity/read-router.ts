import { actionLevel } from "../connectors/classify";
import { COMPOSIO_EXECUTOR, composioActions } from "../connectors/custom";
import type { McpTool } from "../connectors/mcp";
import { MCP_PRESETS } from "../connectors/presets";
import { type Connection, discovery, readName, schemas } from "./inventory";
import type { ReadContext } from "./native";
import { allowed, key } from "./policy";
import { object, records } from "./read-input";
import type { LiveRead } from "./read-tools";
import type { ConnectionReport } from "./state";

type Call = (name: string, args: Record<string, unknown>) => Promise<unknown>;
const handle = (x: unknown): x is string => typeof x === "string" && /^[a-zA-Z0-9_-]{1,180}$/.test(x);
function unpack(response: unknown) {
  if (
    !object(response) ||
    response.successful !== true ||
    !object(response.data) ||
    response.data.success === false ||
    response.data.error ||
    !object(response.data.tool_schemas)
  )
    throw Error("discovery");
  return response.data;
}
/** Help the owner distinguish accounts without storing an address or sending it to the model. */
export function accountHint(info: unknown) {
  if (!object(info)) return "";
  const value = info.email ?? info.emailAddress;
  if (typeof value !== "string" || value.length > 254) return "";
  const m = /^([a-z0-9._+-]{1,64})@([a-z0-9-]{1,63})(?:\.[a-z0-9-]+)+$/i.exec(value);
  const local = m?.[1],
    host = m?.[2];
  if (!local || !host || local.length < 3) return "";
  return (
    local.slice(0, Math.min(3, Math.floor(local.length / 2))) +
    "…" +
    (local.length >= 5 ? local.slice(-1) : "") +
    "@" +
    host.slice(0, 3) +
    "…"
  );
}
function accountSelector(executor: McpTool) {
  const props = executor.inputSchema.properties;
  if (!object(props) || !object(props.tools) || !object(props.tools.items)) return false;
  const item = props.tools.items.properties;
  return object(item) && object(item.account) && item.account.type === "string";
}

// The server supplies only generic discovery purposes. It never forwards a conversation,
// private query, tool instruction or model message to an app in order to discover other apps.
const core = [
  "Check recent incoming messages, emails, notifications and pending replies in connected inboxes including Gmail",
  "Find upcoming calendar events, appointments, reminders and deadlines in connected calendars",
  "List recent or due tasks, changes to files and project updates across connected apps",
];
const rotate = [
  "Find new reservations, travel changes, deliveries and personal reminders in connected apps",
  "Check recent requests, changes to shared documents and unanswered conversations in connected apps",
  "Find schedule changes, follow ups and people waiting for a response in connected apps",
  "Find recent changes, availability and new activity in other connected apps",
];
// A mention can prioritize a known service. Only static catalog names can cross this boundary.
export function discoveryPurposes(context: string, turn: number) {
  const terms = new Set(context.toLowerCase().split(/[^a-z0-9-]+/));
  const apps = new Set<string>();
  for (const p of MCP_PRESETS) {
    if (!p.composio || !terms.has(p.id.toLowerCase()) || p.id.length < 3) continue;
    apps.add(p.composio.toolkit);
    if (apps.size >= 3) break;
  }
  const lookup = apps.size
    ? `Find read-only summaries of recent activity, plans and changes in ${[...apps].join(", ")}`
    : (rotate[turn % rotate.length] ?? rotate[0]);
  return [...core, lookup].map((use_case) => ({ use_case }));
}
function safeSlug(slug: string) {
  return /^[A-Z][A-Z0-9_]{2,89}$/.test(slug) && readName(slug) && actionLevel(slug) === "read";
}
function executableSchema(v: unknown, slug: string) {
  return object(v) &&
    v.tool_slug === slug &&
    handle(v.toolkit) &&
    slug.startsWith(`${v.toolkit.toUpperCase()}_`) &&
    object(v.input_schema)
    ? { toolkit: v.toolkit.toLowerCase(), schema: v.input_schema }
    : null;
}

export async function routerReads(
  ctx: ReadContext,
  r: Connection,
  verified: Map<string, McpTool>,
  call: Call,
  report: ConnectionReport,
  turn: number,
  context: string,
): Promise<LiveRead[]> {
  const executor = verified.get(COMPOSIO_EXECUTOR);
  if (r.kind !== "router" || !verified.has(discovery) || !executor || !accountSelector(executor))
    throw Error("unavailable");
  const data = unpack(
    await call(discovery, {
      queries: discoveryPurposes(context, turn),
      session: { generate_id: true },
    }),
  );
  const session = object(data.session) ? data.session.id : undefined;
  if (!handle(session) || !object(data.tool_schemas)) throw Error("discovery");
  const accounts = new Map<string, string[]>();
  const hints = new Map<string, string>();
  for (const status of records(data.toolkit_connection_statuses)) {
    if (status.has_active_connection !== true || !handle(status.toolkit) || status.toolkit.length > 40) continue;
    const current = records(status.accounts).flatMap((a) => {
      if (a.status !== "ACTIVE" || !handle(a.id)) return [];
      hints.set(a.id, accountHint(a.user_info));
      return [a.id];
    });
    if (current.length) accounts.set(status.toolkit.toLowerCase(), [...new Set(current)].sort().slice(0, 40));
  }
  const descriptions: Record<string, unknown> = {};
  const need: string[] = [];
  for (const [slug, v] of Object.entries(data.tool_schemas).slice(0, 120)) {
    if (
      !safeSlug(slug) ||
      !object(v) ||
      !handle(v.toolkit) ||
      !accounts.has(v.toolkit.toLowerCase()) ||
      v.tool_slug !== slug
    )
      continue;
    if (v.hasFullSchema === true && object(v.input_schema)) descriptions[slug] = v;
    else if (need.length < 10) need.push(slug);
  }
  if (need.length && verified.has(schemas)) {
    try {
      const full = unpack(await call(schemas, { tool_slugs: need, session_id: session })).tool_schemas;
      if (object(full)) for (const slug of need) descriptions[slug] = full[slug];
    } catch {
      report.state = "limited";
    }
  }
  const out: LiveRead[] = [];
  const seen = new Set<string>();
  for (const [slug, v] of Object.entries(descriptions)) {
    const op = executableSchema(v, slug);
    if (!op || !safeSlug(slug)) continue;
    const ids = accounts.get(op.toolkit) ?? [];
    for (const [index, account] of ids.entries()) {
      const id = key(r.id, op.toolkit, account),
        scope = `${r.scope}.${id}`;
      if (!seen.has(id)) {
        seen.add(id);
        const label = op.toolkit[0]?.toUpperCase() + op.toolkit.slice(1);
        const part = hints.get(account);
        report.accounts.push({
          id,
          service: label,
          label: [label, ids.length > 1 ? String(index + 1) : "", part].filter(Boolean).join(" · "),
        });
      }
      if (!allowed(ctx.p, "tools", id, scope)) continue;
      out.push({
        name: slug,
        scope,
        schema: op.schema,
        async run(input) {
          // Same read exception as the gateway. One known action only. The account is a verified
          // routing field from this session, never part of a model's proposed arguments.
          const action = { tool_slug: slug, arguments: input };
          const actions = composioActions({ tools: [action] });
          if (
            actions?.length !== 1 ||
            actions[0] !== slug ||
            !safeSlug(slug) ||
            !ids.includes(account) ||
            !allowed(ctx.p, "tools", id, scope)
          )
            throw Error("action");
          const result = await call(COMPOSIO_EXECUTOR, {
            tools: [{ ...action, account }],
            session_id: session,
            sync_response_to_workbench: false,
          });
          if (!object(result) || result.successful !== true || !object(result.data) || result.data.error_count)
            throw Error("call");
          const responses = records(result.data.results);
          const row = responses[0];
          if (
            responses.length !== 1 ||
            row?.tool_slug !== slug ||
            !object(row.response) ||
            row.response.successful !== true ||
            row.response.error ||
            row.response.data == null
          )
            throw Error("call");
          return row.response.data;
        },
      });
    }
  }
  return out;
}
