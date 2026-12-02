import type { BlockPart, BlockSpec, ImagePart } from "@agenteschat/ui/blocks/spec";
import {
  type ArtifactActor,
  type ArtifactDeps,
  createFileArtifact,
  dropUnshownPictures,
  getArtifact,
} from "./artifacts";
import { ValidationError } from "./errors";
import { rasterPicture, SVG_TYPE, sanitizeSvg } from "./live/svg";
import { fetchWebPicture, type WebPictureDeps } from "./live/web-pictures";
import { outboundRefusal } from "./outbound";
import type { ToolContext } from "./tools/types";

/**
 * The pictures of a block (an `image` part), made the workspace's own before the block is kept: a picture on the web
 * (`url`) is downloaded by the server through the public-address guard (ADR 0196 §8) into a picture file of the
 * conversation, kept out of the Drive and of the reply's files (it shows in the block); a picture file the agent
 * names (`file`) must be one it reads, and is pinned at the version it has now. So the apps only ever draw the
 * workspace's files, under each person's own access, and nobody's browser reaches a third party's address.
 */

/** Pictures a block may show as they are stored: what every app draws (an SVG from the web is drawn as a PNG first). */
const SHOWN_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export interface BlockImagesDeps {
  artifacts: ArtifactDeps;
  web?: WebPictureDeps;
}

/** What was brought in, for the agent: where, and the file it can name next time. */
export interface BroughtImage {
  at: string;
  file: string;
  from: string | null;
}

/** Every image part of `parts`, with where it is (`parts[2].parts[0]`), in the spec's order. */
function imagesOf(parts: BlockPart[], at = "parts"): { part: ImagePart; at: string }[] {
  return parts.flatMap((p, i) => {
    const here = `${at}[${i}]`;
    if (p.type === "image") return [{ part: p, at: here }];
    return "parts" in p && p.parts ? imagesOf(p.parts, `${here}.parts`) : [];
  });
}

const fileName = (base: string, contentType: string) => {
  const slug =
    base
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .toLowerCase()
      .slice(0, 48)
      .replace(/-+$/, "") || "picture";
  return `${slug}.${EXTENSIONS[contentType] ?? "png"}`;
};

/**
 * The spec with every image part naming a picture file at a version (`file`, `version`, no `url`), and what was brought
 * in. Refused, saying which part and why, when a picture can't be downloaded or isn't one the agent reads.
 */
export async function bringBlockImages(
  deps: BlockImagesDeps,
  ctx: ToolContext,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  spec: BlockSpec,
): Promise<{ spec: BlockSpec; brought: BroughtImage[]; made: string[] }> {
  const images = imagesOf(spec.parts);
  if (images.length === 0) return { spec, brought: [], made: [] };
  // The same address twice in one block is brought once.
  const downloads = new Map<string, Promise<{ id: string; version: number; from: string }>>();
  const bring = (url: string, part: ImagePart) => {
    let p = downloads.get(url);
    if (!p) {
      p = download(deps, ctx, actor, url, part);
      downloads.set(url, p);
    }
    return p;
  };
  const settled = await Promise.allSettled(
    images.map(async ({ part, at }): Promise<BroughtImage> => {
      try {
        if (part.url) {
          const file = await bring(part.url, part);
          delete part.url;
          part.file = file.id;
          part.version = file.version;
          return { at, file: file.id, from: file.from };
        }
        const id = part.file as string;
        const a = await getArtifact(deps.artifacts, actor, ctx.orgId, id, part.version).catch(() => null);
        const type = a?.content.kind === "file" ? a.content.contentType.split(";")[0]?.trim().toLowerCase() : "";
        if (!a || !type || !SHOWN_TYPES.has(type)) {
          throw new ValidationError(
            a
              ? `${id} isn't a picture file (PNG, JPEG, WebP or GIF)`
              : `there is no picture file ${id} you can read${part.version ? ` at version ${part.version}` : ""}`,
          );
        }
        part.version = a.shownVersion;
        return { at, file: id, from: null };
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        throw new ValidationError(`${at}: ${why}`, "block.image");
      }
    }),
  );
  // Every download has ended by now (each part waited on its own): what was made is known in full.
  const made = [
    ...new Set(
      (await Promise.allSettled(downloads.values())).flatMap((d) => (d.status === "fulfilled" ? [d.value.id] : [])),
    ),
  ];
  const refused = settled.find((s) => s.status === "rejected");
  if (refused) {
    // The block isn't kept, so the pictures already brought for it would stay behind shown nowhere.
    await dropUnshownPictures(deps.artifacts, ctx.orgId, made).catch(() => undefined);
    throw refused.reason;
  }
  const brought = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  return { spec, brought, made };
}

async function download(
  deps: BlockImagesDeps,
  ctx: ToolContext,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  url: string,
  part: ImagePart,
): Promise<{ id: string; version: number; from: string }> {
  // An address may not carry what the run read in private (ADR 0117), checked before anything is asked of the web.
  const refusal = await outboundRefusal(ctx, url);
  if (refusal) throw new ValidationError(refusal.content);
  const picture = await fetchWebPicture(url, deps.web, ctx.signal);
  let bytes = picture.bytes;
  let contentType = picture.contentType;
  if (contentType === SVG_TYPE) {
    const raster = await rasterPicture({ bytes: sanitizeSvg(picture.bytes).bytes, contentType: SVG_TYPE });
    if (!raster) throw new ValidationError("an SVG from the web can't be shown in a block: give a PNG, JPEG or WebP");
    bytes = raster.bytes;
    contentType = raster.contentType;
  }
  if (!SHOWN_TYPES.has(contentType)) throw new ValidationError("give a PNG, JPEG, WebP or GIF picture");
  const host = new URL(picture.url).host;
  const title = (part.alt || part.caption || host).slice(0, 200);
  const file = await createFileArtifact(deps.artifacts, actor, ctx.orgId, {
    title,
    name: fileName(part.alt || part.caption || host, contentType),
    bytes,
    contentType,
    byProduct: true,
    inDrive: false,
    note: `From ${picture.url.slice(0, 400)}`,
  });
  return { id: file.id, version: file.version, from: host };
}
