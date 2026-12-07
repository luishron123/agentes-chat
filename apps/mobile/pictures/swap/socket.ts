import type { SocketFactory } from "@agenteschat/client";
import { answer, current, FakeSocket } from "../world";

let opened = 0;

/** The made-up workspace's sockets: each opens at once and answers as the server does. */
export function createSocketFactory(_cookie?: () => string, _ctor?: unknown): SocketFactory {
  return (url) => {
    const socket = current().sockets.factory(url);
    if (socket instanceof FakeSocket) answer(socket, opened++ === 0);
    return socket;
  };
}

type Real = typeof import("@/lib/socket");
type Mine = typeof import("./socket");
const _all: Record<Exclude<keyof Real, keyof Mine>, never> = {};
