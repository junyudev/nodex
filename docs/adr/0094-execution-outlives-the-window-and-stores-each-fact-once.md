# ADR 0094: Execution outlives the window and stores each fact once

- Status: Proposed
- Date: 2026-12-13
- Owners: Nodex maintainers

## Context

Running Agents are the work a person leaves Nodex to do, often overnight. Two properties of the
current design make that work fragile.

**Execution lives and dies with Electron Main.** Main supervises the Core and the Agent Runtime
as its children. When Main's runtime ends, for any reason, it stops both and every running reply
with them. A failure that should have cost one window cost every running chat, and before Main
restarted itself, the chats stayed stopped until someone came back. After a restart the Runtime
cancels each cut reply and starts a new Run asking the Agent to continue, rather than recovering
the reply it cut. Follow-ups queued behind those replies stay held until the person acts.

**The execution store writes each fact several times.** Every provider event is one transaction
that appends the whole event to the event log, with its nine indexes, and writes the same fact
into a projection row, with its own indexes, the Thread row and the projection cursor. A
checkpoint later writes each of those pages again. The event log keeps every event a command
committed, forever. On one Profile the store reached 12.8 GB and wrote about 400 KB per event on
an ordinary day and 3.7 MB per event during a busy afternoon, enough to slow the whole computer.
Narrower item writes, in-memory statement journals and a longer checkpoint interval lowered the
cost per event, but the shape remains: one commit per event, and every fact stored twice.

Committing concurrent writers together was tried inside the event writer. Measured on the
production schema, eight events per transaction cost 4.7 WAL pages each instead of 21.5. But
running each writer's transaction on a shared committer changed when a writer's work could be
interrupted and when other fibers observed it, and recovery and replay behavior regressed. The
batching is right; the seam was not.

## Decision

1. **Execution outlives the window.** The Core and the Agent Runtime run under a small execution
   host that Electron does not own: the headless Space host already composes both. Desktop
   attaches to it as a client. Closing or losing every window, a Main failure, or an update of
   the Desktop shell does not stop running replies; quitting asks whether to keep Agents running.
   The execution host has its own crash and restart supervision and its own local log.
2. **Projections are the record; the event log is a delivery tail.** The projection rows are the
   only durable copy of a Thread's state. The event log keeps a bounded window of compact change
   notices (identity, revision, kind) for live subscribers and short resumes; a reader that falls
   behind the window reloads a snapshot, as it does after pruning today. Command replay rests on
   compact receipts with an idempotency window, not on retained events. Indexes exist only for
   queries that run.
3. **One writer, committing in groups.** Provider observers submit their changes to a single
   writer pipeline that owns the write connection. It commits whatever has accumulated (bounded
   by count and bytes) in one transaction and publishes after the commit, in commit order. A
   submitted change is either committed or reported failed; cancellation applies only before the
   pipeline admits it. Conditional writes carry their precondition with them and are checked by
   the pipeline, not by a fiber holding a transaction. A commit waits for the database a fixed
   number of times, however many changes it holds: one read of what its writes depend on, then the
   writes with their `COMMIT`. Changes of different Threads fail apart, and the chat a person is
   reading commits before work nobody is watching.
4. **A cut reply recovers inside itself.** Stopping the execution host for any reason settles each
   cut root Run as a lost process, so it resumes through the same reply's recovery schedule, and
   follow-ups queued behind it continue with it.
5. **Write cost is a tested contract.** Tests gate the WAL pages and the trips to the writer each
   representative change costs, and the Runtime reports bytes written per committed change, so growth fails a gate
   instead of appearing as a slow computer.

## Consequences

- A window, its renderer or Main can fail, restart or update without interrupting Agents.
  Desktop's own automatic restart becomes a shell concern.
- Storage cost becomes proportional to what changed: one write of each fact, grouped commits
  under load, and a bounded event log. The store stops growing with history it never reads.
- Live delivery and resume semantics move from "every event, forever" to "a bounded tail, then a
  snapshot". Clients already handle the snapshot path after pruning.
- The pipeline and the execution host are large changes. They land as vertical slices: first the
  write pipeline behind the current `EventSink` interface with its interruption contract tested.
  That slice is in place for provider snapshots, as [Reliability](../RELIABILITY.md) describes;
  conditional writes still hold their own transaction, and the Runtime does not report bytes
  written yet. Next come the bounded event log with a migration that drops retained payloads, then the execution
  host with Desktop as a client, then same-reply recovery on stop.
