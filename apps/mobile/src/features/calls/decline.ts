import { answerWithin, sendRetries, sendWaits } from "@agenteschat/client/lib/errors";
import { type PushData, readPushData } from "@/lib/push-payload";
import { placeOfPush } from "@/lib/server";
import { callsAt } from "./api";
import { JOIN_LIMIT_MS } from "./logic";
import { endRing, ringStopsAt } from "./rings";

/** Between tries of a Decline or an Answer that didn't reach the server. */
const AGAIN_MS = 2_000;
export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * What `attempt` (told how many went before) gives, tried again while the ring lasts when no answer came. Throws what
 * the server refuses with, or what the last try did.
 */
export async function whileItRings<T>(
  endsAt: string | undefined,
  attempt: (tries: number) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<T> {
  const until = ringStopsAt(endsAt, Date.now());
  for (let tries = 0; ; tries++) {
    try {
      return await attempt(tries);
    } catch (error) {
      if (!sendWaits(error) && !sendRetries(error)) throw error;
      await wait(AGAIN_MS);
      if (Date.now() >= until) throw error;
    }
  }
}

/** A ring's push from its data as it came, with when it ends. */
export function readRing(push: string | undefined): PushData & { endsAt?: string } {
  try {
    const raw = JSON.parse(push ?? "") as { endsAt?: unknown };
    return { ...readPushData(raw), ...(typeof raw.endsAt === "string" ? { endsAt: raw.endsAt } : {}) };
  } catch {
    return {};
  }
}

/**
 * Declines a ring with the app closed or behind: told to the server the push came from, as the account it was for,
 * tried again while the ring lasts there. A server that refuses is not asked again.
 */
export async function declineRing(push: string, wait = sleep) {
  const { orgId, callId, notificationId: ringId, endsAt, ...whose } = readRing(push);
  const place = placeOfPush(whose);
  if (!orgId || !callId) return;
  endRing({ ringId, callId, orgId });
  if (!place) return;
  const calls = callsAt(place);
  const decline = async (tries: number) => {
    // Its time is up, or the try before was taken and only its answer lost: the call may be ringing anew by now, and a
    // Decline names the call alone.
    const late = tries > 0 || (endsAt !== undefined && Date.parse(endsAt) <= Date.now());
    if (late && (await answerWithin(calls.ringing(ringId), JOIN_LIMIT_MS)).over) return;
    await answerWithin(calls.decline(orgId, callId), JOIN_LIMIT_MS);
  };
  await whileItRings(endsAt, decline, wait).catch(() => undefined);
}
