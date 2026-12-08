/**
 * "/thread" at the start of a person's message in a channel's main timeline: the agents it reaches answer in the thread
 * under it (`agent_runs.reply_in_thread`, ADR 0214), as when the channel replies in threads, for that one message. The
 * command is taken off the words; `meta.askThread` keeps the ask.
 */
const THREAD_ASK = /^\/thread(?:\s+|$)/i;

/** The meta key a message asking for its answer in a thread carries. */
export const ASK_THREAD_META = "askThread";

/** `body` without a leading "/thread", and whether it had one. */
export function threadAsk(body: string): { body: string; asked: boolean } {
  const start = body.trimStart();
  const found = THREAD_ASK.exec(start);
  return found ? { body: start.slice(found[0].length), asked: true } : { body, asked: false };
}
