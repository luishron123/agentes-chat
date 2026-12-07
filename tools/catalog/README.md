# The catalog

Every part of the kit and every screen of the web app, in each of its states, as a story: one place to see the
interface, and the pictures CI compares on every pull request that touches it.

It is a Storybook (React and Vite). It is not a workspace of the monorepo: it has its own `bun.lock`, so the app's
install and build never pay for it.

## Where things are

| What | Where |
| --- | --- |
| Storybook's settings | `tools/catalog/.storybook` |
| Kit stories | `packages/ui/stories/<Component>.stories.tsx`, title `Kit/<Group>/<Name>` |
| Screen stories | `apps/web/stories/<area>/<Screen>.stories.tsx`, title `Web/<Area>/<Screen>` |
| Email stories | `apps/web/stories/emails/<Area>.stories.tsx`, title `Email/<Area>`, rendered by `scripts/catalog/emails.ts` |
| The harness screens mount in | `apps/web/stories/app.tsx` (`screen()`), `apps/web/stories/english.ts` |
| Picture, compare, coverage, seal, report | `scripts/catalog/*.ts` (each file starts with its usage) |
| Web and phone twins | `scripts/catalog/parity.ts`, `scripts/catalog/twins.json` |
| CI | `.github/workflows/catalog.yml`, `.github/workflows/catalog-decisions.yml` |

Stories live outside `src/`, so no app build, test or boundary check sees them.

## Commands

```
bun install && (cd tools/catalog && bun install)   # once
bun run catalog:dev                                # the catalog in a browser, live
bun run catalog:build                              # the static site, into tools/catalog/dist
(cd tools/catalog && bun run typecheck:stories)    # what CI runs first
bun run check:catalog                              # what has no story yet, into catalog-out/coverage.json
```

CI builds the catalog and takes the pictures on every pull request that touches the kit, the web app, the phone app,
the tokens, the translations or a dependency. You never need to build it to open a pull request.

## A kit story

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Button } from "../src/components/Button";

const meta = {
  title: "Kit/Actions/Button",
  component: Button,
  args: { children: "Save changes", onClick: fn() },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
export const Loading: Story = { args: { loading: true } };
```

- One story per state: the picture is the state. No `useState`. A controlled part gets a fixed `value` and `fn()`.
- Required props go in `meta.args`. Import the part by its relative path, never from `@agenteschat/ui`.
- A part with sub-parts names them in `subcomponents`: that is how coverage knows they have a story.
- Something that opens (a select, a menu, a hint): open it by its prop, or in `play`, and end `play` on a `findBy…`,
  so the picture is taken once it is open. Portals are queried from `document.body`.
- A part that takes its size from its parent gets a parent with the size the app gives it. With none it is 0 px tall
  and its picture is blank.
- Made-up names only, a fixed clock, no network. Art drawn on a canvas is seeded: the same face every time.
- Words that can run long: tag the story `long-text` and it is also pictured in German on a phone.
- A state that draws nothing on purpose (a closed palette, an empty list): tag the story `renders-nothing`.

## A screen story

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ENG_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Chat/Channel",
  parameters: { covers: { route: "/org/$orgId/c/$channelId", files: ["pages/ChannelPage.tsx"] } },
} satisfies Meta;
export default meta;

export const Messages: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`);
```

`screen(path, { state, prepare, play, locale, notice })` mounts the real router at `path` on the tests' fake server
(`apps/web/test/fake-api.ts`), signed in as the made-up workspace's owner, with a fresh fake server for every story
and the browser's local and session storage cleared (Storybook's own keys stay). The clock is frozen and randomness is
seeded, so the same story gives the same picture.

- `state` changes the fake workspace before the app starts (an empty channel, a member without a permission, a failed
  run). `prepare` talks to the fake server once it exists. `play` runs once the app has settled: click to open a
  dialog or a menu, and end on a `findBy…`. The harness waits for the app to settle again after it.
- The fake workspace's sample text is Portuguese. `english.ts` holds its English, applied by the harness to the seeded
  state and to every answer of the fake server. Sample text you add goes there too, never as Portuguese in a picture.
- `covers` names the route (as in `apps/web/src/routeTree.gen.ts`) and the files whose dialogs, menus and sheets the
  story really opens. Coverage reads it, and fails on a route or a file that does not exist.
- A story that lands on the app's crash or not-found screen fails, unless it is the story of that screen
  (`notice: true`).
- LOOK at the picture before you call a story done: the screen and the state its name says, in English, nothing blank.
  A story that renders the wrong thing is as broken as one that throws.

To picture one area while you write its stories, start the workflow by hand with a glob over titles:

```
gh workflow run catalog.yml --ref <your branch> -f only='Web/Settings/**'
```

## Emails

Every email the server sends is a story too, titled `Email/<Area>/<Kind>` (`apps/web/stories/emails`). The email code
is server code, so the catalog never imports it: `scripts/catalog/emails.ts` renders every email with it, in every
language, into `tools/catalog/emails/<locale>/<id>.html` (`catalog:build` and `catalog:dev` run it first), and each
story loads its file into a frame, at the story's width. The emails' pictures and font are the server's own
(`apps/web/public/email/`), which the catalog serves too: nothing loads from the network.

```ts
// scripts/catalog/emails.ts: the made-up data
"budget-exhausted": { kind: "budget", level: "exhausted", agentName: "Atlas", orgName: "Acme", percent: 100, url },

// apps/web/stories/emails/Workspace.stories.tsx: its story
export const BudgetExhausted = email("budget-exhausted");
```

- A new kind of email needs both: `scripts/catalog/emails.test.ts` fails on a kind the server can send (each kind has
  a sample in `packages/engine/test/email-samples.ts`) with no email here, and on an email with no story.
- One story per kind, plus one for each state that changes the layout (many items, a long name, no inviter).
- `typecheck:stories` type-checks the made-up data too (`scripts/catalog/tsconfig.emails.json`), so a field the
  server renames or makes required fails there instead of drawing an email the server cannot send.
- Every email story is tagged `long-text`, so its German picture is taken at 390.
- Dark: the frame gets `color-scheme: dark`, which a frame's document reads as `prefers-color-scheme: dark`, the
  design the emails declare for mail apps that honour it (Apple Mail, Outlook.com through its own hooks). The Gmail
  apps darken the light design themselves instead, which no picture here shows. A feedback email has no dark design.

## The web app inside the desktop app

The desktop app's main window loads the web app, which draws differently there: its own title bar with room for a
Mac's window buttons (`apps/web/src/desktop.css`), This Mac, a right click's menu, sign-in through the browser. The
option `desktop` of `screen()` opens a story as that window does (`apps/web/stories/desktop.ts`): it sets
`window.__agentesDesktop` as `main_window.rs` does, `data-desktop`, `data-desktop-renderer` and `data-fullscreen` on
`<html>` as `main.tsx` and the app do, the user agent as each system's web view says it, and answers the app's
`this_mac` command with what the story gives. With `status: { local: true }` (the server the app runs on this
computer) the fake server is a self-hosted one.

```tsx
export const ServerHere: StoryObj = screen("/login", { desktop: { status: { local: true } } });
export const Windows: StoryObj = screen(path, { desktop: { platform: "windows" } });
```

These stories are in `apps/web/stories/desktop/`, titled `Desktop/Web app/<Screen>`, named by what differs and tagged
`fixed-size`: the app's window is 960 wide or more with a mouse, so they are pictured at 1280 only. Their
`covers.desktop` names what they show, from what `scripts/catalog/desktop-looks.ts` lists: each place in
`apps/web/src` that asks whether it is in the app (`<file>#<function>`), each rule of `desktop.css` that draws
(`css/<media condition> <selector>`, quotes dropped), and each rule of another stylesheet whose selector names the
app's attributes on `<html>` (`css/<file> <media condition> <selector>`). Coverage prints the ones no story shows. What no picture can show
(where a sign-in comes back, the Dock's badge) is in its `UNSEEN` list with the reason.

## The pictures

`scripts/catalog/capture.ts` opens every story in a pinned Chrome in four modes: light and dark, 1280 wide and 390
wide (plus German at 390 for `long-text`). Each is pictured twice. Two equal pictures give the story's hash for that
mode. Two that still differ after one retry mark it `unstable`. A story that throws is `broken`. A picture of one flat colour is
`blank`. None of these fails the run on its own: the run's summary lists them.

A picture on a plain page is trimmed to what is drawn, with 24 px of page around it. A story that shows a whole
window marks any element with `data-whole-window` and is pictured as the window shows it.

`scripts/catalog/compare.ts` compares the hashes with main's run for the commit the pull request sits on
(`scripts/catalog/base.ts` finds it), and the summary names that commit ("Compared with main at `<sha>`"). A run that
could not compare says so ("Not compared", at the end of this file). A pull request says what it meant to change
with one line in its description:

```
Pictures: Kit/Actions/Button, Kit/Forms/*
```

Patterns go over story titles and ids, separated by commas. A `*` stands for anything, slashes included.
`Pictures: none` says no picture should change. The summary then lists what changed, what the author listed and what
they did not. With that line (or the repository variable `PICTURES_COMMENTS` set to `on`) a pull request from one of
this repository's own branches also gets the status `Pictures` and one comment, edited in place on each push. Editing
the line in the description is read without a new push.

Nothing here blocks a merge. The Catalog check fails when an install does not match its lockfile, the catalog does
not build or type-check, a story file is missing from its index, a story's `covers` names a route or a file that does
not exist, a picture script crashes or its tests fail, a quarter of the stories could not be pictured, main's pictures
to compare with could not be fetched, the pull request has a broken story: in a story file it touched, or a story
that main pictures whole (the pull request broke it, often by renaming a word its `play` looks for), or more than 1%
of the run's pictures, and more than 5, are unstable in its own takes (the run then compared too few: the log names
them). A changed picture never fails it. When a part's props or a screen's words change, fix their stories in the
same pull request: the check's log names the story and the error.

## Pictures stay private

Pictures never leave CI as they are. Four jobs each picture a quarter of the stories. The run uploads text (story
ids, hashes, counts): the whole run's as the artifact `picture-manifest`, and each quarter's as `shard-1` to `shard-4`
(its two takes' manifests and the main runs it compared with). The pictures go sealed with
`scripts/catalog/pictures-public.pem` as `pictures-sealed-1` to `pictures-sealed-4`, one per quarter. On a pull request
only the pictures that changed or were added are sealed, so a quarter with none has no such file, and a run with no
changed picture has none at all (the download then says no artifact matches). Only the holder of the private key opens
them:

```
gh run download <run id> -R agentes-chat/agentes-chat -p 'pictures-sealed-*'
for f in pictures-sealed-*/pictures.sealed; do
  bun scripts/catalog/seal.ts open --in "$f" --out pictures --key <private key>
done
```

When the repository variable `PICTURES_URL` names a review site, runs of this repository's own branches also send the
pictures there (`scripts/catalog/report.ts`), and what a reviewer decides comes back to the pull request
(`scripts/catalog/decisions.ts`). A call the site may safely get twice is tried four times on no answer, 429 or 5xx; a
picture that still fails does not stop the others, though three that found the site down end the sending. A quarter
whose pictures did not reach the site says so in the summary, and the run is still compared. The run is reported to the
site only when it holds every picture the run relies on: otherwise the site keeps what it showed before, the summary
says so, and a later run sends them. A site that is down never fails a run; a refused token does. Forks get the summary
and the sealed pictures only.

### An unstable picture's two takes

A picture that differs from main's is taken a second time on a CPU slowed four times. It counts as changed when the
second take repeats the first. A second take that doesn't is taken again, twice at most (the manifest's `retakes`, and
the count in the summary's "Pictured again" line). A picture is unstable when two takes of it still differ: two
pictures in a row, or the first take and the last second take. A second take that draws main's picture is no repeat:
a story that draws main's look on one take and another look on the next is unstable, not unchanged. Both takes are
kept, sealed with the run's pictures in `takes/`, named by story and mode and never by a hash, so neither can pass for
a picture. Two pictures in a row of the first take that differ are `takes/<story id>.<mode>.1.png` and `.2.png`; those
of the second take are `takes/<story id>.<mode>.again.1.png` and `.again.2.png`, the earlier first (the first take's
picture, when the second take did not repeat it).
The manifest records where they differ (`differs`: the box around the differing pixels, in the picture's own pixels
from its top left, and how many differ), and the summary's "Unstable" list says it:

```
- Web/Shell/Sidebar/Member (dark-1280): differs from one take to the next: 16 pixels differ, in 4×4 at 243,8
```

Open the two files of that story and mode side by side at that box: what differs there is what the story does not
hold still. What it has been so far:

- A 4×4 box in a sky (a star, a cloud's edge): the sky draws it from `performance.now()`. A screen's picture is held at
  one instant (`holdStill` in `apps/web/stories/app.tsx`, which also asks every sky to draw again there): a sky that
  ignores that redraw keeps an older frame.
- A whole sky a shade apart behind a full-screen menu: the same, a sky that did not draw again under the menu.
- The whole page a few pixels up or down: a smooth scroll still under way. Under reduced motion, which the capture
  asks for, a scroll goes at once (`scrollMotion()` from `@agenteschat/ui`).
- Another state altogether (a drawer open in one take, closed in the other): the story's `play` looked for something
  before the page had drawn it. Wait for it with a `find…` query, never with a pause.
- One to a few pixels a level or two apart on a rounded corner or an icon's edge: the renderer's anti-aliasing. The
  capture's Chrome runs with switches that make it raster every frame the same way (`launch` in
  `scripts/geometry/check.ts`).

## The result from main's code

The status `Pictures` and the comment come from the pull request's own run, which runs the workflow and the scripts
as the pull request has them: a pull request that edits them can make them say anything. So a second workflow,
`.github/workflows/catalog-report.yml`, works the result out again with main's code. GitHub starts it after every
Catalog run (`workflow_run`) and when a pull request's description is edited (`pull_request_target`), and always runs
it from the default branch, which is all it checks out. `scripts/catalog/from-main.ts` then:

- reports only runs of `.github/workflows/catalog.yml` (`workflow_run` matches workflows by name, and any pull
  request can add one named Catalog), and finds the open pull requests into the default branch whose head is the
  run's commit (by branch, so forks are found too);
- reads only `manifest.json` from the run's `picture-manifest`, streamed out of the zip with nothing extracted, refuses
  it when it is larger than 32 MB, out of shape or holds a control character in a text, and keeps only the fields
  `compare.ts` reads. The run's own `diff.json` and `summary.md` are never read;
- reads the description and the changed files through the API (the kit flag: a path under `packages/ui/src/` or
  `packages/tokens/`, a rename's old path included; more than the 3,000 files the API lists counts as the kit);
- finds main's pictures with `base.ts` for the commit the run's test merge sits on (the merge base when the manifest
  names no test merge of this head), and compares with `compare.ts`;
- writes the commit status `Pictures (from main)`, linked to its job summary, and says in that summary which of main's
  runs it compared with and whether the status `Pictures` agrees, printing both.

An edit that changes the `Pictures:` line is recomputed from the last finished Catalog run of the head commit, with no
new pictures. The status `Pictures` is not compared then: the pull request's own run may still be redoing it. Forks
get the status too, with names only.

What a pull request can still fake: its whole manifest, because its own run writes it. That is the hashes, which
pictures are marked unstable or broken, the story ids and titles, the environment (another one makes every picture
count as added, so that nothing changed) and the commit it names. A change can be hidden that way. Each of these takes
an edit to `catalog.yml` or to the picture scripts, which the diff shows to whoever reviews it. What it cannot fake:
the kit flag, the `Pictures:` line, main's pictures, the comparison and the wording. That is accepted: taking the
pictures means running the pull request's code, and running it in a job that holds a token able to write is exactly
what `workflow_run` and `pull_request_target` must never do.

## Coverage and twins

`scripts/catalog/coverage.ts` lists what exists in code with no story: kit components, the web app's routes, its
files that open a dialog, a menu, a popover or a sheet, and its looks inside the desktop app. The run's summary prints
the four counts.

`scripts/catalog/parity.ts` knows which components the phone app re-implements from the web (`twins.json` holds the
pairs a shared name cannot find). A pull request that changes one side of a twin is told so. A line `Phone: <why>` or
`Web: <why>` in its description answers it.

## Not compared

A pull request's pictures mean something only next to main's. When a run has none of main's to compare with, it says
"Not compared" and never "No picture changed":

- **GitHub did not answer.** The job "Main's pictures to compare with" asks GitHub's API for main's runs. That
  allowance (1,000 calls an hour) is shared by every workflow run of this repository. When GitHub refuses (its limit,
  a 5xx, the network), the job asks again: it waits for the limit's reset when that is ten minutes away or less, and
  asks three more times after an error, ten minutes in all at most. A refusal that asking again can't change (a 401,
  a 403 that is no limit) fails at once. Then it fails with one sentence, such as "Could not ask GitHub for main's
  pictures: its hourly limit for this repository's workflows is used up until 21:50 UTC. Re-run this job after that."
  No picture is taken. Re-run the failed job at that time (the run's page, "Re-run failed jobs"). On main, re-run it
  too: until then that commit has no pictures, and pull requests on it compare with main's run before it, counting
  what main changed in between as theirs (their summary names that commit). The result from main's code (below) says
  "Not compared with main: <the same sentence>" in the same case, and is not a success either.
- **Main has no pictures for this commit, or took them elsewhere.** GitHub answered, but main has no run that worked
  for a commit the pull request sits on, its list has expired (after 90 days), or main's pictures were taken in another
  environment (a new Chrome or font). The status `Pictures` is then an error, "Not compared with main: <why>", and the
  summary lists every picture as added. Merge main into the branch once main's run for it has finished, or, for a new
  environment, read the summary's pictures yourself: nothing compares them for you.

Main's own runs (a push) have no one to tell: the first one, or one after a new environment, counts every picture as
added and says "No picture changed".

The job asks GitHub a few times per run: one list of main's runs, one compare for which of them the commit descends
from, and two calls for each list of main's it does not have yet. Main's lists are kept between runs in the Actions
cache (`catalog-main-runs-<run id>`, saved by main's own runs only), so most runs download one or two. Its summary
ends with how many calls it made ("Asked GitHub's API 4 times."). A pull request waits up to 20 minutes for main's
run of the commit it sits on; main's own runs never wait for the run before them. One earlier run of main's whose list has expired is
skipped and said ("1 more no longer have their list"); one whose list GitHub does not give fails the job like the rest.

## Phone pictures

The phone app's screens are pictured on an Android emulator by `.github/workflows/phone.yml`, a suite of its own: its
own manifest (`phone-picture-manifest`), sealed pictures (`phone-pictures-sealed`), status (`Phone pictures`) and
comment. The same `Pictures:` line opts a pull request in to both, also when it is added to the description after the
push (both workflows run again on such an edit); phone stories are titled `Phone/<Area>/<Screen>`. The job's check is
named `Phone pictures (Android)`, so that it is never taken for the status.

How a run goes: this commit's JavaScript is bundled with `EXPO_PUBLIC_PICTURES=1`, which makes Metro swap the app's
api, auth and socket modules for the made-up workspace in `apps/mobile/pictures` (the web tests' fake server, inside
the app, signed in as Walter of Acme, in English, with a fixed clock). The native app is built only when its fingerprint
or its images change (about 25 minutes) and is otherwise taken from the cache; the bundle goes into it.
`scripts/catalog/phone.ts` then opens each shot as a link, waits for the app's `[pictures] settled` line and takes two
screencaps a second apart, at 390 x 844 points, 2x, in light and then dark, on a pinned emulator build. A picture that
differs from main's is taken a second time from a cold start and counts as changed only when the second take repeats it
(else it is unstable), as the web's second take does; past 16 such pictures a change sweeps and none is taken again.
After three cold starts in a row that never settle, the app is taken not to start and the rest is recorded as not
pictured. The run fails when a shot is broken that main pictures whole; the status counts added and broken shots, and
the comment is written for them too. That a store bundle holds no file of the made-up workspace (its source map is
read) and that the flag is refused in a store build and in any EAS build is checked in CI's
"Test (new event dialog, phone, desktop)" job, whose result is required.

- Add a screen or a state: a row in `apps/mobile/pictures/screens.ts` (its area, screen, state, the route file, the path
  with ids from the made-up workspace, and its world). What the seed lacks goes in a world in
  `apps/mobile/pictures/worlds.ts` (`state` changes the seed, `prepare` wraps the fake's parts, `live` pushes realtime
  frames). Never change a screen to reach a state.
- A broken shot: the summary names it with the reason (`stuck: path /…`, `2 errors: …`, `did not settle`, `the app
  closed`), its picture is sealed with the others, and `log.txt` in the manifest artifact holds the app's `[pictures]`
  lines with the device's last log lines after each broken shot. `api-missing <path>` there is a call the made-up
  workspace has no answer for: the summary lists each with the shots that asked for it; add it to the web fake
  (`apps/web/test/fake-api.ts`) or to the world. A screen that does without such a part still counts as settled.
- What they cannot show: motion (the device runs with animations off, so in reduced motion), the iPhone, anything that
  needs a tap or typing (a menu open, the keyboard up), a tablet's layout, the largest text size, other languages, and
  the system bars' clock, icons and home handle (hidden: they move between two runs on their own).

Main's pictures to compare with are found as the catalog's are (see "Not compared"), by the same `base.ts` with
`--suite phone`, before the device starts: main's lists are kept in the Actions cache (`phone-main-runs-<run id>`), a
pull request waits up to 20 minutes for main's phone run of the commit it sits on, and when GitHub does not answer the
job fails with one sentence and no picture is taken. A pull request with no phone run of main's to compare with (the
first ones, before main has pictured the phone) says "Not compared with main". Main's own runs send their pictures and
manifest to the review site under `suite: "phone"`, with main's token from the `catalog-main` environment; a site that
refuses or is down leaves a warning and fails nothing. Pull requests' phone runs are not sent to the site yet.

```
gh run download <run id> -R agentes-chat/agentes-chat -n phone-pictures-sealed
bun scripts/catalog/seal.ts open --in pictures.sealed --out pictures --key <private key>
```
