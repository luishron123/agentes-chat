import { connectorKeyOf, countToolCall } from "../connector-usage";
import { CONNECTOR_CATALOG } from "../connectors/catalog";
import { composioServiceOf } from "../connectors/composio";
import { connectionHeaders, connectionSecret } from "../connectors/connections";
import { COMPOSIO_EXECUTOR, isCustom } from "../connectors/custom";
import { connectOverHttp, type McpSession, type McpTool } from "../connectors/mcp";
import { NATIVE_SERVICES } from "../connectors/native/services";
import { toolFingerprint } from "../connectors/pins";
import { assertPublicHttpsUrl } from "../net-guard";
import { type JsonSchema, validateJson } from "../tools/json-schema";
import type { ExternalDeps } from "./external";
import { type Connection, inventory, selectedConnection } from "./inventory";
import type { ReadContext } from "./native";
import { resultOf } from "./read-output";
import { routerReads } from "./read-router";
import type { ConnectionReport } from "./state";

export type LiveRead = {
  name: string;
  scope: string;
  schema: JsonSchema;
  run(input: JsonSchema): Promise<unknown>;
};

export async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(control.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          control.abort();
          reject(Error("timeout"));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function toolSession(
  ctx: ReadContext,
  deps: ExternalDeps,
  r: Connection,
  report: ConnectionReport,
  live: () => Promise<boolean>,
  deadline: AbortSignal,
) {
  const { db, orgId, agentId } = ctx;
  const c = r.c;
  let session: McpSession | undefined,
    ended = false;
  const valid = () => !ended && !deadline.aborted;
  const close = async () => {
    ended = true;
    const pending = session;
    session = undefined;
    if (pending) await withDeadline(() => pending.close(), 1500).catch(() => {});
  };
  const ensure = async () => {
    if (!valid() || !(await live())) throw Error("ended");
    const [current] = await inventory(ctx, deps, c.id);
    if (!current || current.stamp !== r.stamp || !selectedConnection(ctx, current) || !valid()) throw Error("denied");
  };
  const via = r.kind === "native" ? "native" : r.kind === "toolkit" ? "composio" : "mcp";
  const toolkit = composioServiceOf(c.serverUrl)?.way.toolkit;
  const key = toolkit ? connectorKeyOf({ toolkit }) : connectorKeyOf(c);
  async function counted(name: string, run: () => Promise<unknown>) {
    let ok = false;
    try {
      const result = await run();
      ok = true;
      await ensure();
      return result;
    } finally {
      await countToolCall(db, { orgId, agentId, connector: { key, via, tool: name }, calls: 1, errors: ok ? 0 : 1 });
    }
  }
  async function discover(turn: number, signal: AbortSignal, context: string): Promise<LiveRead[]> {
    const setup = deps.connectors;
    if (!setup || !r.tools.length) return [];
    await ensure();
    if (r.kind === "native") {
      return r.tools.flatMap(({ name }): LiveRead[] => {
        const tool = NATIVE_SERVICES[c.connector]?.tools[name];
        if (!tool || tool.most) return [];
        const schema = { type: "object", ...tool.input, additionalProperties: false };
        return [
          {
            name,
            schema,
            scope: r.scope,
            async run(input) {
              if (validateJson(schema, input).length) throw Error("input");
              await ensure();
              const secret = await connectionSecret(setup, c);
              if (!secret) throw Error("credentials");
              await ensure();
              return counted(name, async () => {
                const output = await tool.run(input, {
                  db,
                  secret,
                  connection: c,
                  http: setup.http ?? fetch,
                  file: async () => {
                    throw Error("no-files");
                  },
                });
                return resultOf({ content: output.content, isError: !!output.isError });
              });
            },
          },
        ];
      });
    }
    if (r.kind !== "toolkit") {
      await assertPublicHttpsUrl(c.serverUrl, setup.resolveHost, { localMcp: r.kind === "mcp" && isCustom(c) });
    }
    await ensure();
    const headers =
      r.kind === "toolkit"
        ? {}
        : { ...CONNECTOR_CATALOG[c.connector]?.headers, ...(await connectionHeaders(setup, c)) };
    await ensure();
    const connect = deps.connect ?? setup.connect ?? connectOverHttp;
    session = await connect(c, headers);
    if (!valid() || signal.aborted) {
      await close();
      throw Error("timeout");
    }
    const listing = await session.listTools();
    const validTools = new Map<string, McpTool>();
    const seen = new Set<string>();
    for (const tool of listing) {
      if (seen.has(tool.name)) {
        validTools.delete(tool.name);
        continue;
      }
      seen.add(tool.name);
      const saved = r.tools.find((t) => t.name === tool.name);
      if (!saved || (saved.fingerprint !== null && toolFingerprint(tool) !== saved.fingerprint)) continue;
      const envelope = r.kind === "router" && tool.name === COMPOSIO_EXECUTOR;
      if (
        !envelope &&
        (tool.destructiveHint || tool.readOnlyHint === false || (tool.readOnlyHint !== true && r.kind !== "mcp"))
      )
        continue;
      validTools.set(tool.name, tool);
    }
    const call = async (name: string, input: JsonSchema) => {
      const offered = validTools.get(name);
      if (!offered || validateJson(offered.inputSchema, input).length) throw Error("schema");
      await ensure();
      const active = session;
      if (!active || signal.aborted) throw Error("closed");
      return counted(name, async () => resultOf(await active.callTool(name, input)));
    };
    if (r.kind === "router") return routerReads(ctx, r, validTools, call, report, turn, context);
    if (validTools.size !== r.tools.length) report.state = "limited";
    return [...validTools.values()].map((t) => ({
      name: t.name,
      schema: t.inputSchema,
      scope: r.scope,
      run: (input) => call(t.name, input),
    }));
  }
  return { close, discover };
}
