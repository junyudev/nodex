# ADR 0095: A Wait always ends in one wake

- Status: Accepted; script Waits superseded by [ADR 0096](0096-nodex-reports-only-what-the-agent-cannot-see.md)
- Date: 2026-12-15
- Owners: Nodex maintainers

## Context

Agents end their turn while something outside them runs: CI on a pull request, a review, a time,
a condition only a script can check. Nodex promised managed chats that following their pull
request would bring the CI result back, so they could stop waiting inside a turn.

That promise was an implication, not an object. Following a thread made the repository's Source
poll it; a poll that saw every check finish recorded a CI-finished Trigger; ingestion turned the
Trigger into a delivery to the Page's active chat; the Host batched deliveries into a message.
Every step was edge-triggered and every failure was silent. One repository's polling stopped
committing for weeks: its batches grew with history until they exceeded the transport limit, and
the failures that should have opened a Problem were rejected and swallowed. Two chats waited for
CI results that never came, one for seventeen days, while `follow_thread` kept answering
`following: true`.

The sidebar and the Page Turn made it worse in the other direction. A quiet chat waiting for CI
read `Needs your reply` in the Active lane, so the lane filled with chats that needed nothing,
and the one that did need its person was ignored.

## Decision

A **Wait** is a Core-owned record of one condition Nodex watches for one chat: pull request
checks, a review, a merge, a time, or a script. Its Agent registers it with `wait_for` and ends
its turn.

- **One wake, always.** A Wait ends when its condition is met, when its deadline passes, or when
  Nodex can no longer observe it, and each of these wakes the chat with exactly one message
  whose identity and hash never change. Only cancellation by the Agent or a person, or the end
  of the work it is for, ends a Wait without a wake. A wake that cannot reach its chat after three
  attempts hands the chat back to its person, who is told, and becomes the Page Owner's Stalled
  Turn until the chat runs again. A person may send that same wake again with fresh attempts;
  admission replays a message it already accepted, so this never delivers a second wake.
  Nothing waits silently.
- **Level-triggered.** The Host reads a Wait's condition as it stands now, directly: one GitHub
  request for a pull request's head, checks, statuses, reviews and state, with the Source's
  account; a script run for a script. It never depends on Source polling or Triggers, so a missed
  poll, a baseline, a restart or an outage delays a result by one interval instead of losing it.
- **A result says what ran.** Nothing on a head proves that its CI ran: GitHub starts no
  `pull_request` workflow while the pull request conflicts, and a review bot can still report
  success there. So a CI result names what reported, and says when a conflict keeps CI from starting
  or no workflow ran, instead of turning the absence of failures into a pass.
- **Honest acceptance.** `wait_for` observes once before committing and refuses a condition
  Nodex cannot observe now, with the reason. A Wait that cannot be watched is never accepted.
- **Core owns the policy, the Host observes.** Core decides when a result has settled (CI must
  stay finished for a minute on the same head), when failures break a Wait (three over at least
  five minutes), when it is overdue, how its wake reads, and when the end of its work cancels it.
  The Host only reports observations and delivers wakes through Runtime admission, reconciling
  before any retry.
- **Waiting is in progress.** A Page whose active chat holds a live Wait has a `waiting` Turn
  owned by the Wait; it never enters the Inbox or notifies. The chat sits in the Working lane
  with a still hourglass, and the Run that ended to wait neither notifies nor turns it unread:
  the person hears from it when the Run after its wake ends. Without a Wait, a quiet chat is its
  person's move.
- **CI reaches chats only through Waits.** Followed threads keep delivering people's updates
  and milestones; CI-finished Triggers stay as history for Activity and event Automations but are
  no longer delivered to chats.

## Consequences

Agents must register what they wait for; instructions and tool descriptions say so, and an
Agent that ends its turn promising to check later without a Wait is its person's move. Waiting
inside a turn or in an Agent-owned monitor remains possible for short waits, but it is bound to
the Agent's process and shows as Working with a spinner, not as a held Wait.

Each live pull request Wait costs one GitHub request a minute against the Source account's
budget. Script Waits run unattended on the Host outside the Agent's sandbox, so only chats with
Full access may hold one; script-triggered Automations share the same script contract.

This supersedes [ADR 0081](0081-sources-and-followed-threads.md)'s delivery of CI results to
followed work; its Source, follow, milestone and Problem decisions stand.

See [Chat Waits](../product-specs/chat-waits-behavior.md) and
[Sources](../product-specs/sources-behavior.md).
