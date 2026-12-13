import { type ApiClient, type ArtifactDetail, keys, type Message } from "@agenteschat/client";
import { artifactRefs } from "@agenteschat/client/lib/artifacts";
import { hasThumbnail } from "@agenteschat/client/lib/files";
import type { QueryClient } from "@tanstack/react-query";

export function pictureSources(api: ApiClient, orgId: string, id: string, version: number, alone: boolean) {
  const src = api.artifacts.thumbUrl(orgId, id, { version, width: 480 });
  const large = api.artifacts.thumbUrl(orgId, id, { version, width: 960 });
  return { sizes: alone ? "400px" : "206px", srcSet: `${src} 480w, ${large} 960w`, src };
}

// Only on a real opening, just after the first authorized read. One small preview can travel while the
// conversation's code and layout settle. The exact same native image request draws the tile. No blob,
// stored URL or out-of-band cache that could survive losing access, and never a video's bytes here.
export function startPicture(qc: QueryClient, api: ApiClient, orgId: string, channelId: string, rows: Message[]) {
  if (typeof Image === "undefined" || typeof api.artifacts.thumbUrl !== "function") return;
  if (
    typeof navigator !== "undefined" &&
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
  )
    return;
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 2); i--) {
    const row = rows[i];
    if (!row || row.channelId !== channelId || row.threadId || row.local) continue;
    const refs = artifactRefs(row.meta);
    for (const { id, version, deleted, contentType } of refs.slice(0, 2)) {
      if (deleted || !version || !Number.isSafeInteger(version) || version < 1) continue;
      const detail = qc.getQueryData<ArtifactDetail>(keys.artifact(orgId, id, version));
      const type = detail ? (detail.content.kind === "file" ? detail.content.contentType : null) : contentType;
      if (typeof type !== "string" || !hasThumbnail(type)) continue;
      const { sizes, srcSet, src } = pictureSources(api, orgId, id, version, refs.length === 1);
      const img = new Image();
      img.fetchPriority = "high";
      img.decoding = "async";
      img.sizes = sizes;
      img.srcset = srcSet;
      img.src = src;
      return;
    }
  }
}
