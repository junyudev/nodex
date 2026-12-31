# Page Relocation Behavior

Status: Active
Last updated: 2026-12-31

## Scope

`Move to` in Sidebar Pages, Board, List, and every other Page action surface
changes the Page's exclusive Library parent while preserving its Block/Page ID,
owned Document, content, Files, references, historical Database key assignments,
and deep links. All surfaces use the same picker, typed destination read,
mutation, success feedback, and Undo behavior. A Project is never a Page parent.
A Project name shown beside a Database is only quiet context for that Database's
primary binding.

Moving to a Database resolves its active default View and Data Source and
creates the current membership, View placement, Source-defined Properties, and
current Page key there. Moving to a Page creates an owning child Page shell in
that Page's Document. Moving to `Pages` makes the Page a Library root. Source
membership and Source-defined values become dormant when the destination is
not a Database; they are not copied into intrinsic Page state.

## Menu and picker

The Board/List Page action order is `Open in`, `Copy`, `Move to`, optional
`Reorder`, then the separated `Delete`. Sidebar Pages opens the same compact
resource menu from either the row's visible action button or a right-click
anywhere on that Page row. The label is exactly `Move to`, without an ellipsis.
`Reorder` means position inside the current View and is unrelated to parent
relocation. It is shown only when the startup capability
`database-page-reorder-menu` is enabled.

`Move to` opens a portaled 330-pixel right-side submenu using the shared
destination-picker frame. Its autofocus search field searches two Core-owned
sections together. With an empty query they are:

- `Databases`: eligible active Databases in the current Library with an active
  default View and Data Source. A primary Project name may appear as quiet
  secondary context and participates in search.
- `Recent`: up to eight eligible recently updated Page destinations. When the
  current parent is a Page it is first and labeled `Current`.
- `Pages`: the `Space` top level plus a lazily expandable Page tree.

Search removes `Recent` and replaces the Page tree with flat Page matches and
complete ownership paths while continuing to search Databases. Query-fresh
metadata preview rows may appear immediately but remain disabled until the
authoritative relocation read supplies their exact move ETag.

The current parent remains visible, is labeled `Current`, and cannot be
selected. Core excludes the moving Page and every destination it owns, including hosted
Databases and their Data Sources, rows, and nested Pages. This applies to the
Recent, tree, and search results before counts and paging. A bounded window
that has more entries directs the user to search.

Arrow Up and Arrow Down move through selectable rows and skip `Current`.
Arrow Right expands a focused Page, Arrow Left collapses it, Enter commits the
focused destination, and Escape closes the action menu. Initial tree loading
feedback is delayed for 400 milliseconds. Search shows loading while it waits
for initial matches or checks their eligibility. When those reads settle with
no eligible destinations, the picker shows `No matching destinations` while
additional matches can continue to arrive. A failed read or mutation stays
inside the picker as a compact inline error.

## Authority and atomicity

The trusted Library destination read returns display metadata, a typed
`library | page | data_source` destination, current-parent state, and a move
ETag fenced to the source and exact destination authority. Renderer code does
not derive a Data Source from a Project, reconstruct ancestry, simulate Project
grants, or compose a source delete with a target insert.

One Library mutation revalidates the store epoch, source Page, destination
Library, active lifecycle, destination Document or Database/View/Data Source,
cycle exclusion, and move ETag. It then changes typed parentage, owning shells,
membership, View ranks, Page-key projection, affected Documents, history, and
LocalCommit delivery in one SQLite transaction. A stale or unauthorized target
leaves both source and destination unchanged. A destination inside the moving
Page's ownership is refused with “A Page can't move into itself or anything it
contains.” The picker shows the error inline.

## Undo

A successful `Move to` action returns a one-shot Undo token. Core records the
original parent and position and the resulting parent. Undo uses the same
[placement and retained Property checks](nfm-editor-structural-editing-behavior.md#undo-and-redo)
as a whole-Page drag. It restores the Page and consumes the token in one
transaction.

Core rejects a reused or altered token or one from a different Store epoch.
Undo also refuses a former parent now owned by the moved Page. The token
remains available when a conflict is repaired.
