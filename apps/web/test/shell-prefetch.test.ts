import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { prefetchConversation, prefetchDm } from "@/lib/prefetch";
import { Route } from "@/routes/org.$orgId";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";

test("opening a workspace asks for the shell's lists with the page's own reads, not once its code has drawn", async () => {
  const api = createFakeApi(seedState());
  const queryClient = new QueryClient();
  const load = Route.options.loader as unknown as (ctx: {
    context: { queryClient: QueryClient; api: typeof api };
    params: { orgId: string };
  }) => void;
  load({ context: { queryClient, api }, params: { orgId: ORG_ID } });
  for (const key of [
    keys.channels(ORG_ID),
    keys.dms(ORG_ID),
    keys.agentGroups(ORG_ID),
    keys.sidebarItems(ORG_ID),
    keys.members(ORG_ID),
    keys.agents(ORG_ID),
    keys.formerAgents(ORG_ID),
    keys.roles(ORG_ID),
  ])
    expect({ key, asked: queryClient.getQueryState(key) !== undefined }).toEqual({ key, asked: true });
});

test("a click can start one thumbnail during layout, never a hover, a cancelled navigation or an original", async () => {
  const state = seedState();
  const sample = state.messages[0];
  if (!sample) throw Error("missing example");
  const channel = sample.channelId;
  const picture = { id: "still", version: 3, contentType: "image/png" };
  state.messages = [
    { ...sample, meta: { artifacts: [{ ...picture, id: "old" }] } },
    { ...sample, id: "last", meta: { artifacts: [{ id: "clip", version: 1, contentType: "video/mp4" }, picture] } },
  ];
  const api = createFakeApi(state);
  api.artifacts.thumbUrl = (org, id, { version, width }) => `/${org}/${id}/thumb?v=${version}&w=${width}`;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Image");
  const asked: string[] = [];
  const beforeExtraReads: boolean[] = [];
  let current: QueryClient;
  class EarlyImage {
    sizes = "";
    srcset = "";
    set src(url: string) {
      asked.push([this.sizes, this.srcset, url].join(" | "));
      queueMicrotask(() => beforeExtraReads.push(!current.getQueryState(keys.routines(ORG_ID))));
    }
  }
  Object.defineProperty(globalThis, "Image", { configurable: true, value: EarlyImage });
  const run = async (mode: "click" | "hover" | "abort") => {
    const controller = new AbortController();
    const qc = new QueryClient();
    current = qc;
    prefetchConversation(qc, api, ORG_ID, channel, mode === "hover" ? undefined : controller.signal);
    if (mode === "abort") controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(qc.getQueryState(keys.messages(ORG_ID, channel))?.status).toBe("success");
    qc.clear();
  };
  try {
    await run("hover");
    await run("abort");
    expect(asked).toEqual([]);
    await run("click");
    const image = `/${ORG_ID}/still/thumb?v=3&w=`;
    expect(asked).toEqual([`206px | ${image}480 480w, ${image}960 960w | ${image}480`]);
    expect(beforeExtraReads).toEqual([true]);
    state.messages = [
      {
        ...sample,
        meta: {
          artifacts: [
            { ...picture, deleted: true },
            { ...picture, id: "svg", contentType: "image/svg+xml" },
          ],
        },
      },
    ];
    await run("click");
    expect(asked).toHaveLength(1);
  } finally {
    if (previous) Object.defineProperty(globalThis, "Image", previous);
    else Reflect.deleteProperty(globalThis, "Image");
  }
});

test("a cold DM gives the first page priority and abandons optional requests when another agent is picked", async () => {
  const state = seedState();
  const agent = state.agents[0];
  if (!agent) throw Error("missing agent");
  for (const cancel of [false, true]) {
    const qc = new QueryClient();
    const api = createFakeApi(state);
    const controller = new AbortController();
    const gate = Promise.withResolvers<void>();
    api.chat.messages = async () => {
      await gate.promise;
      return [];
    };
    qc.setQueryData(keys.dms(ORG_ID), [{ channelId: "a-dm", with: { type: "agent", id: agent.id } }]);
    prefetchDm(qc, api, ORG_ID, "agent", agent.id, controller.signal);
    expect(qc.getQueryState(keys.messages(ORG_ID, "a-dm"))?.fetchStatus).toBe("fetching");
    expect(qc.getQueryState(keys.routines(ORG_ID))).toBeUndefined();
    if (cancel) controller.abort();
    gate.resolve();
    await Bun.sleep(0);
    expect(!!qc.getQueryState(keys.routines(ORG_ID))).toBe(!cancel);
    qc.clear();
  }
});

test("only a real open of an unused agent asks for setup, and only a manager needs its app access", () => {
  const state = seedState();
  const api = createFakeApi(state);
  const agent = state.agents[0];
  if (!agent) throw Error("missing agent");
  for (const [opening, used, manager, owner] of [
    [false, false, true, true],
    [true, true, true, true],
    [true, false, false, false],
    [true, false, false, true],
    [true, false, true, true],
  ] as const) {
    const qc = new QueryClient();
    qc.setQueryData(keys.me, { user: { id: owner ? agent.ownerUserId : "another-user" } });
    qc.setQueryData(keys.dms(ORG_ID), [{ channelId: "a-dm", with: { type: "agent", id: agent.id } }]);
    qc.setQueryData(keys.agents(ORG_ID), [{ ...agent, canManage: manager, setup: { used, role: null, done: [] } }]);
    prefetchDm(qc, api, ORG_ID, "agent", agent.id, opening ? new AbortController().signal : undefined);
    const needed = opening && !used && (manager || owner);
    expect(!!qc.getQueryState(keys.agentDetail(ORG_ID, agent.id))).toBe(opening);
    expect(!!qc.getQueryState(keys.aiStatus(ORG_ID))).toBe(needed);
    expect(!!qc.getQueryState(keys.agentAccess(ORG_ID, agent.id))).toBe(needed && manager);
    qc.clear();
  }
});
