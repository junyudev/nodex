# ADR 0093: Nodex advises every row it is asked about

- Status: Accepted
- Date: 2026-12-10
- Owners: Nodex maintainers
- Extends: [ADR 0085](0085-the-inbox-is-pages-whose-move-is-yours.md) and
  [ADR 0090](0090-nodex-decides-in-single-purpose-runs.md)

## Context

The Inbox holds two kinds of rows. Messages waiting in Triage get routing advice, one row at a
time, and each waits for the person to confirm it. Turn rows, the reviews, replies, questions,
failures and ready work whose move is the person's, get no advice at all, and they are most of
what piles up. A person who wants the Inbox handled has to visit every row, and an Agent they ask
to help can neither read the Inbox nor act on it. The only decision Nodex could make on its own
was starting the person's own clear request.

## Decision

- **Advice covers Turns, on request.** A routing decision run can advise a Turn as well as a
  message. Turn advice names one of the moves the Turn already offers (reply, accept, start,
  snooze) or none, with a line saying what the person must decide. It belongs to one Member's
  Turn episode and retires with it; confirming takes the Turn's own move under its episode fence
  and records the advice it confirmed. Turns are advised only when the person asks: ADR 0090's
  rule that nothing wakes a model to restate a Turn stands.
- **A tidy is a set of ordinary routing requests.** `RequestInboxTidy` selects the rows the person
  can decide in one Inbox, optionally re-advising all of them under the person's one-sentence
  instruction, and splits them into bounded requests that never mix Inboxes. Each runs, binds and
  settles exactly like any suggestion request; the instruction outranks standing preferences but
  not the output contract.
- **Consent is by kind of decision.** The Member's consent is a set of kinds Nodex may decide
  without asking: start the Member's own clear requests, return Agent follow-ups to their chats,
  file messages, and answer chats waiting on the Member. Core checks the kind and its conditions
  when Nodex confirms. Accepting and starting work, plans and Snooze always wait for the person.
- **Agents decide through the same commands.** An Agent acting for a Member can read that
  Member's Inbox and take the decisions the Inbox offers, through the same Core commands, fences,
  Activity facts and Undo, recorded as that chat's decisions. It cannot change consent or confirm
  as Nodex.

## Consequences

- One confirmation path serves a single row, a batch selection, Nodex's own decisions and an
  Agent's: fences, Activity and Undo are implemented once.
- Batch confirmation is many independent decisions, each fenced on its own, not one transaction;
  one Undo takes back what each decision can undo.
- Turn replies and accepts become Activity facts, so decisions made for the person, by Nodex or
  an Agent, are visible after the row has gone.
- The phone and connected team Spaces show Turn rows without advice until advice is admitted
  remotely.
