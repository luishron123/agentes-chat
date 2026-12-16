import {
  changeAgentConversation,
  createAgentConversation,
  dmReads,
  emptyAgentConversationTrash,
  ForbiddenError,
  listAgentConversations,
  listDms,
  markChannelRead,
  markChannelUnread,
  openDm,
  setChannelMuted,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  iso,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";
import { MediaKind, PreviewMeta } from "./schemas";

const tags = ["Chat"];

const Conversation = z
  .object({
    channelId: z.uuid(),
    agentId: z.uuid(),
    title: z.string(),
    number: z.number().int(),
    revision: z.number().int(),
    state: z.enum(["active", "archived", "trash"]),
    lastActivityAt: z.string(),
    lastReadAt: z.string().nullable(),
    unread: z.number(),
  })
  .openapi("NamedAgentConversation");

const Dm = z
  .object({
    channelId: z.uuid().openapi({ description: "Use the channel message endpoints and WebSocket with this id." }),
    with: z.object({
      type: z.enum(["person", "agent"]),
      id: z.string(),
      name: z.string(),
      handle: z.string().nullable(),
    }),
    lastMessage: z
      .object({
        id: z.uuid(),
        body: z.string(),
        meta: PreviewMeta,
        mediaKind: MediaKind,
        createdAt: z.string(),
        authorType: z.string(),
        mine: z.boolean().openapi({ description: 'You wrote it: the lists say "You:" before it.' }),
      })
      .nullable()
      .openapi({
        description:
          "The latest message (an agent's sticker or GIF after its own reply is part of that reply, so the reply shows).",
      }),
    unread: z.number().openapi({
      description: "Messages since you last read it, not yours; an agent's sticker or GIF after its reply never.",
    }),
    lastReadAt: z.string().nullable().openapi({
      description: "Where the unread starts: when you last read it; null when you never did.",
    }),
    everRead: z.boolean().openapi({
      description:
        "False until you first read it (`POST …/channels/{channelId}/read`): the right hand waves on that first visit.",
    }),
    openedAt: z.string().openapi({ description: "When the DM began: where it sorts until its first message." }),
  })
  .openapi("DirectMessage");

/** A DM as the list has it, its dates as strings. */
const dmView = (d: Awaited<ReturnType<typeof listDms>>[number]) => ({
  ...d,
  lastReadAt: iso(d.lastReadAt),
  openedAt: d.openedAt.toISOString(),
  lastMessage: d.lastMessage ? { ...d.lastMessage, createdAt: d.lastMessage.createdAt.toISOString() } : null,
});

/** Direct conversations (person↔person, person↔agent). In an agent DM the agent answers every message. */
export function dmRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  const conversations = "/organizations/{orgId}/agent-conversations";
  app.openapi(
    createRoute({
      method: "get",
      path: conversations,
      tags,
      security,
      summary: "My named conversations with agents, including archived and recoverable ones",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ enabled: z.boolean(), conversations: z.array(Conversation) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const rows = await listAgentConversations(db, c.get("user").id, orgId);
      return c.json({ enabled: deps.config.AGENTES_CONVERSATIONS !== "0", conversations: rows }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: conversations,
      tags,
      security,
      summary: "Create a private named conversation or recover an interrupted creation",
      request: {
        params: OrgParams,
        body: body(z.object({ agentId: z.uuid(), requestId: z.uuid(), title: z.string().max(160).optional() })),
      },
      responses: { 200: json(Conversation), ...errors },
    }),
    async (c) => {
      if (deps.config.AGENTES_CONVERSATIONS === "0") throw new ForbiddenError();
      return c.json(
        await createAgentConversation(
          { db, pubsub: adapters.pubsub },
          c.get("user").id,
          c.req.valid("param").orgId,
          c.req.valid("json"),
        ),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agent-conversations/empty-trash",
      tags,
      security,
      summary: "Permanently remove the confirmed conversations from one agent's trash",
      request: {
        params: OrgParams,
        body: body(
          z.strictObject({
            agentId: z.uuid(),
            rooms: z
              .array(z.strictObject({ channelId: z.uuid(), revision: z.number().int().nonnegative() }))
              .min(1)
              .max(1000),
          }),
        ),
      },
      responses: { 200: json(z.object({ removed: z.array(z.uuid()) })), ...errors },
    }),
    async (c) => {
      if (deps.config.AGENTES_CONVERSATIONS === "0") throw new ForbiddenError();
      return c.json(
        await emptyAgentConversationTrash(
          { db, pubsub: adapters.pubsub },
          c.get("user").id,
          c.req.valid("param").orgId,
          c.req.valid("json"),
        ),
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/agent-conversations/{channelId}",
      tags,
      security,
      summary: "Rename, archive, restore or move a named conversation to the trash",
      request: {
        params: OrgParams.extend({ channelId: z.uuid() }),
        body: body(
          z.intersection(
            z.object({ revision: z.number().int().nonnegative() }),
            z.union([
              z.object({ action: z.literal("rename"), title: z.string().max(160) }),
              z.object({ action: z.enum(["archive", "trash", "restore"]) }),
            ]),
          ),
        ),
      },
      responses: { 200: json(Conversation), ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const input = c.req.valid("json");
      return c.json(
        await changeAgentConversation(
          { db, pubsub: adapters.pubsub },
          c.get("user").id,
          orgId,
          channelId,
          input.revision,
          input,
        ),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/dms",
      tags,
      security,
      summary: "My direct conversations, with unread counts",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ dms: z.array(Dm) })), ...errors },
    }),
    async (c) => {
      const dms = await listDms(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json({ dms: dms.map(dmView) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/dms",
      tags,
      security,
      summary: "Open (or create) a direct conversation with a person or an agent",
      description:
        "`dm`: the conversation as `GET …/dms` lists it, so an app shows it there without asking again; none while it isn't in that list yet (an empty one the other person opened). While the workspace is being deleted, a conversation it has opens as it is and a new one is refused (`org.deleting`). A new one with an agent is refused with `audience.no_dm` (403) when the person's roles lack `dm_agents` (their right hand aside); one already there opens to read, and writing in it is refused the same way.",
      request: {
        params: OrgParams,
        body: body(z.union([z.object({ userId: z.string() }), z.object({ agentId: z.uuid() })])),
      },
      responses: { 200: json(z.object({ channelId: z.uuid(), dm: Dm.optional() })), ...errors },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      const channel = await openDm(db, userId, orgId, c.req.valid("json"), { pubsub: adapters.pubsub });
      const [dm] = await listDms(db, userId, orgId, channel.id);
      return c.json({ channelId: channel.id, ...(dm ? { dm: dmView(dm) } : {}) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/read",
      tags,
      security,
      summary: "Mark a channel or DM read up to now",
      request: { params: OrgParams.extend({ channelId: z.uuid() }), body: body(z.object({})) },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      await markChannelRead(db, c.get("user").id, orgId, channelId, new Date(), adapters.pubsub);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/channels/{channelId}/read",
      tags,
      security,
      summary: "Mark a channel or DM unread from its newest message by someone else",
      description:
        "Members only. With nothing someone else wrote there, nothing changes. Your other devices hear `channel.read` with the new mark on your own topic.",
      request: { params: OrgParams.extend({ channelId: z.uuid() }) },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      await markChannelUnread(db, c.get("user").id, orgId, channelId, adapters.pubsub);
      return c.body(null, 204);
    },
  );

  for (const [method, muted] of [
    ["put", true],
    ["delete", false],
  ] as const) {
    app.openapi(
      createRoute({
        method,
        path: "/organizations/{orgId}/channels/{channelId}/mute",
        tags,
        security,
        summary: muted
          ? "Mute a channel for you: it never looks unread (a mention of you still counts)"
          : "Unmute a channel for you",
        description:
          "Members only, channels only (a DM gets 400). Your other devices hear `channel.muted` on your own topic.",
        request: { params: OrgParams.extend({ channelId: z.uuid() }) },
        responses: { 204: noContent[204], ...errors },
      }),
      async (c) => {
        const { orgId, channelId } = c.req.valid("param");
        await setChannelMuted(db, c.get("user").id, orgId, channelId, muted, adapters.pubsub);
        return c.body(null, 204);
      },
    );
  }

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/reads",
      tags,
      security,
      summary: 'Where the other people of a DM stopped reading ("Visto"); empty for any other channel',
      request: { params: OrgParams.extend({ channelId: z.uuid() }) },
      responses: {
        200: json(z.object({ reads: z.array(z.object({ userId: z.string(), lastReadAt: z.string() })) })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json({ reads: await dmReads(db, c.get("user").id, orgId, channelId) }, 200);
    },
  );

  return app;
}
