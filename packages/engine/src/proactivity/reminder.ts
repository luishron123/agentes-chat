import type { Database } from "@agenteschat/db";
import type { InitiativeAction, InitiativeReply } from "@agenteschat/extensions/proactivity";
import { ConflictError, ValidationError } from "../errors";
import { personLocale } from "../requester";
import { readLodiPrefs } from "../right-hand-prefs";
import { createReminderFromApp } from "../routines";
import { policyOf, privateRoom, validDate } from "./access";
import { words } from "./detect";
import { type Detail, type Item, key, minute, type Profile, stamp } from "./policy";
import type { InitiativeDeps } from "./service";

/** The only action leaving this panel. Both steps require the owner, live evidence and the same item revision.
 * An ordinary, explicitly requested reminder survives disabling this mode and can send a native push. Its fixed
 * text contains no title, fact, automatic instruction or account identifier. No computer or agent run. */
export async function reminder(
  tx: Database,
  deps: InitiativeDeps,
  profile: Profile,
  item: Item,
  detail: Detail,
  now: Date,
  input: Extract<InitiativeAction, { op: "previewReminder" | "confirmReminder" }>,
): Promise<InitiativeReply["preview"]> {
  const p = policyOf(profile);
  const { userId, orgId, agentId } = profile;
  const unavailable = () => new ConflictError("Review this reminder again.");
  if (
    !deps.pubsub ||
    profile.mode !== "active" ||
    item.state === "proposed" ||
    detail.reminder ||
    detail.requiresLink ||
    (await readLodiPrefs(tx, orgId, userId)).prefs.remindOff
  )
    throw unavailable();
  const room = await privateRoom(tx, profile, true);
  if (!room || room.muted) throw unavailable();
  const at = validDate(input.at, now);
  if (at >= detail.latest) throw new ValidationError("Choose a time before the follow-up ends.");
  const text = words(await personLocale(tx, userId), p.zone).t("reminder");
  const max = Math.min(+now + 5 * minute, at, detail.latest, ...detail.refs.map((e) => e.validUntil));
  const expiry = input.op === "previewReminder" ? max : Date.parse(input.expires);
  if (expiry <= +now || expiry > max) throw unavailable();
  const preview = {
    id: item.id,
    revision: item.revision,
    text,
    at: stamp(at),
    zone: p.zone,
    expires: stamp(expiry),
    cost: 0 as const,
  };
  const token = key(
    "remind",
    orgId,
    userId,
    agentId,
    room.id,
    profile.generation,
    profile.revision,
    item.fingerprint,
    preview,
  );
  if (input.op === "previewReminder") return { ...preview, token };
  if (token !== input.token) throw unavailable();
  const result = await createReminderFromApp(
    { db: tx, pubsub: deps.pubsub },
    userId,
    orgId,
    { channelId: room.id, agentId, at: new Date(at), text, timezone: p.zone },
    now,
  );
  detail.reminder = { id: result.id, at: stamp(at) };
  detail.passive = true;
}
