import { key, minute, type Profile } from "./policy";
export const INITIATIVE_JOB = "personal.check";
export const INITIATIVE_PUBLICATION = "personal.publish";
export function checkJob(profile: Profile, at: Date, trigger: "sweep" | "edit" | "turn" = "sweep") {
  const early = trigger !== "sweep";
  const { userId, agentId, orgId, generation, revision } = profile;
  const payload = { userId, agentId, generation, revision, early };
  return {
    orgId,
    kind: INITIATIVE_JOB,
    payload,
    runAt: at,
    maxAttempts: 3,
    // Merge nearby turns only while their 45-second delay is still pending, never with a settings save.
    dedupeKey:
      INITIATIVE_JOB +
      ":" +
      key(
        orgId,
        payload,
        trigger,
        early ? Math.floor(+at / (minute / 2)) : [profile.nextCheck?.toISOString(), Math.floor(+at / minute)],
      ),
  };
}
