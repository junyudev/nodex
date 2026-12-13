# ADR 0077: Execution history is bounded by what each part is for

- Status: Accepted
- Date: 2026-11-07
- Owners: Nodex maintainers
- Refines: [ADR 0068](0068-agent-runtime-execution-authority.md)

## Context

The Agent Runtime's SQLite store grew without limit: about 9 GiB in a month of daily use. Most of it
was the event log, which wrote a complete snapshot of each item on every status change and kept
all of them. Nothing read an event older than a client's reconnect window, because the projections
written in the same transaction already held the current state.

Within the projections, command output took three quarters of the turn item bytes while only
expanding a command, reading its history as an Agent, or preparing a context handoff used it. Hook
runs added a row for every tool call, nearly all of them silent successes.

Providers also keep their own conversation records, and our sampling found almost all of this
content in them. Those records are not a substitute: a Provider can expire them, and each has its
own format. They hold no Nodex structure such as Runs, queues or checkpoints, and a Nodex Session
can span several of them. Reading them back would add a per-Provider path for every old Session,
and SQL search and handoff queries could not use it.

## Decision

Each part keeps what its readers need.

- **Projections are the durable history.** They are never rebuilt from events, so a projection
  change must migrate its rows.
- **The event log is a delivery tail.** Events the projections cover are deleted once a day old, so
  one to two days remain. A stream's newest event stays for its high water and stream version,
  and `thread.created` stays as the import marker. An unfinished transcript import and an ownerless
  provider thread also keep the events they are resolved from. These kept rows are a small share
  of the log.
- **Receipts outlive command events.** A command's events go with the rest of the log. A retry
  replays all of them while they remain and none afterwards; a reader that answers a late retry
  takes what it needs from the projections or from identities derived from the command.
- **A gap is never silent.** The boundary is published before deletion. A cursor below it that its
  thread has moved past fails, and the client reloads a snapshot. Only a reader that captured its
  cursor from the store moments earlier opts out of this check.
- **Active text is appended at each streaming flush.** Reasoning and assistant items carry revisioned
  UTF-16 offsets in the delivery tail. Projections store each suffix in a separate row and assemble
  it with the item head at the reader's snapshot sequence. The same assembled assistant text supplies
  the snapshot message. A rewrite replaces the base. Finalization
  writes the complete item and releases its chunks in the same transaction. A transcript observer
  that lacks a base reads the current item once and resumes with later appends. The phone observes
  invalidation signals and reads the bounded snapshot.
- **Command output is bounded and compressed.** History keeps at most 256 KiB of one output, its
  start and its end, because clients read no more than that of one item. Output moves out of
  `payload_json` into a zstd column with its decompressed size beside it. No query filters on it,
  so the JSON fields SQL reads stay in place, and history pages can budget without decompressing.
- **Hooks record outcomes.** A hook appears once finished, and only if it failed, blocked, stopped
  or reported something a person can read.
- **A deleted chat keeps only its tombstone.** Once its deletion's cleanup finishes and no live
  fork or pending merge-back shows it, an hourly pass removes its transcript, messages, requests,
  plans, handoffs, delegated tasks, attachment references and native search history, retitles it,
  and turns its newest event into its deletion so the stream keeps its position. Run attempts,
  provider threads, sessions and turns, checkpoints and context transfers stay for recovery,
  storage cleanup and usage.
- **Freed space returns to the disk.** New stores use incremental auto-vacuum. An older store adopts
  it with one VACUUM at startup, once at least a quarter of it is free and the disk has room for
  the rewrite. A failed attempt leaves the store intact, starts normally and waits a week to retry.

## Consequences

- Store size follows current history rather than how long a Profile has run.
- Replaying events can no longer repair a projection. Tests keep that replay as an oracle over
  unpruned logs, and production has no rebuild path to fall back on.
- A window left open past the retained tail reloads its conversation rather than catching up.
- Output between 256 KiB and its original length is gone from Nodex history, though the Provider's
  own record may still hold it.
- `zstd_text` must exist on every SQLite connection that reads turn items. The SQLite client defines
  it on both the writer and the reader.
- Whole-row or whole-Session compression would save more, but it would hide the JSON fields SQL
  reads, or require rewriting item paging and search. It stays out unless these limits prove
  insufficient.
