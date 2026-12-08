import type { ApiClient } from "@agenteschat/client";
import * as Linking from "expo-linking";
import { englishAnswers, inEnglish } from "../../web/stories/english";
import { createFakeApi, fakeLiveOf, seedState } from "../../web/test/fake-api";
import { FakeSocket, fakeSockets } from "../../web/test/fake-socket";
import { WORLDS, type World } from "./worlds";

/** A shot's link carries `pictures=<world>/<shot id>`. */
export function shotOf(url: string | null) {
  const found = url ? /[?&]pictures=([^&#/]+)\/([^&#]+)/.exec(url) : null;
  return found ? { world: decodeURIComponent(found[1] as string), id: decodeURIComponent(found[2] as string) } : null;
}

/** The api calls in flight, and when the last one ended (`performance.now()`): the settle probe reads them. */
export const busy = { calls: 0, last: 0 };

/** The shot whose screen is being settled (`<world>/<id>`), so that what it asks for is logged for it. */
export const showing = { key: "" };

type Built = {
  name: string;
  world: World;
  /** Who is signed in: the seed's owner, Walter, or nobody. */
  user: { id: string; name: string; email: string; image?: string | null } | null;
  api: ApiClient;
  sockets: ReturnType<typeof fakeSockets>;
};

let built: Built | null = null;

/** The world the app was started in (its launch link), built once: one world per process. */
export function current(): Built {
  if (built) return built;
  const name = shotOf(Linking.getLinkingURL())?.world ?? "team";
  const world = WORLDS[name] ?? (WORLDS.team as World);
  const seeded = inEnglish(seedState());
  const state = inEnglish(world.state?.(seeded) ?? seeded);
  if (state.me) state.me.user = { ...state.me.user, locale: "en", localeAuto: false };
  if (!world.signedIn) state.me = null;
  const api = createFakeApi(state, { seed: world.samples ?? true });
  englishAnswers(api);
  world.prepare?.(api);
  const sockets = fakeSockets({ live: fakeLiveOf.get(api)?.server });
  built = { name, world, user: state.me?.user ?? null, api, sockets };
  return built;
}

/** Opens each fake socket as a server would, answers the client's pings and subscriptions, and plays the world's frames. */
export function answer(socket: FakeSocket, first: boolean) {
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    if (typeof data !== "string") return;
    let frame: { type?: string; channelId?: string };
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (frame.type === "ping") queueMicrotask(() => socket.push({ type: "pong" }));
    if (frame.type === "subscribe")
      queueMicrotask(() => socket.push({ type: "subscribed", channelId: frame.channelId }));
  };
  queueMicrotask(() => {
    socket.open();
    if (first) current().world.live?.(socket);
  });
}

export { FakeSocket };
