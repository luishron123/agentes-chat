import { answerWithin } from "@agenteschat/client/lib/errors";
import { placeAccounts, placeOfPush } from "@/lib/server";
import { callsAt } from "./api";
import { type readRing, sleep, whileItRings } from "./decline";
import { JOIN_LIMIT_MS } from "./logic";
import { endRing } from "./rings";
import { callLeft, callNow, joinCall } from "./session";

/**
 * Joins the call of a ring answered over the lock screen, by its id, on the server and as the account its push names,
 * whichever the app itself is on. No answer from the server is tried again while the ring lasts, until `left`: the person left
 * its screen. Throws what they are told.
 */
export async function answerLocked(
  push: ReturnType<typeof readRing>,
  left: () => boolean,
  wait = sleep,
): Promise<void> {
  const { orgId, callId } = push;
  const place = placeOfPush(push);
  if (!orgId || !callId || !place) throw new Error("no call of this phone's to join");
  endRing({ ringId: push.notificationId, callId, orgId });
  const here = callNow();
  if (here?.callId === callId && here.status !== "ended") return;
  const calls = callsAt(place);
  await callLeft();
  const found = await whileItRings(
    push.endsAt,
    async () => {
      if (left()) return null;
      const call = await answerWithin(calls.get(orgId, callId), JOIN_LIMIT_MS);
      return { call, join: await answerWithin(calls.token(orgId, callId), JOIN_LIMIT_MS) };
    },
    wait,
  );
  if (!found || left()) return;
  const { call, join } = found;
  const meId = placeAccounts()[place]?.id ?? push.user ?? "";
  const { channelId, guest } = call;
  await joinCall({ place, calls, orgId, callId, channelId, meId, join, guest, micAllowed: true });
}
