import { nameWords } from "../connectors/classify";
import { type JsonSchema, validateJson } from "../tools/json-schema";
import { readName } from "./inventory";
import { day } from "./policy";

export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const records = (v: unknown) => array(v).filter(object);
const simple = (k: string) => k.toLowerCase().replace(/[-_]/g, "");
export const purposes = ["recent", "upcoming", "pending", "today"] as const;
export type Purpose = (typeof purposes)[number];
type Window = { now: Date; since: Date; zone: string };
const pageSize = 6;
export const outlookEvents = (name: string) => name === "OUTLOOK_LIST_EVENTS" || name === "OUTLOOK_GET_CALENDAR_VIEW";
// Whole events include HTML and attendees. The router can only return a preview of a large page.
const eventFields = ["id", "subject", "start", "end", "isCancelled", "sensitivity", "lastModifiedDateTime"];
export const queryTerms: Record<Purpose, string> = {
  recent: "recent",
  upcoming: "upcoming",
  pending: "pending",
  today: "today",
};

// Search terms, date ranges, result counts and read flags come from this code. No model arguments, links,
// tokens, conversation text, file paths, addresses or other services' identifiers can enter a tool input.
export function readInput(
  name: string,
  schema: JsonSchema,
  w: Window,
  purpose: Purpose,
  selected?: { field: string; id: string },
): JsonSchema | null {
  if (
    !readName(name) ||
    schema.type !== "object" ||
    (schema.properties !== undefined && !object(schema.properties)) ||
    (schema.required !== undefined &&
      (!Array.isArray(schema.required) || !schema.required.every((k) => typeof k === "string")))
  )
    return null;
  const properties = schema.properties ?? {};
  const input: JsonSchema = {};
  const required = new Set(array(schema.required));
  const words = nameWords(name);
  const upcoming = words.some((v) => ["calendar", "calendars", "events", "meetings", "appointments"].includes(v));
  const from = upcoming ? w.now : w.since,
    to = upcoming ? new Date(+w.now + 14 * day) : w.now;
  const gmail = name === "GMAIL_FETCH_EMAILS";
  for (const [field, rule] of Object.entries(properties)) {
    if (!object(rule) || !/^[a-zA-Z][\w-]{0,59}$/.test(field)) continue;
    const k = simple(field);
    if (selected?.field === field && /^[\w-]{1,120}$/.test(selected.id) && refType(field)) {
      if (rule.type === "integer" && /^-?\d+$/.test(selected.id) && Number.isSafeInteger(Number(selected.id)))
        input[field] = Number(selected.id);
      else input[field] = selected.id;
    } else if (["limit", "top", "pagesize", "maxresults", "perpage", "count", "maxitems", "numresults"].includes(k)) {
      const n = Math.min(pageSize, typeof rule.maximum === "number" ? rule.maximum : pageSize);
      input[field] = rule.type === "string" ? String(n) : n;
    } else if (
      [
        "timemin",
        "since",
        "startdate",
        "starttime",
        "startdatetime",
        "afterdate",
        "fromdate",
        "updatedmin",
        "createdafter",
        "enddate",
        "endtime",
        "todatetime",
        "enddatetime",
        "todate",
        "until",
        "timemax",
        "beforedate",
      ].includes(k)
    ) {
      const d = [
        "enddate",
        "endtime",
        "todatetime",
        "enddatetime",
        "todate",
        "until",
        "timemax",
        "beforedate",
      ].includes(k)
        ? to
        : from;
      input[field] = rule.format === "date" || k.endsWith("date") ? d.toISOString().slice(0, 10) : d.toISOString();
    } else if (k === "timezone") input[field] = outlookEvents(name) ? "UTC" : w.zone;
    else if (k === "select" && outlookEvents(name) && rule.type === "array") input[field] = [...eventFields];
    else if (k === "filter" && name === "OUTLOOK_LIST_EVENTS" && rule.type === "string")
      input[field] = `start/dateTime ge '${from.toISOString()}' and start/dateTime le '${to.toISOString()}'`;
    else if (
      [
        "includedeclinedinvites",
        "includedeleted",
        "includearchived",
        "includepayload",
        "includespamtrash",
        "includeattachments",
        "verbose",
        "markasread",
        "markread",
        "showdeleted",
        "includespam",
        "includetrash",
      ].includes(k)
    )
      input[field] = false;
    else if (k === "singleevents" && upcoming) input[field] = true;
    else if (gmail && k === "query") input[field] = `after:${Math.floor(+w.since / 1000)}`;
    else if (gmail && k === "labelids") input[field] = ["INBOX"];
    else if (k === "calendarid" && upcoming && required.has(field)) input[field] = "primary";
    else if (k === "userid" && gmail) input[field] = "me";
    else if (
      (k === "q" || k === "query" || k === "term" || k === "search" || k === "keyword" || k === "searchterm") &&
      required.has(field) &&
      words.some((v) => ["search", "find", "lookup"].includes(v))
    )
      input[field] = queryTerms[purpose];
  }
  if ([...required].some((k) => typeof k !== "string" || !Object.hasOwn(input, k))) return null;
  return validateJson(schema, input).length ? null : input;
}

// Some read operations need a local record id. It may only come from a matching live list
// on this very connection in this pass. No model-selected or cross-connector ids.
function refType(field: string) {
  const k = simple(field);
  return /^(?:adaccount|account|chat|project|workspace|calendar|page|board|folder|list|team|channel)id$/.test(k)
    ? k.slice(0, -2)
    : k === "account"
      ? k
      : null;
}
export function requiredParent(schema: JsonSchema) {
  const fields = array(schema.required).filter((f): f is string => typeof f === "string" && !!refType(f));
  if (fields.length !== 1 || !fields[0]) return null;
  const field = fields[0];
  return { field, type: refType(field) };
}
export function listsParent(name: string, type: string) {
  const words = nameWords(name);
  return words.includes("list") && words.join("").endsWith(`${type}s`);
}
export function localIds(data: unknown, type: string) {
  const root = object(data) ? [data.data, data.items, data.results, data[`${type}s`]].find(Array.isArray) : data;
  return [
    ...new Set(
      records(root)
        .slice(0, 12)
        .flatMap((item) => {
          const id = Object.entries(item).find(([k]) => simple(k) === `${type}id`)?.[1] ?? item.id;
          return (typeof id === "string" || Number.isSafeInteger(id)) && /^[\w-]{1,120}$/.test(String(id))
            ? [String(id)]
            : [];
        }),
    ),
  ];
}
