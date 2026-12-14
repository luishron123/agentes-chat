import type { RunPosition } from "@agenteschat/client/lib/chat";
import { createContext, type ReactNode, useContext } from "react";
import type { ViewStyle } from "react-native";
import { corners, RADIUS } from "@/ui/radius";

/**
 * A card under someone else's words in a conversation of bubbles: a part of the same message, the one gap under the
 * part above it as every part of the message, on the cards' raised face with a hairline (never the bubble's gray) and
 * the bubbles' light edge over a background instead of a card's shadow (`useSurface`). Null elsewhere (a conversation
 * of lines, my own row, Atividade, Início).
 */
export interface BubblePart {
  /** The card's face: the raised surface, what fades into it or rings a face on it. */
  fill: string;
  edge: ViewStyle | null;
}
export const BubblePartContext = createContext<BubblePart | null>(null);
export const useBubblePart = () => useContext(BubblePartContext);

export const BUBBLE_RADIUS = RADIUS.xl;

/** Only the two corners facing another bubble in the same run tighten, on the speaker's side. */
export function bubbleCorners(run: RunPosition, mine: boolean) {
  const top = run === "mid" || run === "end" ? RADIUS.sm : BUBBLE_RADIUS;
  const bottom = run === "mid" || run === "start" ? RADIUS.sm : BUBBLE_RADIUS;
  return mine ? corners(BUBBLE_RADIUS, top, bottom, BUBBLE_RADIUS) : corners(top, BUBBLE_RADIUS, BUBBLE_RADIUS, bottom);
}

/** An attachment is a separate piece, with air on every side. Keep the cut corner for the other looks. */
export const BUBBLE_PART_CORNERS = bubbleCorners("solo", false);
export const MESSAGE_CARD_CORNERS = corners(RADIUS.sm, 24, 24, 24);
export const MY_BUBBLE_CORNERS = corners(24, RADIUS.sm, 24, 24);

/**
 * A message in bubbles with no words whose one card is a request (an approval, a question, a secret): its name (`who`)
 * leads the card's first line. Null elsewhere.
 */
export interface BubbleHead {
  /** The message's name line. */
  who: ReactNode;
}
export const BubbleHeadContext = createContext<BubbleHead | null>(null);
export const useBubbleHead = () => useContext(BubbleHeadContext);
