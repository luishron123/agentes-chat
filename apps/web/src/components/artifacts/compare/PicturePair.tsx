import { Button, Input, Segmented, Spinner } from "@agenteschat/ui";
import { type PointerEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DraftMark } from "@/components/live/media/DraftMark";
import { type Mark, markOf } from "@/components/live/media/marks";
import "../../live/media/media.css";
import { usePreviewUrl } from "../FileView";
import { clamp, type MediaFile, type Pair, type Side, sides } from "./decision";

interface Point {
  x: number;
  y: number;
}
interface Zone {
  side: Side;
  mark: Mark;
}
interface Commands {
  side: Side;
  choose: (s: Side) => void;
  mark: Zone | null;
  area: (v: Zone | null) => void;
  jump: Point;
  setJump: (p: Point) => void;
  mode: "area" | "pan";
  zoom: number;
}
export function PicturePair({
  files,
  header,
  ...actions
}: Pick<Commands, "side" | "choose" | "mark" | "area"> & {
  files: Pair<MediaFile>;
  header: (s: Side) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(1);
  const [jump, setJump] = useState({ x: 0.5, y: 0.5 });
  const [mode, setMode] = useState<Commands["mode"]>("area");
  return (
    <>
      <div className="compare-grid">
        {sides.map((s) => (
          <section className="compare-side" key={s} data-active={actions.side === s}>
            {header(s)}
            <div className="compare-screen">
              <Picture file={files[s]} name={s} {...actions} jump={jump} setJump={setJump} zoom={zoom} mode={mode} />
            </div>
          </section>
        ))}
      </div>
      <div className="compare-bar">
        <Segmented
          label={t("reviewTools.detail")}
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "area", label: t("reviewTools.area") },
            { value: "pan", label: t("reviewTools.pan") },
          ]}
        />
        <Input
          className="compare-slider"
          type="range"
          aria-label={t("reviewTools.zoom")}
          min={1}
          max={5}
          step={0.25}
          value={zoom}
          onChange={(e) => {
            const box = actions.mark?.mark;
            if (box && mode === "area") setJump({ x: box.x + (box.w ?? 0) / 2, y: box.y + (box.h ?? 0) / 2 });
            setZoom(Number(e.currentTarget.value));
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("reviewTools.resetZoom")}
          title={t("reviewTools.resetZoom")}
          onClick={() => {
            setZoom(1);
            setJump({ x: 0.5, y: 0.5 });
          }}
        >
          {zoom}×
        </Button>
        {actions.mark && (
          <Button variant="ghost" size="sm" onClick={() => actions.area(null)}>
            {t("reviewTools.clearMark")}
          </Button>
        )}
      </div>
    </>
  );
}

function Picture({
  file,
  name,
  choose,
  mark,
  area,
  jump,
  setJump,
  zoom,
  mode,
}: Commands & { file: MediaFile; name: Side }) {
  const { t } = useTranslation();
  const image = usePreviewUrl(file.id, file.shownVersion, file.content.contentType, true);
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ id: number; start: Point; origin: Point; box: DOMRect } | null>(null);
  const update = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const point = { x: e.clientX, y: e.clientY };
    if (mode === "area") {
      const next = markOf(d.start, point, d.box);
      if (next) area({ side: name, mark: next });
    } else if (zoom > 1) {
      const k = zoom / (zoom - 1);
      setJump({
        x: clamp(d.origin.x - (k * (point.x - d.start.x)) / d.box.width, 0, 1),
        y: clamp(d.origin.y - (k * (point.y - d.start.y)) / d.box.height, 0, 1),
      });
    }
  };
  if (failed || image.failed) return <span role="alert">{t("artifacts.notFound")}</span>;
  if (!image.url) return <Spinner />;
  return (
    <div
      className="compare-picture"
      data-mode={mode}
      style={{ transform: `scale(${zoom})`, transformOrigin: `${jump.x * 100}% ${jump.y * 100}%` }}
      onPointerDown={(e) => {
        if (e.button !== 0 || (!e.isPrimary && e.isPrimary !== undefined)) return;
        const box = e.currentTarget.getBoundingClientRect();
        if (!box.width || !box.height) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        choose(name);
        drag.current = { id: e.pointerId, start: { x: e.clientX, y: e.clientY }, box, origin: jump };
        update(e);
      }}
      onPointerMove={update}
      onPointerUp={(e) => {
        update(e);
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      <img alt={file.title} src={image.url} draggable={false} onError={() => setFailed(true)} />
      {mark?.side === name && <DraftMark mark={mark.mark} />}
    </div>
  );
}
