import { expect, test } from "bun:test";
import { CAMERA_KINDS, CAMERA_REACTIONS, CAMERA_SCENES, defaultCameraScenes, roleTags } from "../src/camera/catalog";
import { reactionIds, sceneIds } from "../src/camera/draw";

test("every room in the catalog is drawn, and every drawn room is in the catalog", () => {
  expect(new Set(sceneIds())).toEqual(new Set(CAMERA_SCENES.map((s) => s.id)));
  expect(CAMERA_SCENES).toHaveLength(56);
  expect(CAMERA_SCENES.every((s) => CAMERA_KINDS.includes(s.kind) && s.name && s.line)).toBe(true);
});

test("every reaction named is drawn", () => {
  expect(reactionIds()).toEqual([...CAMERA_REACTIONS]);
});

const crew = (n: number, roles = ["engineering", "infra", "design", "finance", "sales", "support"]) =>
  Array.from({ length: n }, (_, i) => ({
    id: `agent-${i}-${(i * 7919) % 1000}`,
    role: roles[i % roles.length] as string,
  }));

test("forty agents get forty different rooms, many suited to their role", () => {
  const agents = crew(40);
  const picks = defaultCameraScenes(agents);
  expect(new Set(picks).size).toBe(40);
  const suited = picks.filter((id, i) => {
    const tags = roleTags((agents[i] as { role: string }).role);
    return CAMERA_SCENES.find((s) => s.id === id)?.tags.some((t) => tags.has(t));
  });
  expect(suited.length).toBeGreaterThanOrEqual(18);
});

test("a room repeats only once every room is taken", () => {
  const picks = defaultCameraScenes(crew(70));
  expect(new Set(picks.slice(0, 56)).size).toBe(56);
  expect(new Set(picks).size).toBe(56);
});

test("an agent's room is stable: the same list gives the same rooms, and agents made later never move it", () => {
  const agents = crew(12);
  const first = defaultCameraScenes(agents);
  expect(defaultCameraScenes(agents)).toEqual(first);
  expect(defaultCameraScenes(crew(30)).slice(0, 12)).toEqual(first);
});

test("roles in any of the three languages find their rooms", () => {
  expect(roleTags("Engenheira de software")).toContain("engineering");
  expect(roleTags("Analista financiero")).toContain("finance");
  expect(roleTags("DevOps / SRE")).toContain("infra");
  expect(roleTags("Suporte ao cliente")).toContain("support");
  expect(roleTags("Chef").size).toBe(0);
});
