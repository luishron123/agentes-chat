import { notionPageId } from "@agenteschat/extensions/proactivity";
import { z } from "zod";
import type { McpCallResult } from "../connectors/mcp";
import { type Reading, signal } from "./native";
import { cleanText, hour, key } from "./policy";

const page = z.object({
  id: z.string().optional(),
  url: z.string().optional(),
  title: z.string().trim().min(1).max(2000),
  metadata: z.object({ type: z.literal("page"), last_edited_time: z.string().optional() }).optional(),
  type: z.literal("page").optional(),
  object: z.literal("page").optional(),
  text: z.string().optional(),
  page_last_edited_at: z.string().optional(),
  last_edited_time: z.string().optional(),
  lastEditedTime: z.string().optional(),
  truncated: z.boolean().optional(),
  unknown_block_count: z.number().optional(),
  archived: z.boolean().optional(),
  in_trash: z.boolean().optional(),
});

/** Page tasks are pages too. Read metadata, never comments, attachments, nested pages or arbitrary data sources.
 * A matching identity is mandatory. Do not interpret a status property as proof that the person's goal was met. */
export function pageReading(
  result: Pick<McpCallResult, "content" | "isError" | "structuredContent">,
  account: string,
  expected: string,
  now: Date,
): Reading {
  if (result.isError || result.content.length > 1024 * 1024) throw Error("page");
  const p = page.parse(result.structuredContent ?? JSON.parse(result.content));
  if (
    (!p.metadata && !p.type && !p.object) ||
    (!p.url && !p.id) ||
    (p.url && notionPageId(p.url) !== expected) ||
    (p.id && notionPageId(p.id) !== expected)
  )
    throw Error("page");
  if (p.archived || p.in_trash) return { signals: [] };
  const rawTime = p.page_last_edited_at ?? p.last_edited_time ?? p.lastEditedTime ?? p.metadata?.last_edited_time;
  const edited = rawTime && z.iso.datetime({ offset: true }).safeParse(rawTime).success ? new Date(rawTime) : null;
  // The fetch envelope carries a request timestamp. Hash only the page's actual properties/content sections.
  const body = p.text?.slice(0, 1024 * 1024) ?? "";
  const blocks = ["properties", "content"].map((name) => {
    const from = body.indexOf(`<${name}>`),
      to = body.indexOf(`</${name}>`, from);
    return from >= 0 && to > from ? body.slice(from, to) : "";
  });
  const incomplete = !!p.truncated || !!p.unknown_block_count;
  if (!edited && (!blocks.some(Boolean) || incomplete)) return { signals: [], partial: true };
  const title = cleanText(p.title, 150),
    ref = key(account, expected);
  return {
    partial: incomplete,
    signals: [
      signal("notion", ref, title, edited ?? now, +now + 2 * hour, {
        external: true,
        scope: account,
        state: "file",
        version: key(ref, title, edited?.toISOString() ?? blocks),
      }),
    ],
  };
}
