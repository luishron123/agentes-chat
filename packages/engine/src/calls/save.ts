import { and, type Database, eq, isNotNull, isNull, schema } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { type ArtifactDeps, createPersonalTextFile } from "../artifacts";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import { clockOf } from "../format";
import { requireChangePermission } from "../organizations";
import { BusyJobError, enqueue, PermanentJobError } from "../outbox";
import { personLocale } from "../requester";
import { CALL_RECAP_JOB, callFor, callRoomTitle } from "./calls";
import { callRecapOf, callRoster, callTranscript } from "./recap";

const { callSaves, callParticipants, callUtterances, artifacts, messages, outbox } = schema;

export const SAVE_CALL_JOB = "call.save";
export const CALL_SAVE_STATES = ["live", "empty", "ready", "queued", "saved", "trashed", "failed"] as const;
export type CallSaveView = { state: (typeof CALL_SAVE_STATES)[number]; artifactId?: string };

async function access(db: Database, orgId: string, callId: string, userId: string) {
  const result = await callFor({ db }, userId, orgId, callId);
  await requireChangePermission(db, userId, orgId, "upload_files");
  // Even in a public channel only someone who actually joined can request a copy.
  const [joined] = await db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.orgId, orgId),
        eq(callParticipants.callId, callId),
        eq(callParticipants.userId, userId),
        isNotNull(callParticipants.joinedAt),
      ),
    );
  if (!joined) throw new ForbiddenError();
  return result;
}

const forPerson = (orgId: string, callId: string, userId: string) =>
  and(eq(callSaves.orgId, orgId), eq(callSaves.callId, callId), eq(callSaves.userId, userId));

export async function callSaveStatus(
  db: Database,
  orgId: string,
  callId: string,
  userId: string,
): Promise<CallSaveView> {
  const { call } = await access(db, orgId, callId, userId);
  if (call.state !== "ended") return { state: "live" };
  const [save] = await db
    .select({ artifactId: artifacts.id, deletedAt: artifacts.deletedAt, failed: callSaves.failedAt })
    .from(callSaves)
    .leftJoin(artifacts, and(eq(artifacts.id, callSaves.artifactId), eq(artifacts.orgId, orgId)))
    .where(forPerson(orgId, callId, userId));
  if (save?.artifactId) return save.deletedAt ? { state: "trashed" } : { state: "saved", artifactId: save.artifactId };
  if (save && !save.failed) return { state: "queued" };
  const [line] = await db
    .select({ id: callUtterances.id })
    .from(callUtterances)
    .where(and(eq(callUtterances.orgId, orgId), eq(callUtterances.callId, callId)))
    .limit(1);
  return { state: !line ? "empty" : save ? "failed" : "ready" };
}

/** The person can go back to the conversation while the ordinary recap job is still writing. */
export async function requestCallSave(
  db: Database,
  orgId: string,
  callId: string,
  userId: string,
): Promise<CallSaveView> {
  const prior = await callSaveStatus(db, orgId, callId, userId);
  if (prior.state !== "ready" && prior.state !== "failed") return prior;
  await db.transaction(async (tx) => {
    const [request] = await tx
      .insert(callSaves)
      .values({ orgId, callId, userId })
      .onConflictDoUpdate({
        target: [callSaves.callId, callSaves.userId],
        set: { failedAt: null, createdAt: new Date(), id: crypto.randomUUID() },
        setWhere: and(isNotNull(callSaves.failedAt), isNull(callSaves.artifactId), eq(callSaves.orgId, orgId)),
      })
      .returning({ id: callSaves.id });
    if (request) await enqueue(tx, { kind: SAVE_CALL_JOB, orgId, payload: { id: request.id }, maxAttempts: 3 });
  });
  return callSaveStatus(db, orgId, callId, userId);
}

async function writeCopy(files: ArtifactDeps, orgId: string, save: typeof callSaves.$inferSelect) {
  const { db } = files;
  const { callId, userId } = save;
  const { call, channel } = await access(db, orgId, callId, userId);
  if (call.state !== "ended" || !call.endedAt) throw new ConflictError("Call is still live");
  const [recapJob] = await db
    .select({ status: outbox.status })
    .from(outbox)
    .where(and(eq(outbox.orgId, orgId), eq(outbox.dedupeKey, `${CALL_RECAP_JOB}:${callId}`)));
  const [message] = call.recapMessageId
    ? await db
        .select({ meta: messages.meta })
        .from(messages)
        .where(
          and(
            eq(messages.orgId, orgId),
            eq(messages.channelId, call.channelId),
            eq(messages.id, call.recapMessageId),
            isNull(messages.deletedAt),
          ),
        )
    : [];
  const recap = callRecapOf(message?.meta);
  const finished = recap?.callId === callId && (recap.state === "posted" || recap.state === "tasks_made");
  if (!finished && recap?.state !== "failed" && (recapJob?.status === "pending" || recapJob?.status === "processing")) {
    if (Date.now() - save.createdAt.getTime() < 10 * 60_000) throw new BusyJobError("Waiting for call notes", 4000);
    throw new PermanentJobError("Call notes not ready");
  }
  const lines = await callTranscript(db, orgId, callId);
  if (!lines.length) throw new PermanentJobError("No call transcript");
  const names = new Map((await callRoster(db, callId)).map((p) => [p.speaker, p.name]));
  const locale = await personLocale(db, userId);
  const label = (key: string) => serverText(locale, `callRecap.${key}`);
  const place = await callRoomTitle(db, channel);
  const date = call.startedAt.toISOString().slice(0, 16).replace("T", " ");
  const title = `${date.replace(":", "-")} UTC · ${place.slice(0, 115)}.txt`;
  const body = [
    place,
    `${date} UTC · ${clockOf((call.endedAt.getTime() - call.startedAt.getTime()) / 1000)}`,
    [...names.values()].join(", "),
  ];
  if (finished) {
    body.push("", label("summary"));
    for (const section of recap.sections) body.push("", section.title, section.text);
    if (recap.decisions.length) body.push("", label("decisions"), ...recap.decisions.map((item) => `• ${item}`));
    if (recap.actionItems.length)
      body.push(
        "",
        label("actionItems"),
        ...recap.actionItems.map((item) => {
          const name = item.owner && names.get(`${item.owner.kind === "agent" ? "a" : "u"}:${item.owner.id}`);
          return `• ${[item.text, name, item.due].filter(Boolean).join(" · ")}`;
        }),
      );
  } else {
    // Short calls have no automatic recap. Never fabricate one or ask another model to write one.
    body.push("", serverText(locale, "callFinish.transcriptOnly"));
  }
  body.push(
    "",
    label("transcript"),
    ...lines.map(
      (line) => `[${clockOf(line.startMs / 1000)}] ${names.get(line.speaker) || label("csvSpeaker")}: ${line.text}`,
    ),
  );
  await createPersonalTextFile(files, userId, orgId, title, body.join("\n"), async (tx, file) => {
    const [updated] = await tx
      .update(callSaves)
      .set({ artifactId: file.id })
      .where(
        and(
          eq(callSaves.id, save.id),
          eq(callSaves.orgId, orgId),
          isNull(callSaves.artifactId),
          isNull(callSaves.failedAt),
        ),
      )
      .returning({ id: callSaves.id });
    if (!updated) throw new ConflictError("Already saved");
  });
}

/** Retry on transient storage errors. Keep content and storage errors out of the queue. */
export async function finishCallSave(files: ArtifactDeps, orgId: string, id: string, lastAttempt = false) {
  const { db } = files;
  const pending = and(
    eq(callSaves.orgId, orgId),
    eq(callSaves.id, id),
    isNull(callSaves.artifactId),
    isNull(callSaves.failedAt),
  );
  const [save] = await db.select().from(callSaves).where(pending);
  if (!save) return;
  try {
    await writeCopy(files, orgId, save);
  } catch (error) {
    if (error instanceof BusyJobError) throw error;
    const terminal =
      lastAttempt ||
      error instanceof PermanentJobError ||
      error instanceof ForbiddenError ||
      error instanceof NotFoundError;
    if (!terminal) throw new Error("Call save unavailable");
    await db.update(callSaves).set({ failedAt: new Date() }).where(pending);
    throw new PermanentJobError("Could not save this call");
  }
}
