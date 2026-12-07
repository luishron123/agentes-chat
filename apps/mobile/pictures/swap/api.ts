import type { ApiClient } from "@agenteschat/client";
import { busy, current, showing } from "../world";

const absent = new Set<string>();

/**
 * A part the made-up workspace lacks reads as absent, as on the web tests' fake (the client checks for some, such as
 * `orgs.boot`), and the log says which were asked for, once per shot.
 */
function lacking(path: string) {
  const id = `${showing.key} ${path}`;
  if (absent.has(id)) return;
  absent.add(id);
  console.log(`[pictures] api-missing ${path}`);
}

const counted = new WeakMap<object, unknown>();

/**
 * Counts every call in flight, at any depth, so the settle probe knows when the screen has its data. The same part
 * gives the same wrapper every time it is read.
 */
function watched<T extends object>(target: T, path: string): T {
  const known = counted.get(target);
  if (known) return known as T;
  const proxy = new Proxy(target, {
    get(object, key, receiver) {
      const value = Reflect.get(object, key, receiver);
      if (typeof key === "symbol") return value;
      const at = path ? `${path}.${key}` : key;
      if (value === undefined && key !== "then") lacking(at);
      if (typeof value === "function") {
        if (!counted.has(value))
          counted.set(value, (...args: unknown[]) => {
            const out = value.apply(object, args);
            if (!(out instanceof Promise)) return out;
            busy.calls++;
            return out.finally(() => {
              busy.calls--;
              busy.last = performance.now();
            });
          });
        return counted.get(value);
      }
      return value && typeof value === "object" ? watched(value, at) : value;
    },
  });
  counted.set(target, proxy);
  return proxy;
}

let api: ApiClient | null = null;

/** The made-up workspace's server, whatever the place. */
export const createApi = (_place: string): ApiClient => {
  api ??= watched(current().api, "");
  return api;
};

export const startupRequestCount = (): number => 0;

export const refreshCookieOnRefusal = (): (() => void) => () => {};

type Real = typeof import("@/lib/api");
type Mine = typeof import("./api");
const _all: Record<Exclude<keyof Real, keyof Mine>, never> = {};
