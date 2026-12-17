import type { Expression } from "@agenteschat/ui/agent/engine";
import { H, sceneDrawing, W } from "@agenteschat/ui/camera/scenes";
import { Canvas, createPicture, Picture, type SkPicture } from "@shopify/react-native-skia";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { Gaze } from "@/agent/AgentAvatar";
import { type CompiledOp, compile, RecordingContext } from "@/agent/recorder";
import { replay } from "@/agent/skia-ctx";
import { AgentFace } from "../shared/Face";

/**
 * An agent's camera on the phone: its room as two still pictures (what is behind it, and the desk in front) with its
 * live face between them, so it nods, looks and reacts as on every tile. The web draws the room alive on a canvas; here
 * the room holds still and only the face moves, which keeps a call light on a phone.
 */

/** Grid rows of the agent's body (46 of the room's 90), as the web's camera. */
const BODY = 46;

type Layers = { back: CompiledOp[]; front: CompiledOp[] };
const recorded = new Map<string, Layers>();

/** A room's still layers as drawing commands, recorded once per room. */
function layersOf(id: string): Layers {
  let l = recorded.get(id);
  if (!l) {
    const scene = sceneDrawing(id);
    const back = new RecordingContext();
    const g = back as unknown as CanvasRenderingContext2D;
    scene.far(g);
    scene.mid(g);
    const front = new RecordingContext();
    scene.front(front as unknown as CanvasRenderingContext2D);
    l = { back: compile(back.commands), front: compile(front.commands) };
    recorded.set(id, l);
  }
  return l;
}

/** The room scaled to cover `width` × `height` (cut at the sides or the top and bottom, never letterboxed). */
export function cameraFit(width: number, height: number, seat = 80) {
  const k = Math.max(width / W, height / H);
  const ox = (width - W * k) / 2;
  const oy = (height - H * k) / 2;
  return { k, ox, oy, face: { left: ox + (W / 2 - BODY / 2) * k, top: oy + (seat - BODY) * k, size: BODY * k } };
}

function pictureOf(ops: CompiledOp[], width: number, height: number, k: number, ox: number, oy: number): SkPicture {
  return createPicture(
    (canvas) => {
      canvas.translate(ox, oy);
      canvas.scale(k, k);
      replay(canvas, ops);
    },
    { width, height },
  );
}

/** A reaction the face can hold for a moment: the phone's room stays still, so the face carries it. */
const REACTION_FACE: Record<string, Expression> = {
  smile: "happy",
  laugh: "happy",
  chuckle: "happy",
  excited: "happy",
  proud: "happy",
  relieved: "happy",
  hello: "happy",
  goodbye: "happy",
  thumbs: "happy",
  clap: "happy",
  celebrate: "star",
  impressed: "star",
  idea: "star",
  surprised: "surprised",
  mindblown: "surprised",
  confused: "dizzy",
  hurt: "closed",
  sad: "closed",
  sympathetic: "closed",
  sleepy: "closed",
  yawn: "closed",
  embarrassed: "wink",
};
export const reactionFace = (id: string | undefined) => (id ? REACTION_FACE[id] : undefined);

export function AgentCamera({
  agentId,
  scene,
  width,
  height,
  thinking,
  gaze,
  expression,
}: {
  agentId: string;
  scene: string;
  width: number;
  height: number;
  thinking: boolean;
  gaze: Gaze | undefined;
  expression: Expression | undefined;
}) {
  const drawing = sceneDrawing(scene);
  const fit = cameraFit(width, height, drawing.seat);
  const pictures = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    const { k, ox, oy } = cameraFit(width, height);
    const l = layersOf(drawing.id);
    return {
      back: pictureOf(l.back, width, height, k, ox, oy),
      front: pictureOf(l.front, width, height, k, ox, oy),
    };
  }, [drawing.id, width, height]);
  if (!pictures) return null;
  return (
    <View style={[StyleSheet.absoluteFill, styles.room]} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.back} />
      </Canvas>
      <View style={[styles.face, { left: fit.face.left, top: fit.face.top }]}>
        <AgentFace
          agentId={agentId}
          size={Math.round(fit.face.size)}
          framed={false}
          aura={false}
          mode={thinking ? "think" : "idle"}
          gaze={gaze}
          expression={expression}
        />
      </View>
      <Canvas style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.front} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  room: { overflow: "hidden" },
  face: { position: "absolute" },
});
