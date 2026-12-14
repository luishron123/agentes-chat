# 0304. Work autonomously in a shared browser tab

- Status: Proposed
- Date: 2026-12-12
- Amends ADR 0303. Agent approval levels remain as defined by ADR 0173.

## Context

A person who shares a tab and asks for a task in the app should be able to stay in the conversation while
the agent works. Confirming every field, click and key makes the owner operate the page step by step.

## Decision

1. Granting a tab to one agent on one origin covers reading, scrolling, interacting with controls, navigation
   within the origin, focusing, capturing and closing it. The extension describes this access at sharing.
   Normal work requires no further local approvals. The authenticated request, agent permissions, workspace
   policy, site list, expiry, fresh server authorization and document checks still apply on each call.
2. A toolbar gesture grants access only in the current tab. Expanding access requires a decision when opening
   or navigating to a site outside the active grant. The native host permission alone cannot cover a different
   agent or origin. A new tab on a site already in use can reuse an existing host permission for that agent and
   exact origin. The last grant ending releases temporary host access. Cross-origin links and form submissions
   require confirmation before the action. A redirect never silently grants the next origin.
3. Before the final action, the isolated page inspects the live control, its destination and its form or dialog.
   A likely financial commitment, account access change, irreversible loss or private disclosure requires
   a single local decision. The tool may add a `risk` for consequences it understands from the task. There is
   no flag that disables the document check. Check the same node, risk and target again just before acting.
   A refusal, timeout, changed target or takeover does not authorize a retry.
4. A screenshot is part of the tab grant. The extension brings the shared tab forward for capture and checks
   the document, visible private fields and embedded frames before and after the window-scoped capture. It
   discards the image on an observed tab switch or navigation. It never asks for permanent access to all sites.
5. The local indicator, cursor, pause and takeover controls remain available. The panel can follow the task
   without making the person switch away from the app to approve a routine step.

## Consequences

Labels and context are evidence, not proof of a site's effects. A custom control, script or language may hide
a risk or trigger a false alarm. Page text and screenshots can reach the configured model. Share only tabs the
agent may see and change, and take over for secrets. No migration or new browser permission is required.
