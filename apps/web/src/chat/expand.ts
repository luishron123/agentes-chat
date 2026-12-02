import { createContext, useContext } from "react";

/**
 * Something a message carries, opened large in its conversation's place (the messages' area, under its header and
 * over its composer): an interactive panel, a live file to work on there (a document, a spreadsheet), or an agent's
 * page. The conversation it opens in
 * is the one its message is in: a channel, a DM or a thread's panel, each with its own.
 */
export type ExpandedItem =
  | {
      kind: "block";
      id: string;
      version?: number | undefined;
      /** The message that carries it: "Citar" on its words quotes that message's, as in the list. */
      messageId: string;
      /** Whether its words may be quoted, as in its message (`QuotableHere`): a saved message's, never one on its way. */
      quotable: boolean;
    }
  | {
      /** A live file as it is now, edited live there; "Citar" on its words quotes the file (its title, its link). */
      kind: "file";
      id: string;
      fileKind: ExpandableFileKind;
      /** The message that carries it. */
      messageId: string;
    }
  | {
      /** An agent's page (HTML) at the version its message names; "Citar" on its words quotes the page (its title, its link). */
      kind: "page";
      id: string;
      /** An older version the message names; none for the latest. */
      version?: number | undefined;
      /** The message that carries it. */
      messageId: string;
    };

/** The live files that open large in a conversation; the rest open on their own page. */
export const EXPANDABLE_FILE_KINDS = ["document", "spreadsheet"] as const;
export type ExpandableFileKind = (typeof EXPANDABLE_FILE_KINDS)[number];

export const expandableFileKind = (kind: string | null | undefined): kind is ExpandableFileKind =>
  (EXPANDABLE_FILE_KINDS as readonly string[]).includes(kind ?? "");

/**
 * Opens `item` large in this conversation; null where it can't (a phone's screen, anywhere outside a conversation),
 * where what opens it keeps its window (`useArtifactViewer`) or its page.
 */
export const ExpandInChatContext = createContext<((item: ExpandedItem) => void) | null>(null);

export const useExpandInChat = () => useContext(ExpandInChatContext);
