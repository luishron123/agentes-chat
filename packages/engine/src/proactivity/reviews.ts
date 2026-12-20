import { and, type Executor, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { type InitiativePanel, type Rating, ratings } from "@agenteschat/extensions/proactivity";
import { forPerson } from "./access";
import { ownItem } from "./items";
import { day, effectOf, type Item, key, type Person, type Profile } from "./policy";
import { record } from "./service";

const { initiativeDecisions: ledger, initiativeItems: items } = schema;
const subject = (item: Item) => key("rating", effectOf(item));

/** An explicit rating is independent of more/less, consent, completion and the interruption allowance.
 * Keep only the latest choice per occurrence and mode. No new job or model call on a rating. */
export async function rate(tx: Executor, profile: Profile, item: Item, now: Date, value: Rating, category: string) {
  const topic = subject(item);
  await tx
    .delete(ledger)
    .where(
      and(
        forPerson(ledger, profile),
        eq(ledger.simulated, profile.mode === "observe"),
        eq(ledger.topic, topic),
        inArray(ledger.reason, ratings),
      ),
    );
  if (value !== "unrated") await record(tx, profile, now, value, topic, category);
  await tx
    .update(items)
    .set({ revision: sql`${items.revision}+1` })
    .where(ownItem(profile, item.id));
}

export async function activeRatings(db: Executor, who: Person, simulated: boolean, active: Item[]) {
  const ids = new Map(active.map((i) => [subject(i), i.id]));
  const received = new Map<string, Rating>();
  if (!ids.size) return received;
  const rows = await db
    .select({ topic: ledger.topic, rating: ledger.reason })
    .from(ledger)
    .where(and(forPerson(ledger, who), eq(ledger.simulated, simulated), inArray(ledger.reason, ratings)));
  for (const row of rows) {
    const id = ids.get(row.topic);
    if (id) received.set(id, row.rating as Rating);
  }
  return received;
}

/** Only the member's last seven days. An unreviewed alert is never scored by inference. */
export async function recentReports(db: Executor, who: Person, now: Date): Promise<InitiativePanel["reports"]> {
  return db
    .select({
      simulated: ledger.simulated,
      alerts: sql<number>`count(${ledger.effect})::int`,
      topics: sql<number>`(count(distinct ${ledger.topic}) filter (where ${ledger.effect} is not null))::int`,
      resolved: sql<number>`(count(*) filter (where ${ledger.reason}='resolve'))::int`,
      helpful: sql<number>`(count(*) filter (where ${ledger.reason}='helpful'))::int`,
      unneeded: sql<number>`(count(*) filter (where ${ledger.reason}='unneeded'))::int`,
      missed: sql<number>`(count(*) filter (where ${ledger.reason}='missed'))::int`,
      meanMinutes: sql<number | null>`floor(avg(${ledger.secondsLeft})/60)::int`,
    })
    .from(ledger)
    .where(
      and(
        forPerson(ledger, who),
        gte(ledger.createdAt, new Date(+now - 7 * day)),
        inArray(ledger.reason, ["sent", "wouldSend", "resolve", ...ratings]),
      ),
    )
    .groupBy(ledger.simulated)
    .orderBy(ledger.simulated);
}
