# Extensions in the web and desktop clients

Accepted for the fork. The goal is to keep optional interface behavior out of frequently changed screens and allow safe changes without publishing a new build for each text pack.

## What a person can change

**More → Extensions** uses the workspace's normal sidebar placement and command search. Pinning affects navigation alone. Personal choices belong to one membership. The desktop shell and the web client, including narrow browsers, share that membership. A native client without this screen can keep using its existing features.

**Plugins** contribute to specific places in the interface. A bundled plugin is reviewed and delivered with the client. Disabling it keeps it in the installed list. Removing it takes its contributions out of the interface and moves it to the list for reinstallation. Reinstalling enables it. This leaves the distributed code, history, drafts, server capabilities and permissions intact. A text pack is data the person can create or import. Removing one deletes its saved text and backup in this workspace. Download a copy first to keep it.

| Bundled plugin | Optional contributions | Always available |
| --- | --- | --- |
| Extra conversations | Create button, recent tabs and sidebar branches | Existing rooms through the conversation picker, pending replies, archives and trash. Routing and authorizations stay in the engine. |
| Reply shortcuts | Additional agent reply action and the suggestion for `/thread` | Normal replies, threads and delegation |
| Files beside chat | Docked page and interactive block shortcuts | Live editors, open panels and the regular viewer |
| Drive video previews | A frame from a video in the file list | Video playback |

**Workspace plugins** have an administrative entry point. [Browser proxies](browser-proxies.md) assigns connections to browsers. Only authorized people see this plugin. Its choices live outside the personal shelf and its enforcement stays in the server and runner.

**Modules** support the application or the agents. Only the operator controls their lifecycle. The panel reads the last reported settings of the Antigravity and Grok drivers, the automatic release checker, the speech service and meeting availability. Server modules can run inside the application, and other services can have their own processes. A configured driver can still lack a binary or a signed-in account. Checking the panel neither starts a model nor calls a provider. A member sees the settings of their computers. Administrators see the workspace configuration. When a server and connected computers coexist, their settings appear separately. Older runners can lack reports. Offline computers, missing reports and inconsistent settings have distinct states. The CLI checker uses the server module lifecycle. The worker and daemon use the same ACP driver lifecycle, which retires old processes at turn boundaries.

This page is independent of the built-in catalog of agent integrations and their installation flow. An agent recipe, a personal interface choice and an operator service have separate permissions and lifetimes.

## A portable text pack

Use **Add shortcuts** to edit a pack or import a UTF-8 JSON file. Review all the text before installing. In a chat, use **+ → Text shortcuts**, then **Insert**. The text is appended to the current draft. Review it again before sending. Treat imported instructions as untrusted and keep passwords and other secrets out of templates.

```json
{
  "schemaVersion": 1,
  "id": "editing",
  "name": "Editing",
  "version": "1.0.0",
  "actions": [
    {
      "id": "proofread",
      "label": "Proofread",
      "text": "Check the text for clarity. Mark any claims that need a source."
    }
  ]
}
```

- Up to four installed packs per membership. A pack contains one to eight shortcuts. Both input files and normalized packs are limited to 8,192 bytes each.
- Names and labels contain 1 to 64 characters, shortcut text 1 to 2,000, measured in UTF-16 code units. Use plain text with ordinary line breaks. Leading slash commands, control characters and bidirectional override characters are refused. The format has no executable entry point, permissions, remote installer, HTML renderer or automatic send.
- IDs use lowercase ASCII letters, digits and single hyphens between groups. They start with a letter, have at most 48 characters and must be unique within their scope. Bundled IDs and the pack prefix `builtin-` are reserved.
- The version has three decimal components, each 0 to 9,999,999 without leading zeroes. An update uses the same pack ID and a strictly higher version. Editing in the app increments the version. Review the replacement before confirming. The last version can be restored once. Restoring it discards the new version. Updating or restoring preserves the enabled setting.
- Each explicit insert rechecks the editor, owner, conversation and revision known to the client. Closing the picker or changing chat cancels selection. An old client that knows nothing about packs can continue writing its other preferences.

## Maintenance contract

1. New text content uses the pack format above and needs no code changes. A new behavior is reviewed in the codebase. Define its ID, named UI slots, presentation and supported format in `packages/extensions`. Keep parsing in `/schema` so ordinary chat navigation only needs the small projection. The current catalog contains no dynamic code loader.
2. Reuse a slot when its contract matches. Add a narrow typed slot for a new host capability. Host code owns focus, lifecycle, existing drafts and access checks. Always provide the path for the feature being off. Put complex views behind a lazy boundary. Make no new request per message, typed character or visit to an ordinary chat.
3. Server changes require membership checks. Read and edit the private shelf through `/api/app/organizations/{orgId}/me/extensions`. The body lives under `extensionShelf` in the membership's existing JSON preferences. The writer locks that membership and checks `expectedRevision` before changing only its key. The user event and normal account snapshot carry a revision, built-in choices and a flag for shortcuts. Keep text out of shared data, logs and persistent client query snapshots. Unknown formats refuse writes. Another window's changes invalidate earlier confirmations.
4. A module exposes bounded status through the same route with `/modules` appended. Keep provider credentials, computer identities, network addresses, privileged actions and service controls outside the UI contract. Preserve restricted chat, independent fallback settings, cancellation, authentication and binary retirement rules.
5. Change the bundled version when a plugin changes and keep the API version stable for compatible changes. A breaking format needs new readers and a compatibility path before any new writer. Document disabled behavior in the panel. Update the dictionaries, catalog stories, membership tests and interactive browser scenarios. When upstream covers a feature, retire only the redundant contribution after checking old data and all off paths.

## Validation and rollback

Run the targeted engine, server, client and web extension tests, sidebar and conversation tests, and type checks. The full CI scenario in `scripts/geometry/extensions.mjs` uses synthetic data, reloads the app, opens the real menus in Chromium and mobile WebKit and checks draft insertion without sending. Test other clients with no new preference and the same workspace with two users.

No schema migration is required. For an individual failure, disable the plugin, revert the pack or reinstall the bundled feature. For a release rollback keep the prior compatible app and runner, drain activity, restore their artifacts and verify health and existing conversation access. The previous release ignores the shelf. Do not restore a database merely to undo these settings.
