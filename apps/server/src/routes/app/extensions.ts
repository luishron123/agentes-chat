import { callsAvailable, editExtensions, extensionDrivers, getExtensions } from "@agenteschat/engine";
import { MODULE_STATES, type ModuleReport } from "@agenteschat/extensions";
import { editSchema, shelfSchema } from "@agenteschat/extensions/schema";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const status = z.enum(MODULE_STATES);
const moduleSchema = z.strictObject({
  agy: status,
  grok: status,
  cli: status,
  speech: status,
  meetings: status,
  computers: z.strictObject({ agy: status, grok: status }).optional(),
});

/** Configuration and service availability only. Reading this page must never start a model, call or CLI. */
async function modules(deps: AppDeps, userId: string, orgId: string): Promise<ModuleReport> {
  const drivers = await extensionDrivers(deps.db, userId, orgId);
  const speech = deps.extras?.speech?.state() ?? "none";
  const calls = deps.extras?.calls;
  const meetings = calls ? await callsAvailable(calls, orgId).catch(() => null) : false;
  return {
    ...drivers,
    cli: deps.config.CLI_LIVE_UPDATE === "1" ? "configured" : "disabled",
    speech: speech === "ready" ? "available" : speech === "none" ? "disabled" : speech,
    meetings: meetings === null ? "unknown" : meetings ? "available" : "disabled",
  };
}

export function extensionRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const path = "/organizations/{orgId}/me/extensions";
  const tags = ["Members"];
  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "My web plugins in this workspace, including my private shortcut packs",
      request: { params: OrgParams },
      responses: { 200: json(shelfSchema), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(await getExtensions(deps.db, c.get("user").id, c.req.valid("param").orgId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path,
      tags,
      security,
      summary: "Apply one plugin change to my current revision",
      request: { params: OrgParams, body: body(editSchema) },
      responses: { 200: json(shelfSchema), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(
        await editExtensions(
          deps.db,
          c.get("user").id,
          c.req.valid("param").orgId,
          c.req.valid("json"),
          deps.adapters.pubsub,
        ),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: `${path}/modules`,
      tags,
      security,
      summary: "Read service status and reported settings without starting any services",
      request: { params: OrgParams },
      responses: { 200: json(moduleSchema), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(await modules(deps, c.get("user").id, c.req.valid("param").orgId), 200);
    },
  );
  return app;
}
