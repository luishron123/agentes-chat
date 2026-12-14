# 0273. Requests read by what matters to decide, and nothing counts down on them

- Status: Accepted. Amended 2026-12-02: no card or list shows the values a request runs with (addendum). Amended
  2026-12-03: a request in a conversation is its message's card, with one time, and folds once decided (addendum).
  Amended 2026-12-13: in a conversation a request is one more of the agent's messages, one width, no sky or face
  (addendum)
- Date: 2026-12-01
- Code: client `lib/approval-words.ts` (`approvalTitle`, `approvalDoing`, GitHub titles), `lib/approval-review.ts`
  (`approvalPlace`, `whereOnCard`, `approvalDetail`, `approvalChange`, `approvalWarning`), `lib/approval-kind.ts`
  (`approvalTraits`), `lib/agent-computer.ts`;
  web `components/RequestCard.tsx` (`heading`, `notice`, "See all"), `ApprovalAsk.tsx`, `ApprovalRead.tsx`,
  `RightHandApprovalsCard.tsx`, `ChatCards.tsx` (`SecretCard`), `request-card.css`, `over-pages.css` (cards as
  bubbles), `vault/VaultSave.tsx`, `ActionCard.tsx`, `browser/BrowserHandoffCard.tsx`, `pages/NotificationsPage.tsx`,
  `pages/ApprovalsPage.tsx`, `pages/ChannelPage.tsx` (`RequestHeadContext`); ui `components/Message.tsx` (`cardHead`);
  phone
  `features/chat/asks.tsx` (`AskCard`), `chat/cards.tsx`, `chat/SecretCard.tsx`, `approvals/ApprovalSheet.tsx`,
  `approvals/RequestScreens.tsx` (routes `approval-details/[id]`, `approval-text/[id]`), `activity/ActivityScreen.tsx`,
  `shared/WaitingCard.tsx`, `ai/OfferApprovals.tsx`, `task-manager/TaskScreen.tsx`; tests
  `apps/web/test/approval-cards.test.tsx`, `vault.test.tsx`, `agent-proposal.test.tsx`, `apps/mobile/test/features/approval-review-phone.test.ts`,
  `approval-card-fold.test.ts`, `packages/client/test/approval-review.test.ts`

## Context

An approval card led with who asked and the kind of request, and the action came as the tool's words with its
repository ("Alterar PR em agentes-chat/agentes-chat"). What the agent would write, the one thing worth reading before
deciding, was behind "Ver …". A "Goes to production" chip could be wrong: any value that contained "prod", the PR's own
text included, set it. Every request (approvals, secrets, a proposed agent, help in the agent's browser) carried a
fuse burning down to its expiry and "23 h to decide", amber on the phone, on the card, its screen and the inbox's rows:
pressure where the person only needs to read and decide. The secret request's card said the value was encrypted, where
it would travel, and offered Personal/Team, the agents that may use it and the username, on a card whose agent is the
one that asked.

## Decision

1. **An approval reads in the order it is decided**: what it does with its object as the title ("Update the
   description of PR #128", "Comment on issue #45", "Merge PR #42"), where it acts (the service's mark and the place,
   "Open in GitHub" for a PR), the agent's why in three lines at most, the one warning that is true (it goes to
   production, it leaves the company or goes to someone else, it can't be undone or only with a revert, it stays in
   drafts), the text it will write when it writes one, then Approve and Refuse. "Refuse" replaces "Not now" on the web.
2. **Production comes from the action or an environment value**, never from words in a text the request carries.
3. **The rest is a step away**: on the web "See all" opens the values in the card and the inbox reads the request on
   its own layout (`ApprovalRead`); on the phone "See the whole request" pushes the request's screen, and from it
   "Request details" (the values, the exact call, where it came from, who decides, until when) and the whole text are
   screens of their own.
4. **Decided, a card shrinks** to its title and who decided, and when.
5. **Nothing counts down on any request**: no fuse, no time left, no urgent color, on a card, a request's screen, the
   inbox, Home or Activity rows, the agent's computer banner or status. A row says when the request came; a request's
   details say until when it is valid ("Valid until 13:41"); one that ran out still reads as expired. The server's
   expiry doesn't change.
6. **A secret request's card says only what the person needs**: what is asked as the title, where only when it is a
   place the person knows (a site), the field, and one line "Save to the Vault for <agent>", checked by default: the
   agent that asked is the one that will use it. It is kept as the person's own, for that agent, with the username the
   agent gave; sharing it with the team or with other agents, or fixing the username, is done on the Vault. No note on
   encryption or on where the value travels.
7. **Activity and inbox rows say what the agent wants to do**: the agent's name, then "Wants to update …".

## Consequences

- A request is decided from its card without opening anything in the common case, and the card is shorter than before
  for every kind.
- A team copy of a secret can no longer be chosen on its card; it is one step on the Vault afterwards.
- The countdown's pieces are gone (`ExpiryFuse` in the design system, `ExpiryLine` and the time-left helpers); a later
  need for urgency has to come from the request itself, not from its clock.

## Addendum (2026-12-02): no card or list shows the values a request runs with

Where a request is listed with others (a card of several requests, the right hand's digest, a task's screen on the
phone), the line under its title says where it acts by the card's own rule (`whereOnCard`): a connector's place in
words that the title doesn't already say ("acme/loja"), else its service's name; an email, to whom and its subject.
One helper writes that line for the web and the phone (`approvalDetail`). It never lists the values the request runs
with, neither labeled ("Owner: acme · Repo: loja · Pull number: 131") nor as a call kept after its connection went
wrote them (`owner=acme`): only a request's details show them, whole. Two requests for one tool with different values
read alike on a card of several until one is opened; its details, a tap away, tell them apart.

## Addendum (2026-12-03): a request in a conversation is its message's card, with one time, and folds once decided

The approval card in a conversation reads the same on the phone and the web:

1. **No kind line.** "Asks for your approval" and its shield leave the card of one request and the card of several:
   the title says what is asked. Where it acts follows the title only for a connector, its mark at the text's size
   (no tile or plate) before the place, or the service's name when it has no mark; a mailbox's "from" line leaves the
   card (the request's details keep it).
2. **One time.** While a request waits, the card says when it was asked; once decided, only when it was decided
   ("Approved by you · 10:30", the clock alone on the day it was asked). An expired request is dated by its deadline,
   one approved ahead that never ran by when it was due (`approvalEndedAt`). A message that is only a request dates
   itself on its card, so its name line keeps no time of its own.
3. **Decided, it keeps what it did and folds away what asked.** The title, where it acts, what it changes (the email
   as it went, the text it wrote) and "See …" stay, so what was approved or refused can still be read on the card;
   the agent's why, the warning and the buttons leave. One result line in its state's color takes the buttons'
   place: green approved, red refused, quiet canceled or expired, with the reason under it and what can still be done
   about it. A request decided on a card of several folds to its title and that line (its own "See" is its words).
   A first version folded the card of one request to its title and the result line alone; a decided email then said
   only "Send an email to …", and what had been approved was nowhere to read.
4. **Who else decides is said where the buttons would be** ("Waiting for Rui"), not on the card's top line.
5. **No hairline over the decision.**
6. **In the bubbles look the card is its message's bubble**: the bubble's color, corners and width, the agent's name
   inside it (where the look shows names) with the asked time at the line's end, and no name line over it. A message
   that is only a request hides its row's head; one with words keeps them above the card.

Why the web drew the card outside the bubble: the bubbles look's card rules lived in the app's base layer
(`chat/looks.css`, `@layer base`), and a component's own sheet (`request-card.css`) is unlayered, so it won whatever
the selectors' weight, and the rules never applied to a request's card or an agent's reply card. They now live in
`over-pages.css`, the unlayered sheet for app rules that must win over a component's.

## Addendum (2026-12-13): in a conversation a request is one more of the agent's messages

An agent that asked for three things in a row left three different cards in the conversation. Each repeated the
agent's sky and face under a message that already said who it was, each was as wide as its own words (an approval
640, a question 511, a secret 355), its words started 16 from its edge where a bubble's start 14 from theirs, a
question's choices lay on wells darker than the card, and its 18 corners broke the turn's bubbles around it. In a
conversation a request now reads as one more of the agent's messages, on the web and the phone:

1. **No sky and no face in a conversation.** The message's row already says who asks. While the request waits for the
   viewer, its first line starts with the mark the bar over the composer and the divider show (`WaitMark`). Away from
   a conversation (the inbox, the phone's request sheet) the sky and the face still lead it, since nothing else there
   says whose it is. The web tells by `MessageLookContext`, the phone by `RowPartContext`.
2. **One width.** In a message every request is as wide as a card (`--msg-card-w`), or the column when that is
   narrower. In the bubbles look it is as wide as the widest bubble may be (`--bubble-w`), so an approval, a question
   and a secret in a row end on one edge, the agent's longest words' edge. On a narrow window they take the row with the
   bubbles. The rule that made an ask or an offer as wide as its words is gone. The phone's cards already took the
   row's width.
3. **The bubbles' rhythm.** In the bubbles look a request's words start where a bubble's do (`--bubble-x`), 12 above
   and under them, and its corners join the turn as a bubble's: 6 where it meets the words over it or the turn's
   messages before and after it, 18 at the turn's ends.
4. **A question's choices lie on the card's plate** (`--plate`, no shadow), in both themes.
5. **A suggested code session (ADR 0215 §11, §20) reads as a request**: its title and repository as the card's heading,
   the code mark before the repository at the text's size and no tile, "Open session" in the agent's tone and "Do it
   here" as its words.
6. **Who else decides shows again on a card with a heading.** A card that waited on someone else gave its footer to
   its buttons even when the viewer had none, so "Waiting for João" (§4 of the addendum of 2026-12-03) never showed.

This amends ADR 0277's consequence on the cards' shared look: the sky and the face lead a request away from a
conversation only.

Every card in a message now sits in one frame (`.ac-msgcard`, the kit's `--msg-card-*`): a request's face, edge and
width are the frame's, never the bubble's gray, and the card draws no sky of its own anywhere (the inbox's open item
keeps the one its page draws over it); away from a conversation the face still leads its first line. In the bubbles look its corners are the bubbles' tokens
(`--bubble-r`, joined `--bubble-r-joined`), and an approval in its own conversation opens on what it asks for, with no
first line.

Code: web `components/RequestCard.tsx`, `request-card.css`, `over-pages.css`, `chat/looks.css`,
`code/CodeSuggestionCard.tsx`; phone `features/chat/asks.tsx` (`AskCard`, `AskWell`'s `mark`),
`features/coding/SuggestionCard.tsx`; tests `apps/web/test/request-card.test.tsx`, `code-suggestion.test.tsx`.
