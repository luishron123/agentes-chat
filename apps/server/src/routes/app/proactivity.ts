import { mcpCallerIdentity } from "@agenteschat/config";
import { actInitiative, getInitiativePanel, type InitiativeDeps, saveInitiatives } from "@agenteschat/engine";
import {
  browsingSchema,
  earlierPanel,
  initiativeActionSchema,
  initiativeEditSchema,
  initiativeReplySchema,
  panelResponseSchema,
} from "@agenteschat/extensions/proactivity";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  OrgParams,
  requireSession,
  routineConnectorDeps,
  security,
} from "./context";

const tags = ["Right hand"];
const path = "/organizations/{orgId}/right-hand/proactivity";
const revision = z.object({ revision: z.number() });
const version = z.object({ v: z.literal("2").optional() });
export function initiativeRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const { db, adapters } = deps;
  const connectors = {
    ...routineConnectorDeps(deps),
    interactiveHosts: new Set(mcpCallerIdentity(deps.config).keys()),
  };
  const service: InitiativeDeps = {
    db,
    get selection() {
      return deps.config.PERSONAL_INITIATIVES;
    },
    pubsub: adapters.pubsub,
    connectors,
    mail: { ...connectors, mail: adapters.mail },
  };
  app.openapi(
    createRoute({
      method: "get",
      path,
      tags,
      security,
      summary: "My private follow-ups, current coverage and recent decisions",
      request: { params: OrgParams, query: browsingSchema.extend(version.shape) },
      responses: { 200: json(panelResponseSchema), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { v, ...query } = c.req.valid("query");
      const panel = await getInitiativePanel(service, c.req.valid("param").orgId, c.get("user").id, query);
      return c.json(v === "2" ? panel : earlierPanel(panel), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path,
      tags,
      security,
      summary: "Replace my follow-up preferences at this revision",
      request: { params: OrgParams, query: version, body: body(initiativeEditSchema) },
      responses: { 200: json(revision), ...errors },
    }),
    async (c) =>
      c.json(
        {
          revision: await saveInitiatives(
            service,
            c.req.valid("param").orgId,
            c.get("user").id,
            c.req.valid("json"),
            c.req.valid("query").v !== "2",
          ),
        },
        200,
      ),
  );
  app.openapi(
    createRoute({
      method: "post",
      path: `${path}/actions`,
      tags,
      security,
      summary: "Manage one private follow-up, confirm a time zone or stop all personal checks",
      request: { params: OrgParams, body: body(initiativeActionSchema) },
      responses: { 200: json(initiativeReplySchema), ...errors },
    }),
    async (c) =>
      c.json(await actInitiative(service, c.req.valid("param").orgId, c.get("user").id, c.req.valid("json")), 200),
  );
  return app;
}
