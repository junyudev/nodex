# ADR 0094: Agents keep working through restarts and store each fact once

- Status: Accepted
- Date: 2026-12-14
- Owners: Nodex maintainers

## Context

Running Agents are the work a person leaves Nodex to do, often overnight. Two properties of the
design made that work fragile.

**A stop lost the work in flight.** Electron Main supervises the Profile's Core and Agent Runtime.
When Main's runtime ended, it stopped both and every running reply with them. Nodex now restarts
itself after a runtime failure, and the Runtime continues each cut reply as a new Run after it
starts again. But a stop still counted against the same allowance as a crash, follow-ups queued
behind a cut reply stayed held until the person acted, the Runtime could not finish releasing
several Agents inside Main's stop budget, and nothing let Agents keep working once the person
quit. While Agents ran builds and test suites, they also competed with Nodex itself for the
processor and the disk, so a busy computer made Nodex slow enough to fail.

**The execution store wrote each fact several times.** Every provider event was one transaction
that appended the whole event to the event log and wrote the same fact into a projection row, the
Thread row and the projection cursor; the writer then stalled on its own checkpoints. The event log
kept every event a command committed, forever, and nothing removed a deleted chat. On one Profile
the store reached 12.8 GB and wrote 0.4 to 3.7 MB per event. Writing only changed columns, compiling
each statement once and indexing search per item made each write cheaper; the number of commits,
the checkpoint stalls and the retained history remained.

Batching every writer's transaction on a shared committer was tried and rejected: it changed when
a writer's work could be interrupted and when others observed it. Full-state snapshots are
different. A later snapshot of the same item supersedes an earlier one, and writing several in one
transaction has the same meaning as writing them one by one.

## Decision

1. **A stop is ordinary.** Before the Runtime stops for any reason, it durably records which
   replies to continue. After it starts, each cut reply continues as a new Run that says so in the
   transcript, unless the chat is archived, settled, snoozed, stopped, waiting on the person, or
   has run out of crash allowance. A stop someone asked for (quit, update, taking execution back)
   never consumes that allowance and resets it; a lost process and a stop a failure forced,
   including the one before Nodex restarts itself, each spend one, so a reply that keeps making
   Nodex fail stops being continued. Follow-ups queued behind a continued reply run after it. The
   Runtime releases its Agents concurrently within the stop budget Main gives it.
2. **Agents can outlive the window, when the person asks.** By default Desktop owns the Profile's
   execution, so quitting Nodex stops Agents and the next start continues them. With **Keep Agents
   working after Nodex quits**, quitting hands the Profile's execution to a background host the
   operating system supervises. One owner per Profile is enforced by the Profile's Host lease, which Desktop
   holds while it owns execution: Desktop takes execution back from the background host when it
   starts, and never runs a second owner beside it. Attaching Desktop to the background host as a
   client, instead of taking execution back, is the later step.
3. **Agents yield to Nodex.** Provider processes and everything they start run in a lower
   scheduling class than Nodex's own processes. On an idle computer they run as fast as before;
   under contention, Nodex stays responsive.
4. **Snapshots commit together at the provider stream.** Provider observers hand full-state
   snapshots to one batch that commits whatever has queued, bounded by count and bytes, and folds a
   superseded snapshot into its successor. Conditional and lifecycle writes commit on their own,
   after the snapshots their Threads already queued. Every transaction writes Thread recency and the
   projection cursor once, and events are published after the commit, in commit order.
5. **The writer never waits for a checkpoint.** A separate connection checkpoints the WAL in the
   background at a large threshold, so a page rewritten by many commits is copied once; the writer
   checkpoints only as a backstop.
6. **Projections are the record; the event log is a bounded delivery tail.** Projection rows are
   the only durable copy of a Thread's state. The event log keeps a short window for live
   subscribers and resumes; a reader behind the window reloads a snapshot. Command receipts carry
   idempotency, so a repeated command answers from its receipt after its events are pruned. A
   deleted chat's content is removed. Indexes exist only for queries that run.
7. **Write cost is a tested contract.** Tests gate the WAL pages representative writes cost and fail
   when a prepared statement is compiled again, so growth fails a gate instead of appearing as a
   slow computer.

## Consequences

- An update or quit interrupts Agents only for as long as Nodex is down and never spends a
  reply's crash allowance; a failure that keeps restarting Nodex stops continuing the reply after
  three tries instead of looping.
- Keeping Agents working after quit is an explicit choice with a visible owner, not a side effect
  of a stuck process.
- Under load the store commits fewer, larger transactions and the writer never stalls on a
  checkpoint; the store stops growing with history it never reads.
- Live delivery and resume rely on "a bounded tail, then a snapshot", which clients already
  handle after pruning.
