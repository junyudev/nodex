# Page Stage Rich Editor Performance

This document defines the performance and durability contract for Page Stage. A Page's title and body are edited directly in one collaborative Y.Doc; Markdown text and Page detail payloads are projections, never editor state authority.

## Authority Boundary

Every Page owns one registered `nodex.page@4` Document with exactly:

- `Y.Text("title")` for the canonical rich title, using the validated portable-rich Delta subset.
- `Y.XmlFragment("body")` for the BlockNote-compatible body tree.

`PageStage` prepares the exact owned descriptor and mounts `BlockDocumentSurface` only when the descriptor is ready, schema-compatible, and `ydoc_primary`. `NfmEditor` receives the live body fragment; the collaborative Page title receives the live title. Neither component receives a serialized body callback for persistence.

Each mounted writable surface creates a fresh Y.Doc/client session, including two windows opened by the same user. Local transactions appear immediately, remote transactions merge through Yjs, and only the local surface's tracked origins enter its undo manager.

## Typing Hot Path

An ordinary title or body edit stays inside Yjs and ProseMirror:

1. The editor applies the local transaction immediately.
2. `NodexYProvider` captures the binary incremental update.
3. Pending updates are burst-merged before crossing IPC, then sent sequentially to Rust Core with at most one apply in flight. A quiet window avoids turning one visible gesture into many commits, while a maximum delay bounds durability during continuous typing; an explicit flush bypasses both timers.
4. Core validates and commits the update, head, Block registry/index, exact-head materialization, search/assets, receipt, and change evidence atomically.
5. The provider clears pending state only after the durable ACK; other subscribed surfaces receive the committed update.

The hot path does not serialize the complete body to Markdown text, update a React `description` draft, replace the BlockNote tree from Card props, or send a whole-Card mutation. This keeps per-keystroke serialization and whole-body snapshot writes out of the editing path.

Block change readers scope ordinary snapshots to the transaction’s affected range, including property and mark changes. Selection-only transactions produce no content changes. Preflight reads tolerate unassigned Block IDs without writing snapshot identities into the live Document.

Editor-local derived features may observe BlockNote transactions for selection, heading navigation, search, menus, or UI state. They must not turn those observations into a content save payload.

## Find and Replace

The Page editor registers its mounted surface with [Workbench Find](content-search-behavior.md). The Workbench owns the only Find bar, query and active occurrence; the editor projects its literal ranges into ProseMirror decorations. Matches cross inline formatting within a Block and use the shared folded literal matcher. The Page domain reveals collapsed toggle ancestors and scrolls the active occurrence into view without moving focus from the bar. Read-only editors omit Replace; writable editors support Replace current and all in the same bar. Content changes refresh the result count, while selection-only transactions do not.

`Cmd/Ctrl+F` addresses the editor that has focus, including a child or embedded Page editor, and seeds from its selected text. A Page search reveal uses its typed Block/text target to open that same Find with the addressed occurrence active; if the text has changed, it still reveals the Block. No editor-local Find UI or query owner is mounted.

## Provider and Writer

`BlockDocumentSurfaceRuntime` owns the surface Y.Doc, `NodexYProvider`, lifecycle preparation, disposable checkpoint boundary, and status projection. Electron IPC implements the Document contract:

- subscribe before the state-vector handshake;
- submit idempotent binary updates scoped by `storeEpoch`, Document generation, update ID, and client session;
- acknowledge only after SQLite commit;
- fan out only durable first commits;
- repair missed, duplicated, or reordered events with state-vector synchronization.

Electron coordinates this asynchronously through the native Document bridge. A
single Rust Core process owns SQLite, the serialized writer, and the bounded Yrs
Document cache; IPC handlers never open the Store. Core validates cache
coordinates against SQLite and swaps the cached Document only after commit.

If validation or persistence fails, the provider remains pending/failed and exposes retry or reload. There is no synchronous main-process fallback and no snapshot overwrite action.

The disposable renderer recovery cache stores merged local Yjs deltas. It does
not repeatedly encode the complete Y.Doc, checkpoint remote updates already
owned by Core, or serialize one IndexedDB write per editor transaction. Normal
cache writes use a quiet/max burst boundary; persist, close, and structural
flush boundaries can force the current pending delta immediately.

## Sync Status

Fast successful updates are visually quiet. `BlockDocumentSyncStatus` surfaces only actionable or sustained states:

- pending beyond the configured grace period;
- offline/retrying;
- validation or persistence error;
- store reset or recovery-required reload;
- temporary write freeze for a structural fence.

“Saved” means the newest submitted update has a durable SQLite acknowledgement. Awareness/presence is advisory and memory-only; it is not a write lock or durability signal.

## Page and Board Read Models

A Database View window lists Page summaries, and Page pickers arrange the same summaries by Status. Each Page summary contains bounded title/preview/property data assembled from:

- the exact current Document materialization for title/body preview;
- Block lifecycle and revisions;
- Database membership, typed property values, and View position;
- intrinsic Block properties.

Full bodies never enter a View window. Page detail, reference summaries, notification summaries, and search are separate read projections and must reject stale Document/property coordinates. A committed Document event can patch summary caches, but no summary or detail payload may seed or refresh an already mounted editor.

When a Document effect has no complete projection patch, each affected renderer
consumer collapses the burst into one latest canonical repair after 300 ms of
quiet, with a 5 second starvation bound during uninterrupted input and at most
one read in flight. Reset, revocation, integrity, and true causal-gap boundaries
remain immediate. A stalled consumer retains at most 128 future effects; the
canonical read replaces any compacted tail. Inactive alternative Database
layouts issue no speculative window reads.

This is a one-way graph:

```text
Y.Doc + Block/Database authority
  -> exact-head materializations and read models
  -> Board/Card/reference/search UI
```

No arrow returns from a projection to an existing Y.Doc.

## Nodex Markdown Boundary

Nodex Markdown is the public text interchange and read format. Full serialization is appropriate only for:

- materialization/export after a validated Document transaction;
- raw read-only display;
- sending selected/current content to another product surface;
- genesis import during creation or shipped-store finalization;
- explicit body replacement with current generation/head CAS.

Explicit replacement reads Nodex Markdown and compiles stable-ID operations against the current Y.Doc. It creates a forward Yjs update; it does not replace the Y.Doc, reset causal history, or write Markdown text directly as authority.

## Lifecycle and Close

Page Stage panel tabs retain their editor session while the PageTab remains owned, but only the active panel owns a mounted EditorView DOM. Tab switching detaches the old view and later mounts a fresh view over the retained document/editor session; durable document state, local undo authority, and the explicit selection bookmark survive, while transient NodeViews and floating-plugin state are recreated. A window keeps at most four such sessions without a view. Past that, the least recently viewed one saves its document, lets its structural edits be answered and is released, and its tab loads the Page again when shown, with fresh undo history and selection; a document that cannot be saved stays open and is reused. The PageTab-owned viewport session restores a semantic Block anchor after the real EditorView root attaches and observes all mounted Blocks for later layout changes. An inactive retained session may remain a content subscriber but must clear Awareness, stay ref-passive for shell-owned close/persist handles, and remain excluded from document-wide editor hover and drag/drop routing.

Within retained cache capacity and one Store/access epoch, a durable title or body edit advances only the changed Page and affected Database View projections. It must not evict already hydrated sibling Page Details or send their Page Stage tabs back through skeleton loading.

Persist/close follows a bounded Document lifecycle:

1. run registered surface preparation (including IME and pending managed-asset work);
2. ask the provider to flush pending updates;
3. checkpoint unresolved local state only in the disposable `(documentId, storeEpoch, generation)` cache;
4. return within the bounded close deadline.

A checkpoint is recovery data, not authority. On reopen it is validated in a detached Y.Doc and only missing CRDT state may replay. Store restore rotates `storeEpoch`, invalidates old providers, and clears/rejects the old cache so pre-restore edits cannot contaminate the installed backup.

## Structural Operations

Normal same-Document edits use Yjs transactions. Identity-destructive operations and cross-Document moves require stronger coordination:

- same-Document move: one editor/Yjs transaction;
- stable-ID Agent update/delete/move: a Core-issued short write fence;
- cross-Document move: one relocation lease covering source and target;
- whole-Document restore/import: current-head CAS plus the same trusted fence.

Mounted surfaces complete IME, durably flush, ACK, and freeze briefly. The writer then validates fresh heads and commits every affected update, registry location, projection, history, and immutable receipt in one SQLite transaction. A pre-commit failure leaves the old state; a post-commit delivery gap repairs through receipt and state-vector resync.

Clients never construct durable fence proof themselves. A stale/offline update overlapping moved or invalidated Block IDs becomes typed recovery evidence and forces reload instead of creating ghost content.

## Reference-Only Surfaces

Page and Database View references do not accept generic child Blocks. A collapsed row renders only a summary. Expanding a visible Page reference mounts the target Page's own `BlockDocumentSurface`; the target body never becomes children of the host Y.Doc.

Nested surfaces are lazy and bounded by a renderer activation budget. Expansion, visibility, selection, and presence are window-local. An ancestry guard prevents direct or indirect recursive expansion.

## Invariants

- Page title/body authority is the owned Y.Doc, not shell props, Nodex Markdown, a derived View, or a renderer draft.
- An ordinary editor transaction must not serialize or submit the whole body.
- Every writable mount owns a distinct Yjs client/session identity.
- A durable ACK is emitted only after the SQLite transaction commits.
- Remote updates do not echo and do not enter local undo.
- Page/View read-model updates never call `replaceBlocks` on an existing surface.
- There is no whole-Page title/body conflict overwrite path.
- Markdown text replacement is explicit, exact-head gated, and produces a forward update.
- Block/Page writes go through Rust Core's serialized writer; main-process handlers never open SQLite or run Page transactions.
- Board caches remain summary-only and full bodies load only through explicit scoped reads or mounted Documents.
- Reference surfaces never store a foreign body in their host Document.
- Retained inactive tabs clear Awareness and do not own active shell refs.
- Restore/store-reset boundaries reject old epoch checkpoints and outboxes.
- Sustained editing has bounded amplification: queued Yjs transactions merge,
  disposable recovery stores local deltas, canonical projection repair is
  single-flight, and future-effect buffers and grouped window reads are capped.

## Testing Expectations

Meaningful regression coverage belongs at behavior boundaries:

- `nodex-y-provider.node.test.ts`: convergence, duplicate/out-of-order updates, durable ACK ordering, retry, delta-only checkpoint recovery, epoch reset, and bounded commit/cache-write amplification under sustained edits.
- `block-document-surface.test.tsx` and runtime tests: descriptor validation, subscribe/sync before mount, bounded persist/close, reload, and inactive Awareness.
- collaborative title and Page Stage component tests: direct Y.Text/body binding, local undo ownership, retained-tab identity, and fail-closed descriptor errors.
- Rust Document Module tests: snapshot+tail reconstruction, schema/identity validation, atomic materialization/index commit, cache eviction, and post-commit recovery.
- relocation/Document operation tests: leases, exact-head conflicts, fault injection, stale update recovery, and all-old/all-new outcomes.
- causal projection, invalidation, List-window, and Board-store tests: exact-head
  convergence, bounded effect buffers, long-burst read budgets, single-flight
  first windows, bounded grouped reads, and rejection of stale projections.
- LocalCommit ingress tests: bounded inline Document validation concurrency
  without weakening atomic packet admission or integrity checks.
- reference surface tests: idle collapsed rows create no provider; explicit Page-title engagement or expanded visibility mounts only the target Document within the provider cap; cycles remain navigation-only.

Use seeded development instances and manual multi-window review for sync/error chrome and retained editor UX. Keep isolated error and lifecycle contracts in focused renderer or browser tests. Do not add tests that merely assert styling strings.

## When Extending Page Stage

Ask which owner the feature belongs to:

- collaborative content -> Yjs transaction in the owning Document;
- lifecycle/property/membership -> typed Block or Database mutation;
- export/import -> explicit Nodex Markdown boundary;
- reference expansion -> lazy target Document surface;
- selection/search/open state -> window-local UI;
- history -> immutable checkpoint/evidence plus forward restore.

If a proposed path needs a Page detail projection to refresh a mounted editor or needs to submit the complete body after a keystroke, it violates this contract.
