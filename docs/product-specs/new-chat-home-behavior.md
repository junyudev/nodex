# New Chat Home Behavior

The New Chat home centers the ordinary Composer in its pane. A small Nodex mark sits above
the Project picker and the message.

## Fitting the pane

The draft grows down from a stable first line. As space runs out, the Composer moves up to
keep its controls in reach and the mark disappears. Only a Composer taller than its pane needs
to scroll. The first turn puts the Composer at the foot of the conversation.

## Save to Inbox

The Inbox icon beside Send saves the draft for later. Its tooltip shows **Save to Inbox** and
`⌘/Ctrl+Enter`. This shortcut belongs to New Chat only. With the long-prompt preference on,
Enter still adds a line to a multiline draft and `⌘/Ctrl+Shift+Enter` sends it to the Agent.

Saving waits for any Project change, keeps the selected model when available, and leaves the
unstarted chat open. Text, pasted text, images and included Page or Block links travel with the
message. Other attachments must be removed before saving. On confirmation the draft clears,
focus returns to the Composer and **Open** leads to the saved Page. A failure leaves the draft
in place. [Inbox](inbox-behavior.md) owns routing and confirmation.

## Hero mark

- The mark is a 44px decorative hit target above the Composer. Its idle rendering is a low-contrast SVG mask with no white app-icon border.
- Fine-pointer hover may start one non-looping glyph performance. The performance continues after the pointer leaves and does not restart when the user clicks.
- A primary click rotates the mark toward the click direction. Nearby repeated clicks add full turns to the active rotor; differently directed clicks compose independent rotors. Every rotor closes at the pose that existed before the click sequence.
- During rotation the fitted brand projection becomes a rounded cube. Top, front, and right faces may contain centered white insets; the left face remains dark. Glyphs belong to the front face and follow its projection, occlusion, and antialiasing.
- Reduced-motion users always receive the static mark. The mark is decorative and does not enter keyboard navigation or the accessibility tree.
- In the personal Space, Home's sidebar title leads with the same mark at 18px in the title's own color. It answers hover and clicks exactly as the hero mark does. A team Space's title has no mark. The Runtime ownership rules below apply to both marks, each sizing its canvas and backing store to itself.

## Runtime ownership

- Idle rendering creates no canvas, WebGL context, timer, or animation frame. The renderer, mesh, and glyph scenes load only after a fine-pointer hover or click.
- A click uses one direct WebGL2 canvas and one shell draw call. Backing-store resolution follows the device pixel ratio and charged scale; analytic signed-distance antialiasing keeps panel and glyph edges stable.
- SVG and WebGL are mutually exclusive presentation layers. Canvas ownership removes the complete SVG from display rather than using inherited visibility, because individual glyph paths manage their own visibility. The first canvas frame must exist before hiding SVG. On settle, the renderer presents one exact rest frame and verifies that pose and glyph scene are unchanged before handing ownership back to SVG.
- Unmount, reduced-motion changes, context loss, or initialization failure stop pending work and release GPU resources. Failure leaves the static SVG visible.

## Project selector

The Project chip above the message opens the searchable Project picker.

The picker, `/project` and the `+` menu list the chat's current Project first, then the Projects
worked in most recently in this Space, then the sidebar's order, and each can leave the chat in no
Project. `⌘/Ctrl+Alt+Shift+O` or **Choose project for new chat** in the command palette opens the
picker of the unstarted chat on screen, or starts a new chat and opens it there. Pressing the New
chat shortcut again does the same once the new chat has the keyboard, or while it is still opening;
buttons never do, so a double click on New chat only opens the chat. The chip's tooltip shows the
shortcut.

Typing filters Projects and actions by name, and Enter chooses the highlighted row. Because the
current Project leads, a bare Enter keeps it. Projects whose name matches come before those whose
description or folder does, and a search that finds nothing still offers **New project**, which is
always last. Choosing a place returns the keyboard to the message, as does closing a picker a
shortcut opened; Escape from a picker opened at its chip returns to the chip.

The selected Project is the chat's own. Choosing another Project, or no Project, moves this
unstarted chat there at once, with its Composer, attachments and tabs, so its sidebar row
shows where it will run and no second chat is made when it starts. The choice shows
immediately; a first message sent before the move lands waits for it. A move that fails
returns the selector to the chat's Project and says so. The Project Agent Dock keeps its
chats in its own Project and does not offer the choice.

**New project** opens the ordinary Create project dialog over the chat. Creating one moves the
chat into it, like choosing any other Project, and the person stays in the chat. Closing the
dialog, with or without a new Project, returns the keyboard to the message. A Project that cannot
be created keeps the dialog open with the reason.

## System prompt

New Chat shows no control for the [system prompt](agent-instructions-behavior.md#system-prompts).
The Composer's `+` and `/` menus offer the person's own and their Mods', and the one they choose shows
in its footer until the first message. Where the person chose one for the Project's chats, a new chat
there shows it from the start, and a click removes it.

## Execution context

New Chat offers the local Project workspace or a new worktree. Both choices use
the ordinary Composer, file attachments, workspace search, and first-send
workflow. Only executable targets belong in the selector and Composer model.

With no Project selected, the Composer's project chip names where the chat
works instead of asking for a Project: `New folder`, or the name of the folder
chosen for it. Its menu lists Projects first, then a `No project` group with
`New folder` and `Choose folder`. The choice stays open until the first
message; see [Projectless Chats](codex-workspace-behavior.md#projectless-chats).

## First-send transition

- Enter and the Send button share one submission lifecycle. After a successful start, both clear the current Composer draft and show the same first user message; a failed start preserves the draft.
- A durable Session-to-Thread binding may arrive before the initiating renderer has committed the first optimistic turn. During that interval, the New Chat composition remains visible. It is replaced only when the first user turn can be shown, so the surface never passes through an empty attached-Thread frame.
- Backend discovery and binding must preserve the active Codex Composer subtree while a New Chat Session becomes a Codex Thread. Draft cleanup follows the latest Composer identity after that binding, including the Project Agent Dock surface.
- Starting a chat never moves the window. The chat is the Session the person sent from. Someone who moves on while the Agent starts stays where they went; the reply makes the chat unread like any other.
- Sending the first message makes the draft that chat at once, while its Agent is still being prepared: Core names it by the message and the next `New chat` opens a fresh draft. Its sidebar row shows that it is working from the moment of sending.
- A busy computer delays a first message and does not fail it: see [how sending waits](agent-runtime-behavior.md). A first message that is refused returns its draft to the Composer it was sent from. When the person has moved on, the `Message not sent` toast offers `Open` to go back to it.

Visual motion, edge quality, and repeated-click feel are accepted through manual review in the seeded New Chat surface. Browser automation is not a release gate for this feature.
