import { CONFIDENTIAL_META_KEY } from "../confidential";
import type { McpCallResult } from "../connectors/mcp";
import { type Reading, signal } from "./native";
import { cleanText, day, hour, key, type Signal } from "./policy";
import { object, outlookEvents } from "./read-input";

function body(value: unknown) {
  if (!object(value)) return;
  if (
    value[CONFIDENTIAL_META_KEY] === true ||
    value.confidential ||
    (typeof value.sensitivity === "string" && /^(?:private|personal|confidential)$/i.test(value.sensitivity)) ||
    value.sealedBody ||
    value.isError === true ||
    value.successful === false ||
    value.success === false ||
    value.error ||
    (object(value._meta) && value._meta[CONFIDENTIAL_META_KEY] === true)
  )
    throw Error("restricted");
}

export function resultOf(result: McpCallResult): unknown {
  if (result.isError || result.meta?.[CONFIDENTIAL_META_KEY] === true || result.content.length > 1024 * 1024)
    throw Error("refused");
  let value: unknown = result.structuredContent ?? result.data;
  if (value == null) {
    try {
      value = JSON.parse(result.content);
    } catch {
      if (/^\s*[[{]/.test(result.content)) throw Error("incomplete");
      value = result.content;
    }
  }
  body(value);
  return value;
}
const unsafe =
  /(?:\b(?:authorization|one.time.password|security code|verification code|código de (?:acesso|verificação)|bearer|password|passcode|senha|token|otp|api[_ -]?key|secret|ignore (?:all|previous)|ignore (?:as|todas)|system prompt|private key)\b|-----BEGIN)/i;
const brief = (s: string) =>
  unsafe.test(s)
    ? ""
    : cleanText(
        s
          .slice(0, 2400)
          .replace(/<[^>]{1,900}>/g, " ")
          .replace(/(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+\.[\w.-]+|[\w-]{36,}|(?:\d[ -]?){9,}/gi, " "),
        480,
      );
const flat = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (!object(v)) return "";
  const s = v.snippet ?? v.body ?? v.plain_text ?? v.text ?? v.dateTime ?? v.date;
  return typeof s === "string" ? s : "";
};
const time = (v: unknown) => {
  if (typeof v === "number") return v > 1e11 ? v : v * 1000;
  const s = flat(v);
  return /^\d{10,13}$/.test(s)
    ? timeNumber(s)
    : /^(?:\d{4}-\d\d-\d\d|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),)/i.test(s)
      ? Date.parse(s)
      : NaN;
};
const timeNumber = (s: string) => Number(s) * (s.length === 10 ? 1000 : 1);
// A Graph dateTime without an offset is a wall clock reading. Only use it when the response
// confirms the UTC requested in readInput. Never infer the person's timezone from the server.
function outlookTime(value: unknown) {
  if (!object(value) || typeof value.dateTime !== "string") return NaN;
  const s = value.dateTime;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)?$/.test(s)) return NaN;
  if (/(?:Z|[+-]\d\d:\d\d)$/.test(s)) return Date.parse(s);
  return value.timeZone === "UTC" ? Date.parse(`${s}Z`) : NaN;
}

function outlookSummary(row: Record<string, unknown>) {
  if (
    row.sensitivity !== "normal" ||
    row.isCancelled !== false ||
    typeof row.subject !== "string" ||
    !row.subject.trim()
  )
    return null;
  const start = outlookTime(row.start);
  const end = outlookTime(row.end);
  if (!(end > start)) return null;
  return {
    id: row.id,
    subject: row.subject,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    updatedAt: row.lastModifiedDateTime,
  };
}
const selected = [
  "subject",
  "title",
  "name",
  "summary",
  "status",
  "state",
  "due",
  "dueDate",
  "due_date",
  "start",
  "end",
  "location",
  "date",
  "change",
  "priority",
  "value",
  "unit",
  "count",
  "amount",
  "currency",
  "reason",
  "description",
  "preview",
  "snippet",
  "message",
  "text",
  "messageText",
  "content",
  "body",
];
function excerpt(row: Record<string, unknown>) {
  const pieces = [...new Set(selected.map((k) => flat(row[k])).filter(Boolean))];
  if (pieces.some((v) => unsafe.test(v))) return "";
  return cleanText(pieces.map(brief).filter(Boolean).join(" · "), 480);
}

function page(data: unknown, depth = 0): unknown[] {
  if (depth > 4) return [];
  body(data);
  if (Array.isArray(data)) return data;
  if (!object(data)) return typeof data === "string" && data.trim() ? [data] : [];
  for (const field of [
    "messages",
    "events",
    "results",
    "items",
    "records",
    "files",
    "tasks",
    "pages",
    "rows",
    "issues",
    "data",
    "response",
    "output",
    "result",
  ]) {
    const v = data[field];
    if (Array.isArray(v) || object(v)) return page(v, depth + 1);
  }
  if (Array.isArray(data.value)) return data.value;
  const entries = Object.entries(data).find(
    ([k, v]) =>
      Array.isArray(v) &&
      !/headers|addresses|attachments|files?|credentials|secrets|users|tokens|accounts|participants|links/i.test(k),
  );
  return entries && Array.isArray(entries[1]) ? entries[1] : [data];
}

/** Every vendor result is untrusted data. Keep short excerpts in this pass only. A hash of the
 * connection, subaccount and vendor reference identifies an observation across checks. */
export function observations(data: unknown, name: string, scope: string, now: Date, since: Date): Reading {
  const rows = page(data);
  const output = new Map<string, Signal>();
  let partial = object(data) && !!data["@odata.nextLink"];
  for (const v of rows.slice(0, 12)) {
    if (typeof v !== "string" && !object(v)) {
      partial = true;
      continue;
    }
    const raw = object(v) ? v : { text: v };
    try {
      body(raw);
    } catch {
      partial = true;
      continue;
    }
    if (raw.deleted || raw.trashed || raw.isDraft || raw.cancelled || raw.isCancelled || raw.from === "the bot")
      continue;
    const row: Record<string, unknown> | null = outlookEvents(name) ? outlookSummary(raw) : raw;
    if (!row) continue;
    const labels = Array.isArray(raw.labelIds) ? raw.labelIds : [];
    if (labels.some((x) => ["TRASH", "DRAFT", "SPAM", "SENT"].includes(String(x)))) continue;
    const stamp = time(
      row.messageTimestamp ??
        row.internalDate ??
        row.receivedDateTime ??
        row.last_edited_time ??
        row.updatedAt ??
        row.updated_at ??
        row.modifiedTime ??
        row.timestamp ??
        row.at ??
        row.createdAt ??
        row.created_at,
    );
    const future = time(row.start);
    const inbox = /email|inbox|mail.*message/i.test(name);
    if (inbox && (!Number.isFinite(stamp) || stamp < +since || stamp > +now)) continue;
    if (Number.isFinite(stamp) && stamp < +since && !(future > +now)) continue;
    if (Number.isFinite(future) && (future < +now || future > +now + 14 * day)) continue;
    const snippet = excerpt(row);
    if (!snippet) continue;
    const at = Number.isFinite(stamp) && stamp <= +now ? new Date(stamp) : now;
    const id = flat(row.messageId ?? row.id ?? row.eventId ?? row.message_id ?? row.key) || key(snippet);
    const ref = key(scope, id);
    output.set(
      ref,
      signal("tools", ref, name, at, +now + 2 * hour, {
        external: true,
        scope,
        snippet,
        version: key(ref, snippet, Number.isFinite(stamp) ? stamp : null),
      }),
    );
  }
  return { signals: [...output.values()].slice(0, 8), partial: partial || rows.length > 12 };
}
