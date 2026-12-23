# Calls in a LiveKit room

- Status: Accepted
- Date: 2026-12-23

## Context

ADR 0298 gives calls one media path, the forwarding unit signaled through core. A voice service may instead host each
call in a LiveKit room of its own, which the apps join with an address and a token. Upstream had that join until #2827.

## Decision

- `VOICE_SERVICE_TRANSPORT=livekit` says the voice service answers with `room` joins. `sfu` stays the default, and an
  installation that doesn't set it behaves as ADR 0298 says.
- The web and desktop apps join through `apps/web/src/calls/media-room.ts`, behind the same `CallMedia` as the
  forwarding unit. The call's screens, controls, captions and recap are ADR 0298's, with nothing added.
- Phone apps joined rooms from 0.1.28 to 0.1.32 only. On this transport any other version hears of no calls and never
  rings: the person's other devices do.

## Consequences

The room doesn't tell the app that the person talks while muted, that their microphone brings nothing, or that a
connection is poor, so those three notices don't show. Meetings outside agentes.chat need a service that seats a guest;
one that doesn't offers none.
