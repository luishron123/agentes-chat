import { createContext, useContext } from "react";

/**
 * Something a message carries, opened large in its conversation's place (the messages' area, under its header and
 * over its composer): an interactive panel today. The conversation it opens in is the one its message is in: a
 * channel, a DM or a thread's panel, each with its own.
 */
export interface ExpandedItem {
  kind: "block";
  id: string;
  version?: number | undefined;
  /** The message that carries it: "Citar" on its words quotes that message's, as in the list. */
  messageId: string;
  /** Whether its words may be quoted, as in its message (`QuotableHere`): a saved message's, never one on its way. */
  quotable: boolean;
}

/**
 * Opens `item` large in this conversation; null where it can't (a phone's screen, anywhere outside a conversation),
 * where what opens it keeps its window (`useArtifactViewer`).
 */
export const ExpandInChatContext = createContext<((item: ExpandedItem) => void) | null>(null);

export const useExpandInChat = () => useContext(ExpandInChatContext);
