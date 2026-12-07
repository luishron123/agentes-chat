import "../../../apps/web/src/styles.css";
import type { Preview } from "@storybook/react-vite";
import { LOCALE_CODES } from "../../../packages/i18n/src/locale";
import { switchTheme } from "../../../packages/ui/src/theme";

const preview: Preview = {
  parameters: { layout: "padded" },
  globalTypes: {
    theme: {
      description: "Theme",
      toolbar: { title: "Theme", icon: "mirror", items: ["light", "dark"], dynamicTitle: true },
    },
    // Read by the web app's screens (apps/web/stories/app.tsx); the capture sets it for a `long-text` story.
    locale: {
      description: "Language of the app's screens",
      toolbar: { title: "Language", icon: "globe", items: LOCALE_CODES, dynamicTitle: true },
    },
  },
  initialGlobals: { theme: "light", locale: "en" },
  decorators: [
    (Story, { globals }) => {
      switchTheme(globals.theme === "dark" ? "dark" : "light");
      return <Story />;
    },
  ],
};

export default preview;
