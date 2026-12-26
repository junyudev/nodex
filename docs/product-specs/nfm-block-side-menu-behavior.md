# Page Editor Block Side Menu Behavior

Status: Active
Last updated: 2026-11-29

## Purpose

The Page editor block side menu is the block-scoped action surface for Card Stage descriptions. It opens from the editor side handle and keyboard block-action path, advertises the current block scope, and runs only working actions in every build.

## Scope Title

The first section title describes only the top-level action roots. Descendant blocks inside selected roots do not increase the displayed count.

- No target blocks: `Block`
- One target block: label by block type
- More than one top-level target block: `${count} blocks`
- Multi-selection always uses the count label, even when every selected root has the same block type

Single-block labels:

| Block type                          | Label                  |
| ----------------------------------- | ---------------------- |
| `paragraph`                         | `Text`                 |
| `codeBlock`                         | `Code`                 |
| `heading` with `level: 1/2/3`       | `Heading 1/2/3`        |
| `heading` with `isToggleable: true` | `Toggle heading 1/2/3` |
| `bulletListItem`                    | `Bulleted list`        |
| `numberedListItem`                  | `Numbered list`        |
| `checkListItem`                     | `To-do list`           |
| `toggleListItem`                    | `Toggle list`          |
| `quote`                             | `Quote`                |
| `divider`                           | `Divider`              |
| `image`                             | `Image`                |
| `callout`                           | `Callout`              |
| `prompt`                            | `Prompt`               |
| `table`                             | `Table`                |
| `pageRef`                           | `Page reference`       |
| unknown or unsupported              | `Block`                |

## Production Actions

Production row order for a normal editable block is:

1. `Turn into`
2. `Color`
3. `Duplicate`
4. `Annotate`, when the Page is shown beside a chat
5. `Send to chat`, when the Page can reach a chat
6. `Add to composer`, when the Page is shown beside a chat
7. `Move to`
8. `Delete`

The chat actions belong to the same action group as `Duplicate`, `Move to`, and
`Delete`; they do not create a separate section.

`Duplicate`, `Move to`, and `Delete` operate on top-level selected roots. `Turn into` and `Color` operate on the expanded selection, including descendants. `Color` is enabled only when every selected target supports at least one color prop; text and background color submenu groups are hidden independently when unsupported.

Only an action whose key works shows one. `⌘/Ctrl+D` duplicates in the menu and in the text, where it
copies the selected Blocks or the one holding the caret. `Delete` deletes from the menu while its
search is empty; with a typed search it edits that text.

`Annotate` closes the menu and opens an [annotation](nfm-editor-text-action-menu-behavior.md#annotations)
on the selected Blocks as a whole.

`Send to chat` follows the [text selection menu](nfm-editor-text-action-menu-behavior.md#chat-submission).
Beside a chat, activating the row sends the retained top-level Block roots,
including their descendants, to that chat; the row shows the current `Send to chat` binding, and its submenu
opens the destination picker on hover for any other chat. Without a chat beside the
Page, the row opens the picker. New and existing chat targets establish the source
Page relationship before submission. `Add to composer` appends the same
content to the beside chat's draft. Image capture follows
[Page Prompt Image Inputs](nfm-page-prompt-image-inputs.md).
These rows show their editable command's current platform shortcut, omitting the
hint when unassigned.

Table header row/column actions appear only for one selected `table` root when table headers are supported.

For one selected Code Block, the menu prepends this Code group:

1. `Copy code`
2. `Wrap code`
3. `Language`
4. `Format code`, only when the selected language has a registered formatter

The generic production rows follow this group. `Wrap code` reads and writes renderer-local state without changing the Block Document or closing the menu. `Language` uses the canonical Code language catalog. Code Blocks do not expose a caption action. The full Code contract is defined by [Page Editor Code Block Behavior](nfm-editor-code-block-behavior.md).

## Page connections

Page Mention, Page Reference Block, Page Link, and owning Subpage behavior is
defined by [Page Connections](nfm-editor-page-reference-behavior.md).
Deleting a `pageRef` removes only its non-owning shell and never deletes the target Page.

## Layout

The side menu surface is a compact dialog:

- Width: `265px`
- Preferred placement: left of the side handle; flips right when the left side cannot fit
- Window boundary: `12px` inset; when neither side fits, the menu shifts inside that boundary and its width is capped to the available space
- Max height: `70vh`
- The available height bounds the action scroller, keeping every action reachable in a short window
- Row height: `28px`
- Section title: `12px`, subdued token color
- Search input at the top
- Listbox semantics for rows
- Group separators at visual group boundaries
- Submenu flyouts prefer the right side for `Turn into`, `Color`, `Move to`, `Send to chat`, and Code `Language`, with their shared Popover collision handling
- Entry/exit motion: `200ms` opacity/scale, with reduced-motion fallback
- Transform origin follows the resolved placement: right center on the left side, left center on the right side

The hovered Block's gutter holds two quiet controls: Add block (`24px` square) and
the drag handle (`18 × 24px`), each drawing a `16px` glyph in tertiary ink. The
handle uses the compact two-by-three grip shared by every Nodex drag handle. Hover
gives a control one soft foreground tint with a small corner radius and no
transition; the drag handle keeps that tint, and reports itself expanded, while
the menu it opened is showing.

The hover-only drag handle remains attached to the same Block and DOM node from
primary-button `pointerdown` until the click/cancel settles or the native drag
reaches `dragend`. A `pointercancel` after `dragstart` is the browser handing
pointer ownership to native DnD, not the end of that drag. Ancestor scrolling
may reposition or hide an idle side menu, but it must not replace a handle
during an owned pointer/drag gesture.

Exit motion is visual-only. A closing editor popover preserves its final
committed React subtree and geometry, leaves editor interaction ownership, and
is inert and hidden from assistive technology until unmounted. It must never
materialize an eventless `draggable`, link, button, input, or other native HTML
interaction from a serialized DOM snapshot.

Opening the menu establishes one structural Block selection. Its accent backdrop
extends beneath the complete selected subtree without changing text or inline
colors. Individually selected Code and Image Blocks use a thin boundary around
their own surface without tinting their contents. That frozen Block target stays
visible while Search actions or any submenu owns focus. Dismissing the menu
releases its retained selection presentation as exit motion begins; the underlying
editor selection remains authoritative. The menu never adds a second inline
text-selection paint over the Block selection.

Footer metadata is optional. Production hides the footer when there is no real metadata.

## Submenus

`Turn into` includes supported non-destructive Page editor block conversions:

- Text
- Heading 1/2/3
- Toggle heading 1/2/3
- Bulleted list
- Numbered list
- To-do list
- Toggle list
- Quote
- Code
- Callout

The same target matrix applies to ordinary Blocks and owning Subpages. A mixed
selection is one action: every ordinary Block in the selected host forest is
reclassified, while each Subpage keeps its Block identity, contributes its
rich title as inline content, and contributes its body roots as direct
children. Those contributed body Blocks keep their types, IDs, hierarchy, and
nested owners. The sole canonical empty Page paragraph remains in the dormant
Page Document rather than appearing as an empty child.

Ordinary-only selections commit in one local editor transaction. If any Page
is present, Core commits the complete selected forest and all Page capability
changes atomically. A Canvas or Database anywhere in the expanded selection
rejects the complete action; ordinary neighbors are not partially converted.

Divider is intentionally not part of the generic `Turn into` list because converting content blocks to dividers would discard content.

`Color` exposes text and background color groups only when the current expanded selection supports the target prop.

`Move to` reuses the Page editor move-to popover contract: DB rows create destination cards, card rows append selected blocks into an existing card, and source roots are removed after a successful move.

## Verification

Focused model and renderer tests own selected-root scope, action availability,
search, submenus, and operation dispatch. Browser tests own viewport collisions;
the native Block drag gesture belongs to Electron smoke coverage. Review
integrated editor composition and viewport fit in a seeded development instance.
