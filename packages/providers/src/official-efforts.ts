import { boundedFetch } from "./custom";
import { STANDARD_EFFORTS } from "./model-limits";
import type { ListedModel, ListedProvider } from "./provider-models";

/**
 * Some model lists omit reasoning levels. Only supplement a model the key actually listed.
 * Public documentation is data, never instructions. No API key, query, user id, custom host,
 * redirect or private model name leaves the server. A page can neither enable a paid mode
 * nor alter prices, defaults, routing or authorization.
 */
const GOOGLE = "https://aistudio.google.com/docs/thinking";
const OPENAI = "https://developers.openai.com/api/docs/models/";
const TTL = 15 * 60_000;
const levels = (values: string[]) => STANDARD_EFFORTS.filter((e) => values.includes(e));

function googleTable(page: string) {
  const out = new Map<string, string[]>();
  let table = false;
  for (const line of page.split("\n")) {
    if (!line.trim().startsWith("|")) {
      table = false;
      continue;
    }
    const columns = line
      .split("|")
      .slice(1, -1)
      .map((v) => v.replaceAll("`", "").trim().toLowerCase());
    if (columns[0] === "model" && columns[2] === "levels supported") table = true;
    if (!table || !columns[0]?.match(/^gemini-[a-z0-9.-]{1,90}$/) || !columns[2]) continue;
    const found = levels(columns[2].split(",").map((s) => s.trim()));
    if (found.length) out.set(columns[0], found);
  }
  return out;
}

function openaiLevels(id: string, page: string) {
  if (!page.split("\n").some((s) => s.trim() === `Model ID: \`${id}\``)) return [];
  for (const paragraph of page.split(/\n\s*\n/)) {
    if (paragraph.length > 1200 || /chat completions|rejects|unsupported|not support/i.test(paragraph)) continue;
    const sentence = paragraph.replace(/\[([^\]]{1,80})\]\([^)]{1,240}\)/g, "$1").replace(/\s+/g, " ");
    const names = /reasoning[ .]effort`?[,]? (?:supports|choose|accepts|can be set to) ([^.]{1,260})/i.exec(
      sentence,
    )?.[1];
    if (!names) continue;
    const found = levels([...names.matchAll(/`([a-z]+)`/g)].map((m) => m[1] ?? ""));
    if (found.length > 1) return found;
  }
  return [];
}

/** Shared between credential refreshes, including simultaneous ones. Limit outbound work and memory. */
export function officialEfforts(http: typeof fetch, now = Date.now) {
  const get = boundedFetch(http, { maxBytes: 256 * 1024, timeoutMs: 4000 });
  const pages = new Map<string, { at: number; pending: Promise<string> }>();
  function read(url: string, ttl = TTL) {
    const cached = pages.get(url);
    if (cached && now() - cached.at < ttl) return cached.pending;
    if (pages.size >= 48) pages.delete(pages.keys().next().value as string);
    const pending = get(url, {
      headers: { accept: "text/markdown" },
      redirect: "error",
      credentials: "omit",
    })
      .then(async (r) => {
        if (!r.ok || !/^text\/(?:markdown|plain)\b/i.test(r.headers.get("content-type") ?? "")) {
          await r.body?.cancel();
          return "";
        }
        return r.text();
      })
      .catch(() => "");
    pages.set(url, { at: now(), pending });
    return pending;
  }

  return async (provider: ListedProvider, models: ListedModel[]) => {
    const missing = models.filter((m) => m.efforts === undefined);
    if (!missing.length) return;
    if (provider === "gemini") {
      const byId = googleTable(await read(GOOGLE));
      for (const m of missing) {
        const found = byId.get(m.id === "gemini-4-helium" ? "gemini-helium" : m.id);
        if (found) m.efforts = found;
      }
    } else if (provider === "openai") {
      const index = await read(`${OPENAI}all.md`);
      const publicIds = new Set(
        [...index.matchAll(/\]\(\/api\/docs\/models\/((?:gpt-|o\d)[a-z0-9.-]{1,80})\.md\)/g)].map((match) => match[1]),
      );
      const candidates = missing.filter((m) => publicIds.has(m.id));
      // Favor new entries. Keep each pass bounded even if the provider grows its list substantially.
      const uri = (id: string) => `${OPENAI}${id}.md`;
      candidates.sort((a, b) => (pages.get(uri(a.id))?.at ?? 0) - (pages.get(uri(b.id))?.at ?? 0));
      const batch = candidates.slice(0, 4);
      await Promise.all(
        batch.map(async (m) => {
          const found = openaiLevels(m.id, await read(uri(m.id), 6 * 60 * 60_000));
          if (found.length) m.efforts = found;
        }),
      );
    }
  };
}
