import {
  type Agent,
  type AgentConversations,
  type ApiClient,
  agentAccessQuery,
  agentDetailQuery,
  agentGroupsQuery,
  agentsQuery,
  aiStatusQuery,
  type Channel,
  channelMembersQuery,
  channelsQuery,
  channelThreadsQuery,
  consultationsQuery,
  conversationsQuery,
  type DirectMessage,
  dmsQuery,
  followUpsQuery,
  formerAgentsQuery,
  keys,
  type Me,
  membersQuery,
  messagesQuery,
  pinsQuery,
  readBoot,
  rolesQuery,
  routinesQuery,
  sidebarItemsQuery,
  type ThreadInfo,
  usageQuery,
} from "@agenteschat/client";
import { editsAgent, managesAgent } from "@agenteschat/client/lib/audience";
import { setupSteps } from "@agenteschat/client/lib/setup-checklist";
import { opensInConversation } from "@agenteschat/client/lib/threads";
import type { QueryClient } from "@tanstack/react-query";
import { preloadConversationChunk } from "@/components/ConversationPool";
import { hydrateSavedChat } from "@/lib/snapshot-store";
import { startPicture } from "./picture-preview";

/** Filter passed to `useArtifacts` for a conversation's recent-files sidebar section (skips expensive Drive counts). */
export const recentFilesFilters = (channelId: string) => ({ channelId, limit: 5, counts: false as const });

/**
 * Route loaders' reads: they run on a link's hover (`defaultPreload: "intent"`), pointerdown, and on the navigation
 * itself, are never awaited (the page shows at once and fills in), and ask only for what isn't fresh in the cache
 * already.
 */

/**
 * What the workspace's shell draws from before anything in it shows (the sidebar's lists, and the people and agents
 * every row names), asked for in one boot request (ADR 0268) alongside the few lists outside boot.
 */
export function prefetchShell(qc: QueryClient, api: ApiClient, orgId: string) {
  if (api.orgs.boot) {
    void readBoot(qc, api, orgId);
  } else {
    void qc.prefetchQuery(channelsQuery(api, orgId));
    void qc.prefetchQuery(dmsQuery(api, orgId));
    void qc.prefetchQuery(membersQuery(api, orgId));
    void qc.prefetchQuery(agentsQuery(api, orgId));
    void qc.prefetchQuery(formerAgentsQuery(api, orgId));
    void qc.prefetchQuery(rolesQuery(api, orgId));
  }
  // A channel in a sector (ADR 0240) would show under Canais until the sectors are in.
  if (api.dms.conversations) void qc.prefetchQuery(conversationsQuery(api, orgId));
  void qc.prefetchQuery(agentGroupsQuery(api, orgId));
  void qc.prefetchQuery(sidebarItemsQuery(api, orgId));
}

/** Start the critical reads together. Optional panes yield to the first message page and thumbnail. */
export function prefetchConversation(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  channelId: string,
  opening?: AbortSignal,
  agentId?: string,
) {
  hydrateSavedChat(orgId, channelId);
  const messages = messagesQuery(api, orgId, channelId);
  const first = opening && !qc.getQueryData(messages.queryKey);
  const read = qc.prefetchQuery(messages);
  void qc.prefetchQuery(channelMembersQuery(api, orgId, channelId));
  void qc.prefetchQuery(channelThreadsQuery(api, orgId, channelId, "all"));
  if (!opening || opening.aborted) return;
  void read.then(async () => {
    const result = qc.getQueryState(messages.queryKey);
    if (opening.aborted || result?.status !== "success" || !result.data) return;
    if (first) {
      startPicture(qc, api, orgId, channelId, result.data);
      // A responsive image picks its srcset candidate at the next microtask checkpoint.
      // Give it that turn before queueing the optional requests on the same connection.
      await Promise.resolve();
      if (opening.aborted || !qc.getQueryData(messages.queryKey)) return;
    }
    void qc.prefetchQuery(channelThreadsQuery(api, orgId, channelId, "archived"));
    void qc.prefetchQuery(consultationsQuery(api, orgId, channelId));
    void qc.prefetchQuery(followUpsQuery(api, orgId, channelId));
    if (api.pins) void qc.prefetchQuery(pinsQuery(api, orgId, channelId));
    const filesFilter = recentFilesFilters(channelId);
    void qc.prefetchInfiniteQuery({
      queryKey: keys.artifactList(orgId, filesFilter),
      queryFn: ({ pageParam }) => api.artifacts.page(orgId, filesFilter, pageParam || undefined),
      initialPageParam: "",
    });
    if (!agentId) return;
    void qc.prefetchQuery(routinesQuery(api, orgId));
    void qc.prefetchQuery(usageQuery(api, orgId));
    if (api.desktop?.status) {
      void qc.prefetchQuery({
        queryKey: keys.agentDesktop(orgId, agentId),
        queryFn: () => api.desktop.status(orgId, agentId, undefined, true),
        retry: false,
      });
    }
  });
}

/**
 * A channel's reads, only for a channel I'm in (the server refuses the rest until I join). With the channel list
 * cached (the sidebar's) that is known at once; without it (a cold open of a channel's address) the list and the
 * messages are read side by side rather than one after the other: a refused read of a channel I'm not in is
 * harmless (its page doesn't read the messages until I join).
 */
export function prefetchChannel(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  channelId: string,
  opening?: AbortSignal,
) {
  preloadConversationChunk("channel");
  const catalog = qc.getQueryData<AgentConversations>(keys.conversations(orgId));
  const named = catalog?.conversations.find((c) => c.channelId === channelId);
  if (named) {
    if (named.state === "active") prefetchConversation(qc, api, orgId, channelId, opening, named.agentId);
    return;
  }
  const channels = qc.getQueryData<Channel[]>(keys.channels(orgId));
  if (channels) {
    if (channels.some((c) => c.id === channelId && c.isMember))
      prefetchConversation(qc, api, orgId, channelId, opening);
    void qc.prefetchQuery(channelsQuery(api, orgId));
    return;
  }
  void qc.prefetchQuery(channelsQuery(api, orgId));
  prefetchConversation(qc, api, orgId, channelId, opening);
}

/** The DM page's own query (`DmPage`): which conversation a DM with this agent or person is. */
export const dmKey = (orgId: string, kind: "agent" | "person", id: string) => ["org", orgId, "dm", kind, id] as const;

/**
 * A DM already in my list needs no `POST /dms` (which opens one) to know its conversation: the page's query gets it
 * from the list, and its messages (plus an agent DM's right sidebar reads) are read now. A DM not in the list is
 * opened by its page, as before; a hover never opens one.
 */
export function prefetchDm(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  kind: "agent" | "person",
  id: string,
  opening?: AbortSignal,
) {
  const known = qc
    .getQueryData<DirectMessage[]>(keys.dms(orgId))
    ?.find((d) => d.with.type === kind && d.with.id === id);
  if (!known) {
    void qc.prefetchQuery(dmsQuery(api, orgId));
    preloadConversationChunk("dm");
    return;
  }
  const key = dmKey(orgId, kind, id);
  if (qc.getQueryData(key) === undefined) qc.setQueryData(key, { channelId: known.channelId });
  prefetchConversation(qc, api, orgId, known.channelId, opening, kind === "agent" ? id : undefined);
  preloadConversationChunk("dm");
  // A hover warms the conversation only. On a real open, the sidebar and setup share
  // one detail request. A used agent never needs the setup-specific status or access.
  if (!opening || opening.aborted || kind !== "agent") return;
  const agent = qc.getQueryData<Agent[]>(keys.agents(orgId))?.find((a) => a.id === id);
  const meId = qc.getQueryData<Me | null>(keys.me)?.user.id;
  if (agent && meId) {
    const admin = managesAgent(agent);
    const steps = setupSteps(agent, { meId, admin, edits: editsAgent(agent) });
    if (steps.length) void qc.prefetchQuery(aiStatusQuery(api, orgId));
    if (admin && steps.includes("apps")) void qc.prefetchQuery(agentAccessQuery(api, orgId, id));
  }
  void qc.prefetchQuery(agentDetailQuery(api, orgId, id));
}

/**
 * The thread a link names, when it opens in its conversation (`opensInConversation`) and that conversation is in my
 * lists (an archived channel's isn't: its page would say it isn't there): read once unless held already (awaited:
 * where it lives decides the page). Null: its own page, which also says when a thread is gone.
 */
export async function threadInConversation(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  threadId: string,
): Promise<ThreadInfo | null> {
  const [thread, channels, dms] = await Promise.all([
    qc
      .ensureQueryData({
        queryKey: keys.threadInfo(orgId, threadId),
        queryFn: () => api.threads.get(orgId, threadId),
        staleTime: 15_000,
      })
      .catch(() => null),
    qc.ensureQueryData(channelsQuery(api, orgId)).catch((): Channel[] => []),
    qc.ensureQueryData(dmsQuery(api, orgId)).catch((): DirectMessage[] => []),
  ]);
  if (!thread || !opensInConversation(thread)) return null;
  const listed = channels.some((c) => c.id === thread.channelId) || dms.some((d) => d.channelId === thread.channelId);
  return listed ? thread : null;
}
