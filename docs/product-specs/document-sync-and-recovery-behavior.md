# Document Sync and Recovery

Nodex edits a local document replica and confirms a save only after Core commits
it. Connection state, durable save state, and local recovery protection are
separate facts. The normal save round trip stays visually quiet.

Opening, previewing, or reading an unchanged Page does not edit its Document or
advance its saved revision. Resolving and decoding images is presentation work;
it never writes image dimensions back into the Page. Upload and import operations
may include source dimensions in their explicit content change so subsequent
views can reserve image space before loading.

Page, Canvas, and manual version saves remain available in long-lived Profiles
and editor sessions. Each new save receives a fresh bounded submission identity;
retries retain the original identity and payload. An expired or uncertain older
submission remains explicit recovery work and is never silently reissued as a
new edit.

Document preparation and edits work from either Library or Project presentation. Project attribution is optional; exact owner identity, Store epoch, generation, revision and edit validators determine validity. Retried initialization and semantic edits retain their original durable receipt.

## Reference lifecycle during saves

Existing Block, Database View, and Thread references may outlive their targets.
A save can retain, move within the Document, relabel, or remove such occurrences
without requiring the target to remain available. Core compares the candidate
with the current committed Document, using reference kind, source Block, target,
and occurrence count. Genesis, added occurrences, and retargeted references
must pass target validation; a caller's stale base is not retention evidence.
A new View reference requires its View, Database Block, Database, and Data Source
to belong to the same Library and remain undeleted.
Agents and user interfaces may resolve any undeleted target in the current
Profile. Deleted or missing targets retain an unavailable presentation.

## Connection and failure

Each open document has one logical Main session. Main owns replacement physical
streams and their retry policy. A missing exact subscription obtains a fresh
validated barrier; the renderer synchronizes canonical state before retrying
its original pending update. Opening an IPC subscription or pressing Retry does
not itself prove that a stream is connected.

Temporary transport, deadline, or busy failures retain pending identity and
bytes. Protocol incompatibility, invalid updates, stale client sessions, and unsafe
structural conflicts stop the affected replica. They are never presented as an
indefinite Offline state with no recovery owner. Other documents remain usable.

A late physical stream finalizer cannot remove its replacement's physical lease.
Every replacement barrier checks document identity, engine, and Store epoch.
Store replacement continues to require the application relaunch boundary.

## Waiting for a structural edit

Reorder, owner deletion, structural copy, cut and paste, and structural history
must finish native drag and input-method state and obtain a committed document
head. One absolute 10-second preparation deadline covers this work, beginning when
the operation is queued. After 700 ms, the document status shows `Waiting for save…`
and offers Cancel. From then on, Escape does the same while the keyboard is in that
Page or nowhere. Before that, Escape leaves the edit alone: nobody can mean an edit
they have only just made.

Cancel or the deadline removes only the operation's wait. Pending content continues
saving. A cancelled operation cannot submit when the old save later completes, and
the next operation can proceed. Once a Core mutation may have been submitted, its
exact identity and receipt determine the outcome; cancellation does not claim to
undo a possible commit. A later user focus choice wins over focus restoration.

A structural edit belongs to the order in which things were done, not to the view
it was made in. Showing another tab, closing the Page, or releasing its retained
editor cancels nothing: queued and active edits go on in their order and within
their deadline. The editor stays until every edit, Undo and Redo asked for in it has
an answer, and a refusal is still told. Only a paste that has to fall back to
portable content needs the view and is refused without it. A Document that has lost
its authority ends its waits.

## Local protection and recovery

The renderer writes batched incremental Yjs deltas to IndexedDB. Each completed
transaction covers a particular surface's local edit version. An older write
finishing after a new edit does not cover that edit. Only covered pending work
may be described as retained on the device. Disabled, unavailable, or lagging
local storage is described as work held in the current window.

Before transport, a local submission journal records the exact update identity
and bytes when IndexedDB is available. A verified ACK removes only that entry.
Local journal failures do not prevent Core durability; they remove the claim of
crash protection. A finite local journal wait also keeps unavailable IndexedDB
from indefinitely blocking a Core save.

On reset or deterministic failure, the provider stops that replica and captures
its full Yjs state, schema identity, original epoch/generation, local coverage,
original in-flight request, and error evidence. An IndexedDB transaction retains
the shared boundary's cached bytes and unresolved requests before retiring that
exact active checkpoint. It never clears every generation of a document.
Failed preservation leaves the original checkpoint and live replica available;
Reload refuses to destroy that only copy.

Closing a Page tab also retains its document runtime when pending edits have
neither a Core acknowledgement nor a completed checkpoint covering their local
version. Reopening that Page can reuse the retained replica. A disabled cache
does not count as successful local protection merely because its no-op returns.

After restart, an unresolved submission from a previous session is retained as
a separate recovery draft. It is not replayed under a new request identity.
Canonical content stays editable. Same-boundary deltas without unresolved
submissions can merge through normal canonical synchronization.

Actionable Page and Canvas save failures also appear in the Workbench
`Content issues` control while their shared document session is retained,
including when its surface is hidden. Routine save progress remains local.
Global actions use the same document provider and recovery review as the local
status. Closing a surface does not discard an issue while its only unsaved copy
still requires that retained runtime. The Library recovery overview observes
bounded draft summaries after the original document closes; ordinary content
commits do not reload an empty recovery list.

## Review unsaved edits

`Unsaved edits · Review` opens a shared, root-hosted review dialog that answers one
question: what do these edits contain that the current document does not? It
describes retained drafts independently of the current document's save state.
Closing the dialog keeps every draft pending without opening another alert. A
protected failed replica also offers Continue editing to start a fresh canonical
session. Page and Canvas use the same persisted resolution lifecycle.

Each draft leads with one sentence and one recommended action. The comparison uses
the merge Core computes, including when Core will not apply it, because a merge
already accounts for later edits and deletions: what differs is exactly what the
draft adds. Without a merge, such as after the document was replaced, it uses the
captured edits, and Blocks found only in the current document fold away as newer.
A draft that adds nothing says so and recommends Discard.

The comparison reads as one document in Page typography. Added and removed Blocks
are marked, an edited Block shows its word changes in place, and unchanged Blocks
fold away around one Block of context. It is presentation only and never decides
capabilities. A Canvas has no readable difference and offers a direct before and
after. A preview that exceeds its display budget is explicitly limited; capabilities
still use the complete retained content, and export remains available.

The list combines bounded local staging and Core summaries without loading package
contents, and appears only when there is more than one entry. Entries read newest
first. Local entries remain visible while Core is unavailable and after the original
document closes, showing On this device, Saving or Needs attention with their own
failure and retry action. A received package replaces its matching local entry
without counting the edits twice. Resolving an entry moves on to the next one and
closes the dialog after the last. `Show resolved` adds resolved entries to the list.
The Backups settings page opens the same review for every Library draft, including
drafts whose source no longer exists, and shows resolved entries when nothing is
pending.

Core determines the available actions:

- Restore edits creates a new forward commit after rechecking the draft revision,
  current document head, generation, lifecycle, schema and structural barriers.
  Existing unrelated content is preserved. Safety and result versions are recorded.
- Save as a copy creates an independent Page or Canvas in the Library, with new
  owned identities. It is offered only for a complete recoverable package. Packages
  referencing child owners or files without a captured resource closure remain
  pending and exportable; Nodex never marks a partial copy as complete.
- Copy new content is the recommendation when Core allows neither. It copies Markdown
  for only the Blocks the draft adds, so pasting it cannot duplicate the current
  document. Copy as Markdown copies the whole compared version.
- Discard changes no current content and applies immediately, because it can be
  undone: a notification offers Undo, and Undo discard stays available on the
  resolved entry for 30 days.
- Remove permanently deletes a selected on-device package after an explicit
  confirmation, including when its source cannot be verified or Core is unavailable.
  The confirmation recommends exporting a backup and states that this cannot be
  undone. Removal checks the reviewed source revision and removes its local warning;
  other drafts remain. Transfer and removal share an exclusive cross-window lock.
  Removal is refused while another coordinator is sending that package. A durable
  receipt claim also prevents removal if the sending window closes or its response
  is lost. Try again confirms that same capture; a later rejection cannot clear an
  earlier uncertain claim.
- Export backup saves a `.nodex-recovery` file containing the exact retained payload,
  integrity metadata and available captured File dependencies. Local packages can
  be exported before Core accepts them, including rejected or unreadable sources.
  Export does not require a preview, resolve the draft, or remove local staging.
  Completion is reported only after the chosen file is fully written.

Already-saved drafts are handled automatically only when Core proves full engine
containment. Yjs evidence includes deletion sets and every shared type, not just
state-vector equality or visible text. Partial submission receipts and newer
canonical heads do not prove coverage. Canvas containment includes every retained
intent and any full retained scene. Conflicting Canvas elements remain visible
in the retained preview and cannot overwrite newer canonical elements.

Restore/copy and draft resolution commit atomically. The caller persists the new
user action's identity before sending it; an uncertain reply retries that exact
request. A second window cannot apply a stale draft revision, and all windows
converge on Core's recorded result. A changed preview requires review again.

## Protection and retention

Automatic retirement of a local staging row requires Core to durably receive its
immutable, hash-checked recovery package. Explicit, confirmed Remove permanently
is the only user-directed exception and does not claim Core receipt. The acknowledgement must match the
draft, source revision and exact submitted-byte digest; deleting the row also
requires that its persisted revision has not changed. Lost replies leave staging bytes
intact; repeated reception cannot overwrite a different package under the same
identity. Drafts belong to the authenticated Member within the Library and are
available on that Member's enrolled devices. Every operation rechecks the Member,
Profile, Store and resource identity. Local unsent-edit journals stay on their device.
A Core recovery artifact still covers one rejected update rather than a complete
later renderer draft. Cached content never replaces current lifecycle or identity
checks.

Pending drafts have no age-based eviction. Handled drafts remain for 30 days,
then bounded maintenance releases their package and resource roots. Core bounds
individual packages at 32 MiB, Library recovery storage at 256 MiB and 512 drafts,
and summary pages at 50 records. Counts include pending records beyond the first
page. Capacity failure preserves unacknowledged local bytes. This protection is
not a substitute for Profile backups.

Copy diagnostics includes status, document coordinates, pending count, local
coverage, failure code, recovery kind, and artifact reference. It excludes
content, credentials, and request bytes.

For ownership, transport, and retention details, see
[Document Sync, History, and Retention](../reliability/document-sync-history-and-retention.md).
