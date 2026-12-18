import {
  addBrowserProxy,
  listBrowserProxies,
  removeBrowserProxy,
  setBrowserProxy,
  testBrowserProxy,
} from "@agenteschat/engine";
import { BROWSER_PROXIES } from "@agenteschat/extensions";
import { browserProxyEditSchema, browserProxyPanelSchema, browserProxySchema } from "@agenteschat/extensions/schema";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { ProxyTest, TESTS_PER_HOUR } from "./agent-proxies";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Browser proxies"];
const path = `/organizations/{orgId}/${BROWSER_PROXIES.id}` as const;
const selected = z.strictObject({ id: z.uuid() });
const ok = json(z.strictObject({ ok: z.literal(true) }));
const rate = errorResponse("Too many tests");

/** Browser-only routes are workspace-managed. No generic plugin hook can read a URL, test it or choose a route. */
export function browserProxyRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const { db, adapters } = deps;
  const proxies = {
    db,
    keyWrappers: [adapters.keyWrapper],
    pubsub: adapters.pubsub,
    hub: deps.extras?.sandbox?.machines?.hub,
    resolveHost: deps.extras?.resolveHost,
  };
  const allowed = async (userId: string) =>
    (await adapters.rateLimiter.consume(`proxy-test:${userId}`, TESTS_PER_HOUR)).allowed;
  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "List browser routes and editable browsers without credentials",
      request: { params: OrgParams },
      responses: { 200: json(browserProxyPanelSchema), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(await listBrowserProxies(db, c.get("user").id, c.req.valid("param").orgId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path,
      tags,
      security,
      summary: "Save a new encrypted browser proxy without assigning it",
      request: {
        params: OrgParams,
        body: body(z.strictObject({ name: z.string().trim().min(1).max(64), url: z.string().trim().min(8).max(1200) })),
      },
      responses: { 200: json(browserProxySchema), 429: rate, ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const actor = c.get("user").id;
      if (!(await allowed(actor))) return apiError(c, 429, "rate_limited", "Too many tests. Try again later.");
      return c.json(await addBrowserProxy(proxies, actor, c.req.valid("param").orgId, c.req.valid("json")), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: `${path}/binding`,
      tags,
      security,
      summary: "Use a proxy for one idle browser or restore its default",
      request: { params: OrgParams, body: body(browserProxyEditSchema) },
      responses: { 200: ok, ...errors },
    }),
    async (c) => {
      await setBrowserProxy(proxies, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json"));
      return c.json({ ok: true as const }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path,
      tags,
      security,
      summary: "Remove one unused browser proxy",
      request: { params: OrgParams, body: body(selected) },
      responses: { 200: ok, ...errors },
    }),
    async (c) => {
      await removeBrowserProxy(proxies, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json").id);
      return c.json({ ok: true as const }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: `${path}/test`,
      tags,
      security,
      summary: "Check a saved proxy once from this server",
      request: { params: OrgParams, body: body(selected) },
      responses: { 200: json(ProxyTest), 429: rate, ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const actor = c.get("user").id;
      if (!(await allowed(actor))) return apiError(c, 429, "rate_limited", "Too many tests. Try again later.");
      return c.json(await testBrowserProxy(proxies, actor, c.req.valid("param").orgId, c.req.valid("json").id), 200);
    },
  );
  return app;
}
