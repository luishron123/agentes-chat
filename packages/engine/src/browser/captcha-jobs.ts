import type { CaptchaSolver, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import type { Judge } from "../judge";
import type { MachineCaller } from "../machine-hub";
import {
  BusyJobError,
  enqueue,
  isHandback,
  isRetryable,
  type JobContext,
  type JobHandlers,
  PermanentJobError,
} from "../outbox";
import { resumeRunWithResult } from "../run-resume";
import {
  advanceCaptchaAttempt,
  type CaptchaAttemptRow,
  type CaptchaRecoveryDeps,
  cancelCaptchaAttempt,
  createCaptchaFallback,
  endUnsubmittedCaptchaAttempt,
  getCaptchaAttempt,
  pollCaptchaAttempt,
} from "./captcha";
import { captchaFormOf, captchaInstruction, decideCaptchaSubmit } from "./captcha-decision";
import { captchaDisabledByManagedPolicy } from "./captcha-policy";
import { type CaptchaFreshRead, captchaAgentScope, captchaRunnerOperations } from "./captcha-runner";

export const CAPTCHA_POLL_JOB = "captcha.poll";
export const CAPTCHA_ADVANCE_JOB = "captcha.advance";
const { captchaAttempts } = schema;

export interface CaptchaJobDeps {
  db: Database;
  pubsub?: PubSub;
  hub: Pick<MachineCaller, "call">;
  solvers: Record<string, CaptchaSolver>;
  providerOrder(kind: CaptchaAttemptRow["kind"]): string[];
  freshRead(row: CaptchaAttemptRow, scope: Awaited<ReturnType<typeof captchaAgentScope>>): Promise<CaptchaFreshRead>;
  report?(
    provider: string,
    providerAttemptId: string,
    outcome: "accepted" | "rejected" | "unknown" | "unused" | "error",
  ): Promise<void>;
  /** Jev, which decides whether a solved challenge's form is sent (`decideCaptchaSubmit`); without it, a person does. */
  judge?: Judge;
  /** The decision's bound (`CAPTCHA_DECISION_TIMEOUT_MS` when absent). */
  decisionTimeoutMs?: number;
  now?: () => Date;
}

/**
 * The control the solving step sent the form through, by position only: the page's own labels never reach the note.
 */
function sentThrough(row: CaptchaAttemptRow): string {
  const control = row.descriptor.decision?.control;
  if (control === null) return "the form itself (it has no submit button)";
  if (typeof control !== "number") return "the chosen submit button";
  const count = captchaFormOf(row.descriptor.form)?.submits.length ?? 0;
  return count > 1 ? `submit button ${control + 1} of ${count} in the form` : "the form's submit button";
}

/**
 * Whether the target got the form: `appliedAt` is set just after the runner sent it; an attempt cut off while applying
 * can't say.
 */
function sentText(row: CaptchaAttemptRow): string {
  if (row.appliedAt) {
    return `The form was sent once by the solving step through ${sentThrough(row)}. It was not sent again: don't press its submit button yourself.`;
  }
  if (row.errorClass === "artifact_lost_on_recovery") {
    return "The form may have been sent once by the solving step (it was interrupted while sending). It was not sent again: read the page before sending anything.";
  }
  return "The form was not sent.";
}

export function captchaResultText(row: CaptchaAttemptRow): { content: string; isError: boolean } {
  if (row.state === "accepted") {
    const answered =
      row.descriptor.submission === "navigated"
        ? " by opening a new page"
        : row.descriptor.submission === "changed"
          ? " by changing the page"
          : "";
    const score = row.kind === "recaptcha_v3" ? " and its score meets this site's policy" : "";
    return {
      content: `The form was sent once by the solving step through ${sentThrough(row)}; the site answered${answered} and a fresh read confirms the page is still on ${row.origin} and its verification is gone${score}. That send was browser_solve's, made for you: don't send the form again. Read the page to see the site's answer before reporting it; ordinary approvals still apply.`,
      isError: false,
    };
  }
  const messages: Record<string, string> = {
    ...(row.state === "manual_required" ? manualText(row) : {}),
    score_too_low: "The verification score or action did not meet this site's policy.",
    rejected: "The target did not accept the automatic verification.",
    stale: row.appliedAt
      ? "The site's answer couldn't be confirmed."
      : "The challenge changed or its application expired. Detect it again before deciding whether to ask a person.",
    submit_unknown: "The provider outcome is uncertain and needs reconciliation; no second submission was made.",
    cancelled: "Automatic verification was cancelled.",
    budget_exceeded: "The workspace verification allowance is exhausted.",
  };
  return {
    content: `${sentText(row)} ${messages[row.state] ?? `Automatic verification could not complete (${row.state}).`} Use browser_read to check the page, then browser_ask_person if you still need help.`,
    isError: true,
  };
}

/** Why a solved challenge's form wasn't sent (`decision_<reason>`), for the agent. */
const DECISION_TEXT: Record<string, string> = {
  not_asked:
    "The verification was solved, but the request behind this task doesn't ask to send this form. If sending it is what's wanted, ask the person (browser_ask_person) or get their approval first.",
  other_action:
    "The verification was solved, but this form does something other than what the request behind this task asks. Ask the person before sending it.",
  ambiguous:
    "The verification was solved, but the form has more than one way to send it and the request doesn't say which. Ask the person which one.",
  no_instruction:
    "The verification was solved, but no person's request or routine brief behind this task says to send this form.",
  no_enabled_control:
    "The verification was solved, but every button that sends this form is disabled. Check the form with browser_read.",
  cancelled: "The verification was solved, but automatic verification was cancelled or turned off for this attempt.",
  too_long:
    "The verification was solved, but the request behind this task is too long to check whether it asks to send this form. Ask the person.",
  timeout: "The verification was solved, but checking whether the request asks to send this form took too long.",
  unavailable:
    "The verification was solved, but whether the request asks to send this form couldn't be checked right now.",
};

function manualText(row: CaptchaAttemptRow): Record<string, string> {
  const decided = row.errorClass?.startsWith("decision_") ? row.errorClass.slice("decision_".length) : null;
  const text = decided
    ? (DECISION_TEXT[decided] ??
      "The verification was solved, but whether to send the form couldn't be decided automatically.")
    : row.errorClass === "form"
      ? "The browser couldn't send the page's form through the chosen control (it changed or can't be used)."
      : row.errorClass === "verification_unclear"
        ? "The page didn't clearly show whether the site accepted it."
        : row.providerAttemptId && !row.appliedAt
          ? "The browser couldn't put the verification into the page."
          : null;
  return text ? { manual_required: text } : {};
}

type CaptchaFeedback = "accepted" | "rejected" | "unknown" | "unused" | "error";

/**
 * What the provider is told: `rejected` only when the target answered the submission with the challenge again (or a
 * low score), never for the browser's own failure (`error`) or an artifact the target never got (`unused`).
 */
export function captchaFeedback(row: CaptchaAttemptRow): CaptchaFeedback | null {
  if (row.state === "accepted") return "accepted";
  if (row.state === "rejected" || row.state === "score_too_low") return "rejected";
  if (row.state !== "stale" && row.state !== "manual_required") return null;
  // A restart mid-application can't say whether the form went.
  if (row.appliedAt || row.errorClass === "artifact_lost_on_recovery") return "unknown";
  return row.state === "stale" || row.errorClass === "form" || row.errorClass?.startsWith("decision_")
    ? "unused"
    : "error";
}

export async function resumeCaptchaRun(
  deps: Pick<CaptchaJobDeps, "db" | "pubsub">,
  row: CaptchaAttemptRow,
): Promise<void> {
  if (!row.runId) return;
  await resumeRunWithResult(deps.db, {
    runId: row.runId,
    waitId: row.id,
    result: captchaResultText(row),
    pubsub: deps.pubsub,
  });
}

export async function enqueueCaptchaAttempt(db: Database, row: CaptchaAttemptRow, delayMs = 0): Promise<void> {
  await enqueue(db, {
    orgId: row.orgId,
    kind: CAPTCHA_ADVANCE_JOB,
    payload: { orgId: row.orgId, attemptId: row.id },
    dedupeKey: `captcha.advance:${row.id}`,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 8,
  });
}

async function recoveryDeps(deps: CaptchaJobDeps, row: CaptchaAttemptRow): Promise<CaptchaRecoveryDeps> {
  const scope = await captchaAgentScope(deps.db, row.orgId, row.agentId);
  const runner = captchaRunnerOperations({ hub: deps.hub, freshRead: deps.freshRead });
  return {
    db: deps.db,
    solvers: deps.solvers,
    providerOrder: deps.providerOrder,
    decide: async (attempt) =>
      decideCaptchaSubmit(deps.judge, {
        orgId: attempt.orgId,
        agentId: attempt.agentId,
        runId: attempt.runId,
        pageUrl: attempt.pageUrl,
        instruction: await captchaInstruction(deps.db, attempt.orgId, attempt.agentId, attempt.runId),
        form: captchaFormOf(attempt.descriptor.form),
        ...(deps.decisionTimeoutMs ? { timeoutMs: deps.decisionTimeoutMs } : {}),
      }),
    apply: (attempt, artifact, submit) => runner.apply(attempt, scope, artifact, submit),
    verify: (attempt, applied) => runner.verify(attempt, scope, applied),
    ...(deps.now ? { now: deps.now } : {}),
  };
}

export async function runCaptchaJob(deps: CaptchaJobDeps, attemptId: string, orgId: string): Promise<void> {
  let row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (
    (await captchaDisabledByManagedPolicy(deps.db, orgId, row.origin, row.pageUrl)) &&
    ![
      "accepted",
      "manual_required",
      "failed",
      "expired",
      "cancelled",
      "rejected",
      "budget_exceeded",
      "stale",
      "score_too_low",
      "unsupported",
      "submit_unknown",
    ].includes(row.state)
  ) {
    const cancelling: CaptchaRecoveryDeps = {
      ...(await recoveryDeps(deps, row)),
      // An artifact the cancellation finds solved is never sent on a site the operator blocked.
      decide: async () => ({ outcome: "manual_required", reason: "cancelled" }),
    };
    row = await cancelCaptchaAttempt(cancelling, orgId, attemptId).catch(async () => {
      const [manual] = await deps.db
        .update(captchaAttempts)
        .set({
          state: "manual_required",
          errorClass: "operator_blocked",
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.orgId, orgId)))
        .returning();
      if (!manual) throw new NotFoundError("Verification attempt not found");
      return manual;
    });
    // A solved artifact the block kept from the page went unused; any other end isn't this branch's to report.
    if (row.errorClass === "decision_cancelled") await reportCaptcha(deps, row);
    await resumeCaptchaRun(deps, row);
    return;
  }
  if (
    [
      "accepted",
      "manual_required",
      "failed",
      "expired",
      "cancelled",
      "rejected",
      "budget_exceeded",
      "stale",
      "score_too_low",
      "unsupported",
    ].includes(row.state)
  ) {
    await resumeCaptchaRun(deps, row);
    return;
  }
  if (row.state === "submit_unknown" && !(row.provider && row.providerAttemptId)) {
    await resumeCaptchaRun(deps, row);
    return;
  }
  let retryInMs = 2_000;
  if (row.state === "submitted") {
    row = await pollCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId, (delayMs) => {
      retryInMs = delayMs;
    });
  } else row = await advanceCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId);
  if (row.state === "submitted") throw new BusyJobError("Verification provider is still working", retryInMs);
  if ((row.state === "failed" || row.state === "expired") && deps.providerOrder(row.kind)[row.attemptOrdinal + 1]) {
    const next = await createCaptchaFallback(await recoveryDeps(deps, row), orgId, row.id);
    await enqueueCaptchaAttempt(deps.db, next);
    return;
  }
  await reportCaptcha(deps, row);
  await resumeCaptchaRun(deps, row);
}

async function reportCaptcha(deps: Pick<CaptchaJobDeps, "report">, row: CaptchaAttemptRow): Promise<void> {
  const feedback = captchaFeedback(row);
  if (row.provider && row.providerAttemptId && feedback) {
    await deps.report?.(row.provider, row.providerAttemptId, feedback).catch(() => undefined);
  }
}

/** The provider's `report`, where its client has one (`CaptchaJobDeps.report`). */
export function captchaReporter(solvers: Record<string, CaptchaSolver>): NonNullable<CaptchaJobDeps["report"]> {
  return async (provider, providerAttemptId, outcome) => {
    const solver = solvers[provider];
    if (solver && "report" in solver && typeof solver.report === "function") {
      await solver.report(providerAttemptId, outcome);
    }
  };
}

/**
 * Tells the provider a cancellation found its artifact solved and never sent it (`unused`). Any other end is the job's
 * to report, once.
 */
export async function reportCancelledCaptcha(
  solvers: Record<string, CaptchaSolver>,
  row: CaptchaAttemptRow,
): Promise<void> {
  if (row.errorClass === "decision_cancelled") await reportCaptcha({ report: captchaReporter(solvers) }, row);
}

/**
 * `runCaptchaJob`, and when its job fails for good: an attempt no provider was sent ends as failed and its run gets
 * the result, instead of staying open (it would hold the agent's at-once limit and leave the run waiting).
 */
export async function runCaptchaJobOrGiveUp(
  deps: CaptchaJobDeps,
  attemptId: string,
  orgId: string,
  ctx: Pick<JobContext, "finalAttempt">,
): Promise<void> {
  try {
    await runCaptchaJob(deps, attemptId, orgId);
  } catch (error) {
    if (isHandback(error) || (!ctx.finalAttempt && isRetryable(error))) throw error;
    const row = await endUnsubmittedCaptchaAttempt(deps, orgId, attemptId, {
      state: "failed",
      errorClass: "advance_failed",
    }).catch(() => null);
    if (row?.completedAt) await resumeCaptchaRun(deps, row);
    throw error;
  }
}

export function captchaJobHandlers(deps: CaptchaJobDeps): JobHandlers {
  return {
    [CAPTCHA_ADVANCE_JOB]: async (job, ctx) => {
      if (!job.orgId || typeof job.payload.attemptId !== "string")
        throw new PermanentJobError("Invalid CAPTCHA attempt job");
      await runCaptchaJobOrGiveUp(deps, job.payload.attemptId, job.orgId, ctx);
    },
    [CAPTCHA_POLL_JOB]: async (job, ctx) => {
      if (!job.orgId || typeof job.payload.attemptId !== "string")
        throw new PermanentJobError("Invalid CAPTCHA poll job");
      await runCaptchaJobOrGiveUp(deps, job.payload.attemptId, job.orgId, ctx);
    },
  };
}
