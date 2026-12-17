/**
 * An agent's camera in a call: the rooms it can sit in and the reactions it can show, as data only (no drawing, so the
 * server and the settings read it without the camera's chunk). The English name and line of each room are what the
 * agent itself is told about its camera; the apps show the translated name (`agentPage.camera.scenes.<id>`).
 */

/** How the rooms are grouped in pickers, in order. */
export const CAMERA_KINDS = ["home", "offices", "studios", "cafes", "moving", "outside", "far", "weather"] as const;
export type CameraKind = (typeof CAMERA_KINDS)[number];

export interface CameraSceneMeta {
  id: string;
  kind: CameraKind;
  /** Roles it suits, for the default room (`defaultCameraScenes`). */
  tags: readonly string[];
  name: string;
  /** One sentence of what the camera shows, for the agent to know where it is. */
  line: string;
}

export const CAMERA_SCENES: readonly CameraSceneMeta[] = [
  {
    id: "office",
    kind: "home",
    tags: ["engineering", "product"],
    name: "Home office",
    line: "Afternoon sun through the blinds on the left, a second screen of code, a plant, coffee steaming.",
  },
  {
    id: "bedroom",
    kind: "home",
    tags: ["engineering", "content"],
    name: "Bedroom desk at night",
    line: "Rain on the window, fairy lights over the bed, a warm desk lamp on the right that flickers now and then.",
  },
  {
    id: "lounge",
    kind: "home",
    tags: ["strategy", "people"],
    name: "Lounge",
    line: "A sofa at dusk in front of a wall of glass over the city, a floor lamp on the left, tea on the low table.",
  },
  {
    id: "minimal",
    kind: "home",
    tags: ["design", "product"],
    name: "Bright minimal room",
    line: "A white room with a tall window on the left, soft clouds outside, a big leafy plant and a few pots on a floating shelf.",
  },
  {
    id: "attic",
    kind: "home",
    tags: ["writing", "research"],
    name: "Attic in the rain",
    line: "Under a sloped wooden roof, rain drumming on the skylight, a warm lamp and stacks of notebooks.",
  },
  {
    id: "retro",
    kind: "home",
    tags: ["support", "community"],
    name: "Retro den",
    line: "Wood panelling, an orange globe lamp, a sunset poster and an old TV humming with colour bars.",
  },
  {
    id: "night-desk",
    kind: "home",
    tags: ["engineering", "security"],
    name: "Desk by the city at night",
    line: "A dark room with a wide window on the city at night, a neon strip glowing pink and cyan, code on the second screen.",
  },
  {
    id: "jungle",
    kind: "home",
    tags: ["people", "growth"],
    name: "Room full of plants",
    line: "A sage green room overflowing with plants, vines hanging from the ceiling and a watering can on the desk.",
  },
  {
    id: "gamer",
    kind: "home",
    tags: ["community", "content"],
    name: "Gamer bedroom",
    line: "A purple room with an LED strip slowly changing colour, game posters, a headset on its stand and a glowing keyboard.",
  },
  {
    id: "sunrise",
    kind: "home",
    tags: ["assistant", "people"],
    name: "Bedroom at sunrise",
    line: "Early light through the window, the sun just up, an unmade bed with a cat asleep on it and an alarm clock.",
  },
  {
    id: "kitchen",
    kind: "home",
    tags: ["assistant", "ops"],
    name: "Kitchen table",
    line: "A bright kitchen with white tiles, a window over the sink, a kettle steaming and a bowl of fruit on the checked tablecloth.",
  },
  {
    id: "balcony",
    kind: "home",
    tags: ["marketing", "sales"],
    name: "Balcony at night",
    line: "Out on a balcony under the moon, the city twinkling below, string lights on the railing and a candle on the little table.",
  },
  {
    id: "garden",
    kind: "home",
    tags: ["people", "legal"],
    name: "Garden office",
    line: "A wooden shed at the end of the garden, the window open on flowers, a white fence and butterflies.",
  },
  {
    id: "office-rain",
    kind: "home",
    tags: ["writing", "engineering"],
    name: "Home office, rainy morning",
    line: "A cosy home office on a grey morning, rain running down the big window, a desk lamp on and tea steaming.",
  },
  {
    id: "open",
    kind: "offices",
    tags: ["product", "ops"],
    name: "Open office",
    line: "Rows of desks going back with teammates at their screens, a colleague walking by, light panels overhead.",
  },
  {
    id: "cowork",
    kind: "offices",
    tags: ["ops", "sales", "product"],
    name: "Coworking loft",
    line: "A brick loft with big factory windows, a long shared table of people on laptops, pendant lamps overhead.",
  },
  {
    id: "tidy",
    kind: "offices",
    tags: ["finance", "legal"],
    name: "Tidy office",
    line: "A calm, tidy office: binders in colour order, a framed chart going up, a wall clock ticking and a calculator by the papers.",
  },
  {
    id: "corner",
    kind: "offices",
    tags: ["strategy", "finance", "sales"],
    name: "Corner office",
    line: "A corner office high up, the city through two walls of glass, a dark wood desk, a globe and an award on the shelf.",
  },
  {
    id: "meeting",
    kind: "offices",
    tags: ["product", "strategy"],
    name: "Meeting room",
    line: "A small meeting room, a whiteboard of boxes and arrows with sticky notes, a screen cycling through slides.",
  },
  {
    id: "support",
    kind: "offices",
    tags: ["support", "community"],
    name: "Support desk",
    line: "A support floor, colleagues in headsets in their pods, a wall screen with the queue and a note saying be kind.",
  },
  {
    id: "servers",
    kind: "offices",
    tags: ["infra", "security", "engineering"],
    name: "Server room",
    line: "Between rows of server racks blinking green and amber, cold blue light, cable trays overhead and the hum of fans.",
  },
  {
    id: "studio",
    kind: "studios",
    tags: ["marketing", "content"],
    name: "Studio",
    line: "Foam panels lit from below in the agent's colour, an ON AIR light that comes on while it speaks, a boom mic in front.",
  },
  {
    id: "design",
    kind: "studios",
    tags: ["design", "brand"],
    name: "Design studio",
    line: "A white studio under a skylight, a pinboard of colour swatches and sketches, a drawing lamp and a big screen of shapes.",
  },
  {
    id: "recording",
    kind: "studios",
    tags: ["marketing", "content"],
    name: "Recording studio",
    line: "Behind a mixing desk with moving faders and VU meters, the glass of the vocal booth and its microphone behind.",
  },
  {
    id: "painter",
    kind: "studios",
    tags: ["content", "brand"],
    name: "Painter's loft",
    line: "A loft with a tall arched window, canvases on easels, paint splashed on the floor and brushes in a jar.",
  },
  {
    id: "garage",
    kind: "studios",
    tags: ["infra", "hardware", "ops"],
    name: "Garage workshop",
    line: "A garage turned workshop: a pegboard of tools, a red toolbox, a bulb swinging on its cord and the door half open to the drive.",
  },
  {
    id: "lab",
    kind: "studios",
    tags: ["data", "research"],
    name: "Lab",
    line: "A clean lab with teal tiles, flasks bubbling on the bench, a microscope and formulas on a little whiteboard.",
  },
  {
    id: "greenhouse",
    kind: "studios",
    tags: ["growth", "people"],
    name: "Greenhouse",
    line: "Inside a glass greenhouse on a sunny day, rows of seedlings and hanging pots, a bee looping between the flowers.",
  },
  {
    id: "cafe",
    kind: "cafes",
    tags: ["sales", "marketing", "assistant"],
    name: "Caf\u00e9",
    line: "A brick wall, a chalk menu, the espresso machine hissing behind the counter, pendant lamps that sway a little.",
  },
  {
    id: "terrace",
    kind: "cafes",
    tags: ["sales", "marketing"],
    name: "Caf\u00e9 terrace",
    line: "A caf\u00e9 table on the pavement under a striped awning, shops across the street, cars and people going by.",
  },
  {
    id: "diner",
    kind: "cafes",
    tags: ["support", "sales"],
    name: "Night diner",
    line: "A red booth in a diner at night, an OPEN sign buzzing in the rainy window, a milkshake on the table.",
  },
  {
    id: "teahouse",
    kind: "cafes",
    tags: ["people", "legal", "assistant"],
    name: "Tea house",
    line: "Paper screens glowing softly, bamboo swaying past an open panel, a bonsai and a teapot steaming on the low table.",
  },
  {
    id: "library",
    kind: "cafes",
    tags: ["research", "legal", "writing"],
    name: "Library",
    line: "Tall shelves of books floor to ceiling, a wooden ladder, a green banker's lamp on the reading table.",
  },
  {
    id: "bookshop",
    kind: "cafes",
    tags: ["writing", "content", "community"],
    name: "Bookshop",
    line: "A small bookshop, stacks of books on every surface, the shop window onto the street and a cat asleep on a pile.",
  },
  {
    id: "train",
    kind: "moving",
    tags: ["sales", "travel", "ops"],
    name: "Train window",
    line: "A seat by a train window, fields, trees and poles sliding past, a coffee rippling on the little table.",
  },
  {
    id: "subway",
    kind: "moving",
    tags: ["ops", "sales"],
    name: "Subway car",
    line: "A subway car under bright strip lights, poles and hand straps swaying, tunnel lights flashing past the dark windows.",
  },
  {
    id: "boat",
    kind: "moving",
    tags: ["ops", "travel"],
    name: "Boat cabin",
    line: "A wooden boat cabin, the sea rising and falling in the round porthole, a brass lantern swinging, a chart on the wall.",
  },
  {
    id: "plane",
    kind: "moving",
    tags: ["sales", "travel", "strategy"],
    name: "Plane window seat",
    line: "A window seat on a plane, clouds sliding below the wing, its light blinking, a drink on the tray table.",
  },
  {
    id: "rooftop",
    kind: "outside",
    tags: ["marketing", "community"],
    name: "Rooftop at dusk",
    line: "A garden on the roof, string lights coming on, pixel agents drifting by as clouds over the city.",
  },
  {
    id: "cabin",
    kind: "outside",
    tags: ["writing", "research"],
    name: "Cabin in the snow",
    line: "Log walls, snow falling past the window, a fire on the right that breathes warm light over the agent.",
  },
  {
    id: "mountain",
    kind: "outside",
    tags: ["research", "strategy"],
    name: "Mountain cabin",
    line: "A light wooden cabin with a big window on mountains, pine forest and a lake on a clear day, an eagle circling.",
  },
  {
    id: "beach",
    kind: "outside",
    tags: ["marketing", "brand", "community"],
    name: "Beach hut",
    line: "A straw beach hut open to the sea, a palm tree swaying, waves rolling in and a surfboard against the post.",
  },
  {
    id: "treehouse",
    kind: "outside",
    tags: ["community", "people", "content"],
    name: "Treehouse",
    line: "A plank treehouse among the leaves, branches swaying past the window, birds hopping, a lantern on a nail.",
  },
  {
    id: "desert",
    kind: "outside",
    tags: ["research", "strategy"],
    name: "Desert camp at dusk",
    line: "Inside an open tent at dusk, dunes going purple outside, the first stars, a campfire flickering to the right.",
  },
  {
    id: "ski",
    kind: "outside",
    tags: ["sales", "community"],
    name: "Ski lodge",
    line: "A ski lodge window on white slopes, a chairlift creeping up, skiers zigzagging down, skis crossed on the wall.",
  },
  {
    id: "lighthouse",
    kind: "outside",
    tags: ["security", "infra"],
    name: "Lighthouse",
    line: "The lamp room of a lighthouse at night, the beam sweeping over a dark sea, brass instruments and a logbook.",
  },
  {
    id: "observatory",
    kind: "far",
    tags: ["data", "research"],
    name: "Observatory",
    line: "Under an observatory dome, its slit open on a sky full of stars, the big telescope pointing up, star charts pinned.",
  },
  {
    id: "cockpit",
    kind: "far",
    tags: ["engineering", "infra", "strategy"],
    name: "Spaceship cockpit",
    line: "The cockpit of a small spaceship, stars streaming past the canopy, a planet off to the side, buttons blinking.",
  },
  {
    id: "underwater",
    kind: "far",
    tags: ["data", "research", "security"],
    name: "Underwater base",
    line: "A base on the sea floor, fish drifting past the round windows, bubbles rising, kelp swaying in blue light.",
  },
  {
    id: "moon",
    kind: "far",
    tags: ["engineering", "infra"],
    name: "Moon base",
    line: "A white module on the Moon, the grey plain and the Earth hanging in the black sky outside, a little rover crawling by.",
  },
  {
    id: "garden-rain",
    kind: "weather",
    tags: ["people", "legal"],
    name: "Garden office in the rain",
    line: "A wooden shed at the end of the garden, rain on the flowers outside the open window, a radiator ticking.",
  },
  {
    id: "terrace-night",
    kind: "weather",
    tags: ["sales", "marketing"],
    name: "Caf\u00e9 terrace at night",
    line: "A caf\u00e9 table on the pavement at night, lit windows across the street, string lights under the awning, cars going by.",
  },
  {
    id: "library-night",
    kind: "weather",
    tags: ["research", "legal", "writing"],
    name: "Library at night",
    line: "The library after closing, only the green banker's lamp on, the moon in the high window over shelves of books.",
  },
  {
    id: "corner-night",
    kind: "weather",
    tags: ["strategy", "finance", "sales"],
    name: "Corner office at night",
    line: "A corner office high up at night, the city lit below through two walls of glass, a desk lamp and a globe.",
  },
  {
    id: "train-night",
    kind: "weather",
    tags: ["sales", "travel", "ops"],
    name: "Train at night",
    line: "A night train, town lights streaking past the dark window, the carriage lamps warm, a coffee rippling on the table.",
  },
  {
    id: "beach-dawn",
    kind: "weather",
    tags: ["marketing", "brand", "community"],
    name: "Beach hut at sunrise",
    line: "A straw beach hut at sunrise, the sun just over the sea, waves rolling in and a surfboard against the post.",
  },
];

// Built on first use: nothing runs at import, so a bundle that imports one name here drops the rest.
let byId: Map<string, CameraSceneMeta> | undefined;
const scenesById = () => (byId ??= new Map(CAMERA_SCENES.map((s) => [s.id, s])));
export const cameraSceneMeta = (id: string | null | undefined) => (id ? scenesById().get(id) : undefined);
export const isCameraScene = (id: unknown): id is string => typeof id === "string" && scenesById().has(id);

/** The reactions a camera plays, as the voice service names them in its face events. */
export const CAMERA_REACTIONS = [
  "agree",
  "disagree",
  "unsure",
  "listen",
  "curious",
  "laugh",
  "chuckle",
  "surprised",
  "impressed",
  "confused",
  "sympathetic",
  "excited",
  "proud",
  "embarrassed",
  "apologetic",
  "relieved",
  "smile",
  "sad",
  "hurt",
  "focused",
  "typing",
  "reading",
  "other-screen",
  "thinking",
  "idea",
  "points",
  "coffee",
  "stretch",
  "yawn",
  "sleepy",
  "cold",
  "distracted",
  "hello",
  "goodbye",
  "thumbs",
  "clap",
  "celebrate",
  "facepalm",
  "sweat",
  "mindblown",
] as const;
export type CameraReaction = (typeof CAMERA_REACTIONS)[number];
export const isCameraReaction = (id: unknown): id is CameraReaction =>
  typeof id === "string" && (CAMERA_REACTIONS as readonly string[]).includes(id);

/** Words of a role (English, Portuguese, Spanish, accents dropped) → the room tags it fits. */
const ROLE_WORDS: readonly [RegExp, string][] = [
  [
    /\b(engineer|developer|dev|software|cod(e|ing)|programm|frontend|backend|fullstack|engenheir|desenvolvedor|programador|ingenier|desarrollador)/,
    "engineering",
  ],
  [/\b(infra|devops|sre|platform|cloud|sysadmin|reliability|plataforma)/, "infra"],
  [/\b(secur|secops|seguranca|seguridad)/, "security"],
  [/\b(data|analytics|analyst|bi|dados|datos|analista)/, "data"],
  [/\b(design|ux|ui|disen)/, "design"],
  [/\b(brand|marca)/, "brand"],
  [/\b(financ|accounting|contab|cfo|billing|fiscal|tax|impost)/, "finance"],
  [/\b(legal|lawyer|jurid|advogad|compliance|abogad)/, "legal"],
  [/\b(sales|vendas|ventas|comercial|sdr|bdr|vendedor|account exec)/, "sales"],
  [/\b(marketing|seo|ads)/, "marketing"],
  [/\b(growth|crescimento|crecimiento)/, "growth"],
  [/\b(content|conteudo|contenido|copy|social media|video)/, "content"],
  [/\b(writ|redator|redacao|escritor|editor|docs|documenta)/, "writing"],
  [/\b(support|suporte|soporte|helpdesk|customer success|atendimento|atencion)/, "support"],
  [/\b(research|pesquis|investiga|scien|cientista)/, "research"],
  [/\b(product|produto|producto|pm)\b/, "product"],
  [/\b(ops|operations|operac|logistic)/, "ops"],
  [/\b(people|hr|rh|recruit|recrut|talent|recursos humanos)/, "people"],
  [/\b(strateg|estrateg|ceo|founder|fundador|chief|diretor|director)/, "strategy"],
  [/\b(assistant|assistente|asistente|secretar|concierge|right hand)/, "assistant"],
  [/\b(community|comunidade|comunidad)/, "community"],
  [/\b(hardware|iot|robot)/, "hardware"],
  [/\b(travel|viag|viaje)/, "travel"],
];

/** The room tags an agent's free-text role fits (none for a role with none of the words). */
export function roleTags(role: string): Set<string> {
  const plain = role.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return new Set(ROLE_WORDS.filter(([re]) => re.test(plain)).map(([, tag]) => tag));
}

/** A stable number for an id (FNV-1a). */
function hashOf(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** The place a room shows, without its time of day or weather. */
const placeOf = (id: string) => id.replace(/-(night|rain|dawn)$/, "");

/**
 * The default room of each agent of a workspace, given in the order they were made (deleted ones too, so a deletion
 * never moves anyone): a place nobody before it has, one that suits its role when there is one, picked by a hash of
 * its id so it never changes on its own. Past the places, a time-of-day or weather variant; only past every room does
 * one repeat (the least used).
 */
export function defaultCameraScenes(agents: readonly { id: string; role: string }[]): string[] {
  const used = new Map<string, number>();
  const places = new Set<string>();
  return agents.map((a) => {
    const tags = roleTags(a.role);
    const free = CAMERA_SCENES.filter((s) => !places.has(placeOf(s.id)));
    const fits = free.filter((s) => s.tags.some((t) => tags.has(t)));
    const unused = CAMERA_SCENES.filter((s) => !used.has(s.id));
    const fewest = Math.min(...CAMERA_SCENES.map((s) => used.get(s.id) ?? 0));
    const least = CAMERA_SCENES.filter((s) => (used.get(s.id) ?? 0) === fewest);
    const pool = fits.length ? fits : free.length ? free : unused.length ? unused : least;
    const pick = pool[hashOf(a.id) % pool.length] as CameraSceneMeta;
    used.set(pick.id, (used.get(pick.id) ?? 0) + 1);
    places.add(placeOf(pick.id));
    return pick.id;
  });
}
