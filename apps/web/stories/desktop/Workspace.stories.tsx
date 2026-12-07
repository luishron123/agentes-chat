import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ADA_ID, ENG_ID, ORG_ID, screen } from "../app";
import { dialogOpen, press, rightClick } from "../plays";
import { edited, openNav } from "../shell/shell";

// The workspace in the desktop app's main window: the page draws the window's title bar (desktop.css), with room for
// a Mac's window buttons, which the system draws over its left end and no picture shows.
const meta = {
  title: "Desktop/Web app/Workspace",
  tags: ["fixed-size"],
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      desktop: [
        "routes/org.$orgId.tsx#OrgLayout",
        "pages/ChannelPage.tsx#ChannelView",
        "components/WebPush.tsx#PushAskInline",
        "components/Sidebar.tsx#SettingsEntry",
        "components/Sidebar.tsx#WorkspaceMenu",
        "components/Sidebar.tsx#WorkspaceMenuOptions",
        "components/Sidebar.tsx#MenuWorkspaces",
        "css/:root",
        "css/html[data-desktop=mac]:not([data-fullscreen], :fullscreen)",
        "css/html[data-desktop]",
        "css/.titlebar",
        "css/(min-width: 761px) html[data-desktop] .titlebar",
        "css/(min-width: 761px) html[data-desktop]",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar :is(.sidebar__col, .sidebar__main)",
        "css/(min-width: 761px) html[data-desktop] .shell .workspace-sky--side",
        "css/(min-width: 761px) html[data-desktop] .shell .workspace-sky--side > .ac-sky, :root:has(.sidebar[data-layout=column][data-rail=true]) .workspace-sky--bar > .ac-sky",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar[data-layout=column] .workspace-sky--side",
        "css/(min-width: 761px) html[data-desktop] .shell .sidebar[data-layout=column] > .sidebar__col",
        "css/.workspace-sky--bar",
        "css/.workspace-sky--bar.workspace-sky--rail",
        "css/:root:has(.sidebar[data-layout=column]) .workspace-sky--bar",
        "css/:root:has(.sidebar[data-layout=column]) .workspace-sky--bar.workspace-sky--rail",
        "css/.titlebar__nav",
        "css/html[data-desktop] .shell",
        "css/html[data-desktop] :is(.sidebar__collapse, .sidebar__head-collapse)",
        "css/html[data-fullscreen], html[data-desktop=windows], html[data-desktop=linux]",
        "css/html[data-desktop-renderer=cpu], html[data-desktop-renderer=cpu] [data-theme]",
        "css/html[data-desktop-renderer=cpu] *, html[data-desktop-renderer=cpu] *::before, html[data-desktop-renderer=cpu] *::after",
        "css/components/computer/computer.css (min-width: 721px) html[data-desktop] .ac-dialog.cmp-dialog:not(.is-full)",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/c/${ENG_ID}`;
const page = () => within(document.body);
const personal = edited((s) => {
  const org = s.me?.organizations[0];
  if (org) org.mode = "personal";
});

/** A team's workspace on a Mac: the sidebar toggle, back and forward in the bar, the workspace's sky behind them. */
export const TitleBar: StoryObj = screen(path, { desktop: {} });
TitleBar.name = "Title bar with window buttons";

/** One person's own workspace: its sidebar has no tool column, so the bar's sky is the sidebar's width. */
export const PersonalWorkspace: StoryObj = screen(path, { state: personal, desktop: {} });
PersonalWorkspace.name = "Title bar over a personal workspace";

/**
 * Windows keeps the system's own title bar above the page: no room for window buttons in the page's. A Mac's window in
 * full screen draws the same, its buttons hidden.
 */
export const Windows: StoryObj = screen(path, { desktop: { platform: "windows" } });
Windows.name = "Title bar on Windows";

/** Linux painting in software: glass turns solid (a menu over the messages, no blur) and the skies stand still. */
export const Linux: StoryObj = screen(path, {
  desktop: { platform: "linux" },
  play: async () => {
    const message = await waitFor(() => {
      const row = document.querySelector(".ac-msg");
      if (!row) throw new Error("no message");
      return row;
    });
    await rightClick(message);
    await expect((await page().findAllByRole("menuitem", {}, { timeout: 5000 }))[0]).toBeVisible();
  },
});
Linux.name = "Painted in software on Linux";

const toggleSidebar = async () => {
  const toggle = await waitFor(() => {
    const button = document.querySelector<HTMLElement>(".titlebar [data-sidebar-toggle]");
    if (!button) throw new Error("no sidebar toggle in the title bar");
    return button;
  });
  const before = toggle.getAttribute("aria-expanded");
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).not.toBe(before));
};

/** The bar's sidebar button folds the sidebar to its column. */
export const SidebarToggled: StoryObj = screen(path, { desktop: {}, play: toggleSidebar });
SidebarToggled.name = "Sidebar toggled from the title bar";

/** The same in a personal workspace: the sidebar folds to its icon rail. */
export const PersonalSidebarToggled: StoryObj = screen(path, { state: personal, desktop: {}, play: toggleSidebar });
PersonalSidebarToggled.name = "Personal sidebar toggled from the title bar";

/** The settings tile: the workspace's settings, or This Mac's, which the app draws in its own layer. */
export const SettingsTile: StoryObj = screen(path, {
  desktop: {},
  play: async () => {
    await openNav();
    const [tile] = await page().findAllByRole("button", { name: "Settings" }, { timeout: 5000 });
    await userEvent.click(tile as HTMLElement);
    await expect(await page().findByText("This Mac", {}, { timeout: 5000 })).toBeVisible();
  },
});
SettingsTile.name = "Settings tile with This Mac";

/** The same on the server the app runs on this Mac: "This server", its settings being the server's too. */
export const SettingsTileServerHere: StoryObj = screen(path, {
  desktop: { status: { local: true } },
  play: async () => {
    await openNav();
    const [tile] = await page().findAllByRole("button", { name: "Settings" }, { timeout: 5000 });
    await userEvent.click(tile as HTMLElement);
    await expect(await page().findByText("This server", {}, { timeout: 5000 })).toBeVisible();
  },
});
SettingsTileServerHere.name = "Settings tile on the server this Mac runs";

/** The workspace menu lists the workspaces of every server the app knows, by server. */
export const WorkspaceMenu: StoryObj = screen(path, {
  desktop: {
    status: { local: true },
    workspaces: [
      {
        server: "https://agentes.example.com",
        signedIn: true,
        orgs: [
          { id: "org-north", name: "North Studio", logo: null, unread: 3, waiting: 1 },
          { id: "org-labs", name: "Labs", logo: null, unread: 0, waiting: 0 },
        ],
      },
      { server: "https://team.example.com", signedIn: false, orgs: [] },
    ],
  },
  play: async () => {
    await openNav();
    const [button] = await page().findAllByRole("button", { name: "Acme workspace menu" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByText("North Studio", {}, { timeout: 5000 })).toBeVisible();
  },
});
WorkspaceMenu.name = "Workspace menu with other servers";

/** The agent's computer: its window centres in the room under the title bar, not in the whole window. */
export const ComputerWindow: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}`, {
  desktop: {},
  play: async () => {
    await press("Open");
    await dialogOpen();
  },
});
ComputerWindow.name = "The agent's computer under the title bar";
