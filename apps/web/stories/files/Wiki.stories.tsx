import { wikiSlug } from "@agenteschat/client/lib/wiki";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ORG_ID } from "../../test/fake-api";
import { dialogOpen, press } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Wiki",
  parameters: {
    covers: {
      route: "/org/$orgId/wiki",
      files: [
        "pages/WikiPage.tsx",
        "components/wiki/WikiReader.tsx",
        "components/wiki/WikiImport.tsx",
        "components/WikiGraph.tsx",
        "components/WikiEditor.tsx",
        "components/wiki/WikiAsk.tsx",
        "components/wiki/WikiBulk.tsx",
        "components/wiki/WikiProps.tsx",
        "components/wiki/WikiRichEditor.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const wiki = `/org/${ORG_ID}/wiki`;
const page = () => within(document.body);

/** The wiki's home: the page tree and what was edited lately. */
export const Home: StoryObj = screen(wiki, {});

/** No pages yet: the suggested structure. */
export const Empty: StoryObj = screen(wiki, {
  prepare: (api) => {
    api.wiki.tree = async () => [];
  },
});

/** A page, with its outline and the pages that mention it. */
export const Article: StoryObj = {
  ...screen(`${wiki}/overview`, {}),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/wiki/$slug" } },
};

/** A page opened for editing. */
export const Editing: StoryObj = screen(`${wiki}/overview`, {
  play: async () => {
    await press(/^Edit/);
    await page().findAllByRole("textbox", { name: "Title" }, { timeout: 5000 });
  },
});

/** On a narrow screen the page list and its search sit in a drawer, opened by a button shown only there. */
const openPagesDrawer = async () => {
  if (!window.matchMedia("(max-width: 900px)").matches) return;
  const [button] = await page().findAllByRole("button", { name: "Pages" }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  await waitFor(() => expect(document.querySelector(".wiki-nav")).toHaveAttribute("data-open"), { timeout: 5000 });
};

/** A page open for editing, then `after`. */
const editing = (after: () => Promise<void>) =>
  screen(`${wiki}/overview`, {
    play: async () => {
      await press(/^Edit/);
      await page().findAllByRole("textbox", { name: "Title" }, { timeout: 5000 });
      await after();
    },
  });

/** The editor's block menu: paragraph, headings, lists, task, callout, code. */
export const BlockMenu: StoryObj = editing(async () => {
  const [block] = await waitFor(
    () => {
      const found = [...document.querySelectorAll<HTMLElement>(".wiki-bar__block")];
      expect(found.length).toBeGreaterThan(0);
      return found;
    },
    { timeout: 5000 },
  );
  await userEvent.click(block as HTMLElement);
  await page().findByRole("menu", {}, { timeout: 5000 });
});

/** Ask an agent to change the page. */
export const AskAgent: StoryObj = editing(async () => {
  await press("Ask an agent");
  await dialogOpen("Ask an agent");
});

/** The page's folder, picked from a search. */
export const FolderPicker: StoryObj = editing(async () => {
  await press(/No folder/);
  await dialogOpen("Folder (optional)");
});

/** A link to a page nobody wrote yet. */
export const MissingPage: StoryObj = screen(`${wiki}/not-written-yet`, {});

/** The graph of linked pages. */
export const Graph: StoryObj = screen(wiki, {
  play: async () => {
    await press(/^(Graph|See the graph)/);
    await page().findByRole("img", { name: /Graph with/ }, { timeout: 5000 });
  },
});

/** A search that finds no page. */
export const NoMatch: StoryObj = screen(wiki, {
  play: async () => {
    await openPagesDrawer();
    const [search] = await page()
      .findAllByRole("searchbox", { name: "Search pages" }, { timeout: 5000 })
      .catch(() => page().findAllByPlaceholderText("Search pages"));
    await userEvent.type(search as HTMLElement, "zzzz-nothing");
    await expect(await page().findByText("No page with that name.", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** New page: the editor, its title still to write. */
export const NewPage: StoryObj = screen(wiki, {
  play: async () => {
    await press(/^New page/);
    await page().findAllByRole("textbox", { name: "Title" }, { timeout: 5000 });
  },
});

/** New page asked by a link to a page that does not exist (`?new=`): the editor with its title filled in. */
export const NewPageFromLink: StoryObj = screen(`${wiki}?new=Release%20checklist`, {
  play: async () => {
    await page().findByDisplayValue("Release checklist", {}, { timeout: 5000 });
  },
});

/** The trash, with a page deleted earlier. */
export const Trash: StoryObj = screen(wiki, {
  prepare: async (api) => {
    const old = await api.wiki.create(ORG_ID, {
      title: "Old onboarding",
      folder: "",
      tags: [],
      body: "# Old onboarding\n\nReplaced by [[Onboarding]].",
    });
    await api.wiki.remove(ORG_ID, old.slug);
  },
  play: async () => {
    await press(/Trash/);
    await expect((await page().findAllByText(/Trash/, {}, { timeout: 5000 }))[0]).toBeVisible();
  },
});

/** Every page selected, and Delete asks to confirm. */
export const DeleteSelected: StoryObj = screen(wiki, {
  play: async () => {
    await openPagesDrawer();
    await press("Select");
    await userEvent.click(await page().findByRole("checkbox", { name: "Select all" }, { timeout: 5000 }));
    const bar = await page().findByRole("toolbar", { name: /selected$/ }, { timeout: 5000 });
    await userEvent.click(await within(bar).findByRole("button", { name: "Delete" }));
    await dialogOpen();
  },
});

/** Import: Obsidian vaults and GitHub notes. */
export const Import: StoryObj = screen(wiki, {
  play: async () => {
    // Import is in the home's more menu.
    const head = document.querySelector(".ac-pagehead") as HTMLElement;
    await userEvent.click(await within(head).findByRole("button", { name: "More options" }, { timeout: 5000 }));
    await press(/Import/, "menuitem");
    await dialogOpen();
  },
});

const LONG_TITLE =
  "How every squad runs the quarterly planning, retrospectives and incident reviews across all time zones";

/** A page whose title does not fit. */
export const LongTitle: StoryObj = {
  ...screen(`${wiki}/${wikiSlug(LONG_TITLE)}`, {
    prepare: async (api) => {
      await api.wiki.create(ORG_ID, {
        title: LONG_TITLE,
        folder: "",
        tags: ["planning", "process", "a-very-long-tag-name-that-does-not-break"],
        body: "# Planning\n\nA paragraph with an unbreakable string: https://example.com/a/very/long/path/that/keeps/going/and/going/without/any/space/to/wrap/on.",
      });
    },
  }),
  tags: ["long-text"],
};
