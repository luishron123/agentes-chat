import type { Channel, ChannelMember } from "@agenteschat/client";
import type { Expression } from "@agenteschat/ui/agent/engine";

/**
 * The conversation's header on the phone: who it is with on top (a DM's agent, its own body; a channel's members), its
 * name and its line in a pill under it. Its decisions as values, so they are tested without the screen.
 */

/** The most members a channel's header shows; the count is in the name's line ("10 members"), so no "+N" tile. */
export const MEMBERS_SHOWN = 3;

/**
 * A channel row already has its people (apart from me) and agents. Use them for the first paint only,
 * never to decide access or actions. Older servers may list only agents. For a large group its two
 * lists cannot tell which three joined first, so let the roster pick the faces.
 */
export function openingMembers(
  channel: Pick<Channel, "isMember" | "createdByUserId" | "personIds" | "personCount" | "agentIds" | "agentCount">,
  me: string | null,
): { count: number; faces: ChannelMember[] } | undefined {
  const { agentIds, personIds, agentCount, personCount } = channel;
  if (!channel.isMember || !agentIds || !personIds || agentCount === undefined || personCount === undefined)
    return undefined;
  const count = 1 + personCount + agentCount;
  const faces: ChannelMember[] = [];
  if (me && count <= MEMBERS_SHOWN && personCount === personIds.length && agentCount === agentIds.length) {
    const people = [me, ...personIds];
    // The creator normally joined first. A creator who has left isn't in the list.
    for (const id of people) {
      if (id === channel.createdByUserId) faces.unshift({ type: "person", id });
      else faces.push({ type: "person", id });
    }
    for (const id of agentIds) faces.push({ type: "agent", id });
  }
  return { count, faces };
}

/** A member's tile in a channel's header: on iOS's bar over the name, on Android's before "⋮" (its 48 row). */
export const MEMBER_TILE = { ios: 36, android: 30 } as const;

/** A narrow outline in the page color separates the portraits, including over a wallpaper. */
export const MEMBER_RIM = 2;
/** Leave the middle of each face and its initials visible, including the two behind the centre portrait. */
const memberStep = (tile: number) => tile - 1;

/** Who a channel's header shows: the first `shown`, in the roster's order. */
export function membersRow<T>(roster: readonly T[], shown = MEMBERS_SHOWN): T[] {
  return roster.slice(0, Math.max(0, shown));
}

/** iOS draws the middle portrait on the navigation bar, above the name. Leave its place in the row behind it. */
export function memberLayers<T>(roster: readonly T[]) {
  const back = membersRow<T | null>(roster);
  const front = back.length === 3 ? back[1] : null;
  if (front != null) back[1] = null;
  return { back, front };
}

/** The same footprint is reserved by the toolbar and used by the press target. */
export function membersWidth(faces: number, tile: number): number {
  return faces > 0 ? tile + 2 * MEMBER_RIM + (faces - 1) * memberStep(tile) : 0;
}

/** A shallow arc of portraits. Keep the pixels upright and move the middle portrait a little higher and forward. */
export function memberPosition(index: number, count: number, tile: number) {
  const center = (count === 3 && index === 1) || (count === 1 && tile === MEMBER_TILE.ios);
  return { left: index * memberStep(tile), bottom: center ? 4 : 0, zIndex: center ? 1 : 0 };
}

/** The faces an agent makes, one per tap, when its body in its DM's header is tapped. */
export const TAP_FACES: readonly Expression[] = ["happy", "wink", "heart", "surprised"];

/** The face for a body's `tap`th tap (from 0): round and round the list. */
export function tapFace(tap: number): Expression {
  const n = TAP_FACES.length;
  return TAP_FACES[((Math.trunc(tap) % n) + n) % n] ?? "happy";
}

/** How long a tapped agent holds its face, looking at you, before it rests again. */
export const TAP_HOLD_MS = 1300;

/** iOS's bar row under the status bar: its buttons and its title (who the conversation is with) stand in it. */
export const BAR_ROW = 44;

/** The middle face reaches the glass while keeping its crown at the top of the row. */
export const FRONT_TILE = BAR_ROW - 2 * MEMBER_RIM;

/**
 * The DM's agent stands this far below the bar's row (its box overflows the row), so its feet meet the name's pill.
 */
export const BODY_BELOW_ROW = 4;

/**
 * The pill with the name under who it is with: as tall as a bar's small control, and `below` from the conversation's
 * first line.
 */
export const NAME_PILL = { height: 32, below: 8 } as const;

/** Room for the blur to fade under the name, including the clear end of the gradient. */
export const TOP_EDGE_REACH = 44;

/** The list's first row starts this far below the floating header. */
export const LIST_TOP_GAP = 8;

/** A thread's two lines fill the navigation bar. Hide scrolling text through the whole bar, then fade
 * across the gap before the first message. DMs and channels keep their longer blur under the portraits. */
export function headerFade(header: number, statusBar: number, thread: boolean) {
  if (!header) return { band: 0, hold: 0 };
  const band = header + (thread ? LIST_TOP_GAP : TOP_EDGE_REACH);
  return { band, hold: (thread ? header : statusBar) / band };
}

/** Three points of the side portraits go under the glass. The middle portrait sits the same distance over it. */
export const MEMBER_NAME_TOP = BAR_ROW - MEMBER_RIM - 3;

/** Measure from the safe area so the portraits and glass meet even when the navigation bar changes height. */
export const nameTopOf = (statusBar: number, members = false) =>
  statusBar + (members ? MEMBER_NAME_TOP : BAR_ROW + BODY_BELOW_ROW);

/** How much more room than the bar's the conversation keeps on top, so it starts under the name's pill. */
export const nameDropOf = (statusBar: number, barHeight: number, members = false) =>
  Math.max(0, nameTopOf(statusBar, members) + NAME_PILL.height + NAME_PILL.below - barHeight);

/** Keep the straight part of the glass over both outside faces, clear of Back and More on short screens. */
export function memberNameWidth(available: number) {
  const maxWidth = Math.max(0, available);
  return { minWidth: Math.min(maxWidth, membersWidth(MEMBERS_SHOWN, MEMBER_TILE.ios) + NAME_PILL.height), maxWidth };
}
