import type { ApiClient, ArtifactContent } from "@agenteschat/client";
import type { StoryObj } from "@storybook/react-vite";
import { setMermaidRenderer } from "@/components/artifacts/Mermaid";
import type { FakeState } from "../../test/fake-api";
import { ENG_ID, ORG_ID, screen } from "../app";

type Options = NonNullable<Parameters<typeof screen>[1]>;

const REPORT = `# Checkout incident

The \`TypeError\` on \`/api/checkout\` started at 18:04, right after the last deploy.

## What happened

- 142 events since yesterday
- Only empty carts are affected
- **38 customers** tried to pay in that time

## Next steps

1. Fix the cart check
2. Add a test

\`\`\`ts
if (!cart.items.length) return empty();
\`\`\`
`;

/** What the Drive's seeded files hold, in English, by their title. The diagram is left out: see `filesScreen`. */
const CONTENT: Record<string, ArtifactContent> = {
  "Incident report: checkout": { kind: "document", markdown: REPORT },
  "Most asked for in reviews": {
    kind: "table",
    columns: ["Request", "Mentions", "Average rating"],
    rows: [
      ["Offline mode", "31", "2.6"],
      ["Export to PDF", "18", "3.1"],
      ["Dark theme", "12", "4.0"],
      ["Sign in with Google", "9", "3.8"],
    ],
  },
  "This week's errors": {
    kind: "html",
    html: '<!doctype html><html><body style="font-family:sans-serif;padding:16px"><h1>This week\'s errors</h1><p>142 events, 3 open issues</p></body></html>',
  },
};

const WIKI: { title: string; folder: string; tags: string[]; body: string }[] = [
  {
    title: "Glossary",
    folder: "",
    tags: ["reference"],
    body: "# Glossary\n\n**PR**: pull request.\n\n**Routine**: a scheduled task.",
  },
  {
    title: "Deploy",
    folder: "Processes",
    tags: ["process", "eng"],
    body: "# Deploy\n\nMonday to Thursday only. Back to [[Onboarding]].",
  },
  {
    title: "Onboarding",
    folder: "Processes",
    tags: ["process", "people"],
    body: "# Onboarding\n\nThe first week's steps. Words in the [[Glossary]]; how to ship in [[Deploy]] and the [[Holiday plan]].\n\n## Access\n\nAsk an admin.\n\n## First task\n\nA small issue.",
  },
  {
    title: "Overview",
    folder: "",
    tags: ["start"],
    body: "# Overview\n\nHow Acme works. Start with [[Onboarding]] and see the [[Glossary]].\n\n> [!tip] Tip\n\n## Teams\n\n- [x] Product\n- [ ] Support",
  },
];

/** The fake server's seeded files with English content, and an English wiki in place of its own. */
async function englishFakes(api: ApiClient) {
  for (const file of await api.artifacts.list(ORG_ID)) {
    const content = CONTENT[file.title];
    if (content) await api.artifacts.update(ORG_ID, file.id, { content, baseVersion: file.version });
    else if (file.kind === "diagram") {
      await api.artifacts.remove(ORG_ID, file.id);
      await api.artifacts.purge(ORG_ID, file.id);
    }
  }

  for (const page of await api.wiki.tree(ORG_ID)) await api.wiki.remove(ORG_ID, page.slug);
  await api.wiki.purge(
    ORG_ID,
    (await api.wiki.trash(ORG_ID)).map((p) => p.id),
  );
  for (const page of WIKI) await api.wiki.create(ORG_ID, page);
}

/**
 * `screen` with the Drive's files and the wiki in English, and the Code page's beta notice already seen.
 *
 * Mermaid is never drawn: it asks whether its frame runs apart from the page by busy-waiting on `Date.now`, which the
 * catalog's fixed clock never moves, so the page would hang. The diagram file is taken out of the Drive for that.
 */
export function filesScreen(path: string, options: Options = {}): StoryObj {
  const { prepare } = options;
  const story = screen(path, {
    ...options,
    prepare: async (api) => {
      localStorage.setItem("code:betaSeen", "1");
      setMermaidRenderer(async () => {
        throw new Error("Mermaid is not drawn in the catalog");
      }, false);
      await englishFakes(api);
      await prepare?.(api);
    },
  });
  return {
    ...story,
    beforeEach: () => () => {
      setMermaidRenderer(null);
    },
  };
}

/** A message in #eng, sent at `at`. */
export const inEng = (id: string, author: FakeState["messages"][number]["author"], body: string, at: string) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: at,
  }) as FakeState["messages"][number];
