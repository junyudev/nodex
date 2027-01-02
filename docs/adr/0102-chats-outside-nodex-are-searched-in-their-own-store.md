# ADR 0102: Chats outside Nodex are searched from a store of their own

- Status: Accepted
- Date: 2027-01-02
- Owners: Nodex maintainers
- Extends: [ADR 0088](0088-one-text-matching-model.md)

## Context

People have conversations with Claude Code that Nodex never ran. They look for them in Nodex and
find nothing, unless they already imported the one they are looking for. Claude Code's session files
are large, number in the hundreds, hold whatever the person typed, and are deleted after a while.

Nodex already reads the same files to count tokens, under a grant that promises to keep no content.

## Decision

- **Content needs its own grant.** Widening the counting grant would break the promise it was given
  under. The two are asked for, shown and withdrawn apart.
- **The store is a separate SQLite file, and the file is the grant.** Access exists exactly while the
  file does, so a grant without data or data without a grant cannot occur, and withdrawing is deleting
  a file. It holds the execution store's search tables with the same names, so one search
  implementation serves both, and a test compares the two schemas.
- **Reading happens on its own thread at half a core at most.** Indexing inside the execution store
  would compete with Agents for its one writer.
- **These chats are not Sessions.** They never enter Core, the sidebar or the Runtime's threads. They
  join the chat search as a second history source with its own coverage. Every surface names one by
  an id that cannot be mistaken for a Session id, and opens it read-only.
- **Continuing one is an import.** There is one way to make a copy, and its identities are the ones
  search already used, so the copy opens where the original matched.
- **A conversation outlives its original.** The person is asked about this before they allow it.

## Consequences

A conversation that Nodex ran or imported stays one chat: its native identity excludes the file from
the store. Messages someone adds to that session in a terminal later are therefore not found, because
they are in neither copy.

Nodex keeps text the person may think is gone. The alternative, following Claude Code's deletion,
would lose exactly the old conversations that search is most useful for. The dialog says so, results
say so, and withdrawing deletes everything.

The store duplicates text that exists in the session files. It is much smaller than they are, because
most of a session file is tool output.

Codex conversations outside Nodex are not covered. They can join as another reader into the same
store.

See [Claude Code chats outside Nodex](../product-specs/external-history-behavior.md).
