/**
 * The ways every story is pictured: each theme on a desktop and on a phone. A story tagged `long-text` is also pictured
 * in German on a phone, the language whose words run longest.
 *
 * A story tagged `fixed-size` draws a window of its own size (the desktop app's), the same picture at every width: it is
 * pictured on a desktop only, and in German there too when it is also `long-text`. A story tagged `one-theme` draws the
 * same in light and dark (colours of its own): it is pictured light only. A dark mode also sets the system's dark mode.
 */
export type Mode = {
  id: string;
  theme: "light" | "dark";
  width: number;
  height: number;
  scale: number;
  touch: boolean;
  locale: string;
};

const desktop = { width: 1280, height: 800, scale: 1, touch: false, locale: "en" } as const;
const phone = { width: 390, height: 844, scale: 2, touch: true, locale: "en" } as const;

export const MODES: Mode[] = [
  { id: "light-1280", theme: "light", ...desktop },
  { id: "dark-1280", theme: "dark", ...desktop },
  { id: "light-390", theme: "light", ...phone },
  { id: "dark-390", theme: "dark", ...phone },
];

export const LONG_TEXT: Mode = { id: "de-390", theme: "light", ...phone, locale: "de" };
const LONG_TEXT_DESKTOP: Mode = { id: "de-1280", theme: "light", ...desktop, locale: "de" };

export function modesFor(tags: string[]) {
  const fixed = tags.includes("fixed-size");
  const modes = MODES.filter(
    (m) => (!fixed || m.width === desktop.width) && (!tags.includes("one-theme") || m.theme === "light"),
  );
  if (!tags.includes("long-text")) return modes;
  return [...modes, fixed ? LONG_TEXT_DESKTOP : LONG_TEXT];
}
