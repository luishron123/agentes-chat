/** A personal consultation is handed to one main composer, including when it is already mounted.
 * Never fall through to an agent's current named conversation, a thread or a different session. */
type Draft = { room: string; user: string; text: string };
let pending: Draft | undefined;
const listeners = new Map<string, (text: string) => void>();
const key = (user: string, room: string) => JSON.stringify([user, room]);

export function offerInitiativeDraft(value: Draft) {
  const take = listeners.get(key(value.user, value.room));
  pending = undefined;
  if (take) take(value.text);
  else {
    pending = value;
    setTimeout(() => {
      if (pending === value) pending = undefined;
    }, 15000);
  }
}
export function receiveInitiativeDraft(user: string, room: string, take: (text: string) => void) {
  const id = key(user, room);
  listeners.set(id, take);
  if (pending?.room === room && pending.user === user) {
    const { text } = pending;
    pending = undefined;
    take(text);
  }
  return () => {
    if (listeners.get(id) === take) listeners.delete(id);
  };
}
