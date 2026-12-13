import type { ArtifactDetail, ArtifactFileContent } from "@agenteschat/client";
import { isPreviewImage, previewKind } from "@agenteschat/client/lib/files";
import { filePath } from "@agenteschat/client/lib/message-links";
import type { TFunction } from "i18next";
import type { Mark } from "@/components/live/media/marks";

export const sides = ["A", "B"] as const;
export type Side = (typeof sides)[number];
export type Pair<T> = Record<Side, T>;
export const other = (side: Side) => (side === "A" ? "B" : "A");
export type MediaFile = ArtifactDetail & { content: ArtifactFileContent };
export function usable(a: ArtifactDetail): a is MediaFile {
  return a.content.kind === "file" && (isPreviewImage(a.content) || previewKind(a.content.contentType) === "video");
}

export const tick = (seconds: number) => {
  const units = Math.max(0, Math.round(seconds * 100));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(units / 6000))}:${two(Math.floor(units / 100) % 60)}${units % 100 ? `.${two(units % 100)}` : ""}`;
};
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

/** B is offset seconds ahead of A. Only the interval both files contain can play in lockstep. */
export function interval(lengths: Pair<number>, side: Side, offset: number, linked: boolean) {
  const diff = side === "A" ? offset : -offset;
  const min = linked ? Math.max(0, -diff) : 0;
  const max = linked ? Math.min(lengths[side], lengths[other(side)] - diff) : lengths[side];
  return { min, max: Math.max(min, max) };
}
export function position(lengths: Pair<number>, side: Side, time: number, offset: number): Pair<number> {
  const { min, max } = interval(lengths, side, offset, true);
  const at = clamp(time, min, max);
  return side === "A" ? { A: at, B: at + offset } : { A: at - offset, B: at };
}
export interface Decision {
  side: Side;
  action: "keep" | "use" | "correct";
  from?: number;
  to?: number;
  mark?: Mark;
  note: string;
}
export function line(t: TFunction, decision: Decision) {
  const { side, action, from, to, mark, note } = decision;
  const percent = (v: number) => `${Math.round(v * 1000) / 10}%`;
  const area = mark
    ? `x ${percent(mark.x)}, y ${percent(mark.y)}${mark.w !== undefined && mark.h !== undefined ? ` → x ${percent(mark.x + mark.w)}, y ${percent(mark.y + mark.h)}` : ""}`
    : "";
  const span = from !== undefined ? `${tick(from)}${to !== undefined && to > from ? ` – ${tick(to)}` : ""}` : "";
  return [`${t(`reviewTools.${action}`)} ${side}`, span, area, note.trim()].filter(Boolean).join(" · ");
}
export const stamp = (a: MediaFile) => JSON.stringify([a.id, a.shownVersion, a.version, a.content.sha256]);
export function requestText(t: TFunction, org: string, files: Pair<MediaFile>, base: Side, items: readonly Decision[]) {
  return [
    ...sides.map((s) => {
      const a = files[s];
      return `${s} · ${a.title.replace(/[\r\n\t]/g, " ")} · v${a.shownVersion} · ${filePath(org, a.id, a.shownVersion)}`;
    }),
    "",
    t("reviewTools.baseLine", { side: base }),
    ...items.map((d) => `- ${line(t, d)}`),
    t("reviewTools.preserve", { side: base }),
  ].join("\n");
}
