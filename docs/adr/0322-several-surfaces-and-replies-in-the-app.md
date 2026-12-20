# 0322. Several surfaces on one server, and a surface whose replies stay in the app

- Status: Accepted
- Date: 2026-12-20
- Extends: ADR 0187 (outside chat surfaces), ADR 0117 (outside content), ADR 0250 (whose words count)
- Code: config `packages/config/src/schema.ts` (`SURFACES`) and its rules in `index.ts`; engine
  `packages/engine/src/surfaces/config.ts` (`setSurfaces`, `allSurfaces`, `surfaceById`, `surfaceOn`, `replyInApp`,
  `surfacesFromConfig`), `links.ts` (the surface passed to minting, claiming, unlinking and a sender's links;
  `linkSurface`), `inbound.ts` (`postFromSurface`'s surface and `context`), `deliveries.ts` (`viaOfRun`, and
  `surfaceOfRun` and `surfaceConversation` counting the chat surface alone), `outside.ts` (`meta.outsideContext`),
  `context.ts` (`appSurfaceTurnLine`, `outsideContextNote`, `viaLine`); server `apps/server/src/surface/app.ts`
  (the token decides the surface, `APP_SURFACE_ROUTES`) and `operator/app.ts`, app routes
  `apps/server/src/routes/app/surfaces.ts` (`surfaces[]`, a code's `surface`); client `lib/surface-links.ts`
  (`surfacesOf`), `lib/reply.ts` (`outsideQuotesOf`); web `components/SurfaceLink.tsx`, phone
  `features/me/SurfaceLink.tsx`; contract `apps/server/test/surface-openapi.json`

## Context

ADR 0187 bridges one surface per server, a chat app where the person reads the right hand's answers. Another kind of
place wants the same door: a public social network where a person mentions the server's account in a post ("send
this to Bea and put it on our board") and the right hand acts in their workspace. Two things differ from a chat:

- The place is public. Nothing of a workspace may be posted there, so the right hand's answer has to be read in the
  apps, as an ordinary message with its ordinary notification.
- A post often replies to or quotes someone else's post, which is what the person is talking about. Those words are
  not theirs, yet the person's own words should keep counting as theirs (ADR 0250): marking the whole message as
  forwarded would stop a rule or a memory they ask for.

A server that already bridges a chat must keep it, with no change to its environment.

## Decision

### 1. A registry of surfaces, each with its own token
- `SURFACE_BRIDGE_TOKEN`, `SURFACE_NAME`, `SURFACE_OPEN_URL` and `SURFACE_ONLY` stay one surface, unchanged.
  `SURFACES` adds more: a JSON array of `{ token, name, openUrl, only?, reply? }`, each field as the variables of the
  first set it. It is secret (it holds tokens). Every token is at least 32 characters and differs from every other
  token; names differ in their lower-cased form, the id rows and `meta.via.surface` store.
- The bearer token of a call to `/api/surface/v1` decides which surface it speaks for (every token compared in
  constant time). Codes, claims, unlinks, a sender's links and posted messages are that surface's: a code works only on
  the surface it was minted for (its row names it; one minted before names none and is the chat surface's), and a
  sender is known per surface. A person holds one active link per surface (the unique index on account and surface
  ADR 0187 already had).
- A sender linked to several accounts on an `app` surface has no place there to choose which one they talk to
  (ADR 0187 §10): the account that confirmed last takes their posts, and when its link ends the oldest one left does,
  never `surface.choose_place`.
- The operator listener starts when any surface is set. Caps across senders (§1 of ADR 0187) are the chat surface's
  as before; each `app` surface has its own, and the `surface.cap_reached` event names the surface.

### 2. Where replies are read: `reply`
- `chat` (the default, and always for `SURFACE_*`): ADR 0187 as it is.
- `app`: nothing is ever queued for the surface (no reply, `linked` notice, unprompted message, relay, nudge or
  reaction). Its token opens only `GET /health`, `POST /links/claim`, `POST /messages` and `POST /links/unlink`
  (404 `not_found` elsewhere), and the OpenAPI document.
- A server bridges at most one `chat` surface (the config refuses more). Deliveries, nudges, reactions, relays, views
  and the surface's approvals and questions all speak for that one, `surfaceOn()`. Several would first need a rule for
  which chat a relay or an unprompted message uses.
- "Where the person last wrote" (ADR 0187 §4) counts only the chat surface: a message from an `app` surface makes the
  turn and the conversation the app's, so the answer stays in the app even when the person has a chat linked too, and
  their next message on the chat moves it back. The tool policy, the "said means done" path and the view links follow
  the same rule, so an `app` surface's turn is an app turn: cards, approvals, questions and secret requests are
  decided in the app.

### 3. The turn knows it came from a public post
- `viaLine` says the message was posted publicly on the surface, mentioning the workspace's account, and that the
  reply is read in agentes.chat. On such a turn the DM's "# Where you are" says the same and that nothing it writes
  goes there, so it answers as in the app.
- A key in the post is hidden as on a chat (ADR 0187 §12), and the line tells the agent the key is public and should
  be replaced, with no view link (there is none for an `app` surface).

### 4. Outside context beside the person's words
- `POST /messages` takes `context`: JSON, at most 3 posts `{ kind: "replied_to" | "quoted", author, name?, text
  (≤ 4000), url? (https), createdAt? }`. Core keeps them as `meta.outsideContext`, cut to size, a key in them hidden.
  `text` stays the sender's own words and keeps `meta.ownWords`.
- The agent reads each post after the message, labeled as someone else's words and inside the `<external_data>`
  envelope (ADR 0117), on every later turn that has the message in its history too. So a message carrying
  `meta.outsideContext` marks a run as one that read outside content exactly as `meta.readOutside` does (ADR 0117
  §4): when it woke the run, was steered into it, or sits in its conversation, which for a DM means among its 30
  newest top-level messages. Until 30 more push it out, every run there, turns typed in the app included, is marked:
  the `remember` address check and credential masking apply, every message it posts carries `meta.readOutside`
  (its replies, its `tell_agent`, `hand_off` and `ask_agent` notes, which other agents read as relayed outside
  content), and a relay to the person's chat surface must be asked for by name. A narrower mark (the waking message
  alone) was rejected: those later runs still read the posts, and the marks exist for what a run reads.
- The apps show each post as a quote line on the message (`@author` and an excerpt), with no message of ours to open.
  The phone shows the first one in the reply quote's place.

### 5. The apps list every surface
- `GET /api/app/me/surface-links` lists `surfaces[]` (`id`, `name`, `reply`, `allowed`, `links`, `workspaces`), and
  keeps `surface`, `allowed`, `links` and `workspaces` as the chat surface's entry for apps from before.
  `POST /organizations/{orgId}/surface-link/code` takes `surface` (an id; absent, the chat surface). Confirming,
  choosing the workspace and unlinking go by the link, whose surface the server knows.
- `GET /api/app/auth-config`'s `surface` is true when any surface is bridged, an `app` one alone included: it is
  what tells the apps to ask for the list.
- Settings › Notifications shows one row per surface. An `app` surface's row, dialog and recorded consent say what
  it does in its own words, its dialog opens in place (the emailed `?link` is the chat surface's), and it has no
  unread reminder.

## Consequences

- A server with only `SURFACE_*` runs as before; its links, codes in flight and deliveries are untouched.
- A stolen `app` token can link a sender (its owner still confirms in the app), post as a person it linked into their
  DM with the right hand, with outside context beside it, and end that surface's links. It reads nothing: no
  deliveries, files, places or approvals.
- A post that replied to or quoted another keeps the person's DM with the right hand marked as reading outside
  content for its next 30 top-level messages (§4): asking it to send that post to a teammate reaches the teammate as
  relayed outside content, which is what it is.
- Post text is kept as a message and its context in `meta`, like any message: an `app` surface's service decides what
  it keeps on its side. A post deleted on the surface after it was sent is not deleted here.
- Every new string ships in every ready language.
