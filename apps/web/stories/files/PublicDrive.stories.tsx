import type { Meta, StoryObj } from "@storybook/react-vite";
import { I18nextProvider } from "react-i18next";
import { loadI18n } from "@/i18n";
import { PublicDriveListing } from "@/public-drive/PublicDrive";

const meta = {
  title: "Web/Files/Public Drive",
  parameters: { layout: "fullscreen", covers: { files: ["public-drive/PublicDrive.tsx"] } },
  loaders: [async () => ({ i18n: await loadI18n("en") })],
} satisfies Meta;
export default meta;

const files = ["Summer reel.mp4", "Production calendar.xlsx", "Color palette.png", "Schedule.txt"].map((name, i) => ({
  key: String(i),
  name,
  title: name,
  path: i === 3 ? ["Scripts"] : [],
  size: [67_556_173, 35_000, 264_000, 1_200][i] ?? 100,
  preview: false,
  media: null,
}));
function story(available: boolean, expiresAt: string | null = "2030-04-05T15:00:00.000Z"): StoryObj {
  return {
    render: (_args, { loaded }) => (
      <I18nextProvider i18n={loaded.i18n}>
        <PublicDriveListing
          api="/api/public-drive/example"
          data={available ? { single: false, files, expiresAt } : null}
        />
      </I18nextProvider>
    ),
  };
}

export const SharedFiles = story(true);
export const UntilRevoked = story(true, null);
export const Unavailable = story(false);
