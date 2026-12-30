# Page Editor Text Action Menu Behavior

Status: Active
Last updated: 2026-12-27

## Purpose

The text action menu is a projection of an executable editor selection. Its
visibility and selection paint must never outlive the selection or an explicit
handoff owner.

## Selection lifecycle

The menu appears only for an eligible expanded text selection after the
pointer gesture has settled. It stays hidden while the pointer is down or a
drag is active. Pointer cancellation, drag completion, window blur, and editor
unmount all settle the gesture state so a later valid selection cannot remain
permanently suppressed.

Selecting is what opens the menu. An edit can only close it, along with the text it
was about, whoever makes the edit: a selection the person has left behind, or whose
menu they have dismissed, stays quiet while an Agent or another window changes the
Page. The same holds for the toolbar of a selected image or file: it closes with the
image and never moves on to the next one. Taking hold of Blocks by their drag handle
moves them and opens neither.

Collapsed selections, Block-level selections, table-cell selections, Code
Block selections, and selections owned by a nested editor do not open the text
action menu. Only the active editor surface paints its selection presentation.

## Handoff owners

Focusing the toolbar may retain the expanded inline selection for formatting
or link entry. Opening a Block action such as `Send to chat` or `Move to`
atomically hands the same command range to a Block-level lease: the inline
selection paint is removed and the selected Blocks receive one Block-level
presentation. Action execution reads the Block IDs captured by that lease.

Closing, accepting, or unmounting a child surface releases its lease. The
editor either restores an eligible live inline selection or clears both the
selection presentation and command target. A CSS highlight without a live
selection or active lease is invalid state.

## Window boundaries

Editor action and formatting menus retain their preferred placement when it fits
within an `8px` window inset. They try the opposite side before shifting along
both axes. A tall multi-line selection may leave neither side enough room;
the menu then overlaps the selection as needed to keep its actions visible.

## Layout

From top to bottom the menu holds [Ask for change](nfm-editor-ask-for-change-behavior.md),
[Annotate](#annotations) and [Send to chat](#chat-submission), the block type picker, and
two rows of formatting controls ending in `More`, which opens the
[Block side menu](nfm-block-side-menu-behavior.md) for the same selection,
including `Move to`. The menu contains only working actions.

## Annotations

`Annotate` lets the person point at part of a Page and tell the Agent something about
it, without writing in the Page. It is offered beside a chat, in any Page editor, and
belongs to that chat's Composer.

- Annotating marks the exact selection with a numbered blue highlight and opens an
  optional comment beside it, the same one a
  [selection in a reply](codex-thread-transcript-behavior.md) opens: `Enter` or
  `Comment` saves it and focuses the Composer, `Shift+Enter` adds a line,
  `⌘/Ctrl+Enter` saves and sends, and `Escape` discards a new annotation or an
  unsaved edit.
- A text selection keeps its exact characters. A Block selection, or a Block without
  text such as an image, is annotated and tinted as whole Blocks.
- Page and reply annotations share one numbered set and one Composer pill. Its preview
  links each Page annotation to the Block it starts in. Editing one from the pill
  opens its Page beside the chat first when it is not shown.
- Pins appear wherever that Page is shown beside the same chat, and only there. They
  are drafts of one message: they stay with the
  [unsent draft](message-content-behavior.md#unsent-drafts) across restarts, never
  change the Page, and are not visible to other people or other chats.
- A highlight follows its text while anyone edits the Page. Deleting the text hides the
  pin; undoing the deletion brings it back. The annotation itself stays in the pill
  with the quote it last had until the person removes or sends it.
- The Agent receives each quote as it last read in the Page, with the Page, a link to the
  Block and the comment. Annotating saves the Page's pending edits, so the Agent finds the
  quote where it looks. It can point at an annotation by number in its reply.

## Chat submission

When the Page can reach a chat, the menu offers `Send to chat`, on the Composer's send
glyph. Beside a chat — the Page is shown in that chat's Scene, whether it is a Project
Page or a Library Page beside a Project chat — activating it sends the selection there
at once. Its tooltip names that chat and the current `Send to chat` binding, and a
`Send to another chat` chevron beside it opens the destination picker. Without a chat
beside the Page, `Send to chat` opens the picker itself.

To say something about the selection before sending, [annotate](#annotations) it.
`Send to chat` sends the content itself, with its images.

The picker lists the chat beside the Page first as `This chat`: its live Thread,
or a first Turn in it while it has none and may start one there. The Page's
Linked chats follow, marked `Linked`, then recent chats with the Page's Project
first, and `New chat` at the bottom. The menus that open the picker read these
lists ahead, and the picker opens with the ones it last showed while it refreshes
them. Typing searches every chat by title and history. There is one kind of send: the content goes to the chat and the Page
stays as it is.

A send uses the Blocks covered by the selection, including their
descendants. As with a Composer send, it is taken the moment it is made: the
message appears in its chat where that chat takes it — as its next message, inside
its current Turn, or in its queue — the selection collapses, the menu or picker
closes, and a toast confirms. Delivery follows in the background, in order with the
chat's other sends, once the Page's latest edits are saved. A failed delivery is
reported with its reason, leaves the message in the chat marked Not sent, and leaves
the Page as it was.
Selected [Prompt](nfm-editor-prompt-block-behavior.md) Blocks record the send.
Library image references are captured through the source Page before a chat is
created or a message is submitted; see
[Page image inputs](nfm-page-prompt-image-inputs.md). A Page send into a chat in a
Turn follows the Composer's Queue or Steer default, and while that chat is in a
Turn the send control's tooltip says so on a second line: `Queues after its current
turn` or `Steers its current turn`.

## Keyboard

`Annotate` annotates the selection, or with a bare caret the Block holding it, for the
chat beside the Page. It is the same command that annotates a
[Browser page](workbench-shell.md#browser-annotations), `⌘/Ctrl+Shift+.` by default;
inside a Page editor it always means the Page.

`Send to chat` sends the selection, or with a bare caret the Prompt holding it, to the
chat beside the Page. Without a chat beside the Page it opens the Block side menu
on `Send to chat` with the picker shown.

The commands are editable in Settings → Keyboard shortcuts and match only events
inside the Page editor root, ignoring IME composition. `Send to chat`
defaults to `⌘/Ctrl+Shift+Enter`. Menus and tooltips use
the command registry's current platform labels; unassigned commands show no hint.
Prompt activation remains the fixed `Modify current block` shortcut,
`⌘/Ctrl+Enter`, with a platform-formatted tooltip.
