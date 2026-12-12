# Aerial View Behavior

Status: Active
Last Updated: 2026-12-12

## Intent

Running many chats at once, each delegating to subagents that delegate again, leaves no single
place that answers what all of that work is doing right now. The sidebar shows each chat, the
Inbox what needs the person, Activity what already happened and the Board the work itself.
**Aerial view** (鸟瞰 in Simplified Chinese) shows the work in motion from above: every chat with
live work in its scope, every subagent under it, and how each part stands, on one board that
always fits its tab. Nothing scrolls: a glance answers where work is under way, what came back
and which chat needs its person. A chat's own Subagents map is the close-up of one tree; Aerial
view steps back to all of them.

It is an ordinary tab, so it can stay open beside the Inbox or beside a chat while the person
works elsewhere. It reads; it never becomes a second Inbox. Questions and approvals are answered
where they already are, in the chat or the Inbox; the view only shows the way there.

Main composes the view from live Session activity, the Runtime's subagent overviews and Core's
Session placement; see [Agent Runtime behavior](agent-runtime-behavior.md#session-activity).

## Opening and placement

- Aerial view is the `agents` surface. A Scene holds at most one; opening it again selects the one
  already open, with the scope it keeps.
- It opens in the Library Inbox Scene, a Project Scene and a chat's content or bottom panel, never
  in Space.
- **Aerial view** in an Inbox's header, beside the Board button, opens it in the group to the
  Inbox's right, creating that split, so the Inbox and Aerial view show side by side. A chat's
  Subagents map offers **Aerial view** beside its Map and List switch, which opens it beside that
  chat. The command palette (`Open aerial view`) and the panel's new-tab menus offer it too.
- Its scope is one Project, or every Project together with chats that belong to none. It starts
  as the place it opened from: a Project Scene's Project, every Project from the Library Inbox,
  and a chat's Project, or every Project for a chat without one. The picker at the top of the tab
  changes it, and the tab keeps the choice.
- The tab's glyph says how work in scope stands, as a chat's own tab does: the question bubble
  while a chat waits on its person, a spinner while any chat works, and otherwise Aerial view's
  own glyph: a lead with one subagent beside it and one stepped in beneath it.
  It keeps saying so while another tab is selected.

## What it shows

The tab has three parts: a toolbar with the scope picker and a readout, the board, and Recent
along the lower edge.

### The board

Every chat with live work in scope is one **formation**: working, waiting on its person, queued for
the Runtime, or running background work. Side chats and Nodex's own conversation are not shown;
archived chats never are.

- The chat's **lead card** fills the formation's top-left corner: its Agent's mark, its title, how
  its work stands (elapsed time while it works, `Queued · #n`, `Background`), one line about the
  work (the request waiting on the person, else the Run's opening statement, else its background
  work), its model and effort, and how many of its subagents have reported back.
- Each subagent is a **tile** of one size, beside the lead and then in rows beneath it, in the order
  it was delegated. A new subagent takes the next free place and never moves an earlier one.
- A workflow run takes a row of its own: its tile, then one **cell** per agent grouped by phase,
  finished agents first, so the row fills from the left as the run progresses and agents still to
  start show hollow. Selecting a cell selects its workflow.
- Work a subagent delegated, at any depth, shows as marks on its tile, a few marks and a count, so
  a tile never changes shape or place when its subagent starts delegating. Opening the subagent
  shows that work in full.
- Delegation is drawn as a **bus**: a trunk from the lead, a rail under each row and a stem into
  each tile. The routes that lead to live work are solid and carry a pulse that travels away from
  the lead; the rest stay faint. A stem takes the colour of the harness its subagent runs on.
- **Colour belongs to work in progress.** A running tile is tinted with its harness colour; a
  finished one recedes to an outline with its name dimmed, so a busy board reads as lit work over
  quiet history. A failed one keeps a danger outline; a stopped one stays quiet.
- The board holds up to 64 live and 64 finished subagents per chat, and up to 600 across every
  chat. Chats take turns in start order, first for live work and then for finished work. Each
  group shows the earliest delegations first. When a chat has more, its last tile counts the rest
  and opens the chat.

A quiet label above each formation names its Project while every Project shares the view, the
work Page it is the active chat of, and the Nodex mark when Nodex watches it.

### Fit and detail

The board always fits its tab. Its scale snaps to a short ladder of steps, the largest at which every
formation fits both ways, so one more subagent never shrinks everything a little. The scale decides
how much each tile says: at full size a card with its name, status and model; then a chip with its
avatar and name; then its avatar alone; then only its state. Text keeps its size at every step. A
formation with many tiles spans two columns where the board has three or more.

### Holding still

A view kept in sight does not jump:

- Formations keep the order their current work started in. Each keeps the column and the width it
  first took for its whole life; only a change in the number of columns deals them again. A formation that grows
  pushes down only those beneath it in its column, smoothly.
- A change in how work stands changes what a tile shows, never where it is or how big it is.
- The board shrinks to the next step at once when the fleet stops fitting, so nothing is ever cut
  off. It grows back only once the larger step fits with room to spare, has kept fitting for a
  moment, and the pointer has left the board.
- A chat whose work ends holds its place, faded, for a few seconds, then folds into Recent once the
  pointer is off the board. A chat whose work starts again returns at the end.

### Attention

A chat waiting on its person carries the board's one solid flag, `Needs approval` or
`Needs your answer`, in the attention tone, with its formation outlined in that tone and its request
shown on its lead card. The lead rings once when it starts waiting; nothing repeats. The readout
counts these chats first: `n needs you`, which moves to the next one, as does Space.

The readout then says how many agents are working, how many chats are queued while any are, and how
many subagents have reported back of all of them.

### Recent

Recent lists the chats whose work ended in the last 24 hours, newest first, as compact marks along
the board's lower edge: the Agent's mark, the title, how long ago, and a dot while its result is
unread; one that did not finish carries the danger tone. A mark opens its chat. **Show all** lists
them with how many subagents each had, its Project while every Project shares the view, and when and
how it ended, ten at a time with **Show more**, up to 500. A narrow tab shows how many are unread
instead of the marks.

With nothing active or recent, the tab says that no Agent is working and that chats appear there
while their Agents work. With recent chats but none live, the board says no Agent is working right
now.

## Acting from it

- A click **selects** a lead, a tile, or a cell that stands for a subagent; a click on a workflow's
  cells selects the workflow. Corner brackets mark the selection, and a command bar floats over the
  board's lower edge without moving anything: what the selection is and how its work stands, what
  it did last while it works, and its actions.
- **Open chat** (Enter or a double-click) opens a lead's chat; in a Project Scene the chat opens in
  the Project's Agent Dock, so the tab stays in place, and anywhere else the window goes to the
  chat. While the chat waits on its person the action reads **Answer in chat**.
- **Open beside chat** (Enter or a double-click) opens a subagent beside its chat, as its row in
  the chat's Subagents tab does.
- **Stop** (S) appears while a subagent is live and the reader may stop it. It asks once more
  (S or Enter confirms, Escape cancels); there is no stop across several selections.
- **Focus** (Z) glides to the selected formation at full detail and fades the rest; a minimap of
  the whole board appears, and a chat that needs its person off screen pins to the nearest edge.
  Pinching, Command or Control with the wheel, or dragging the board looks closer freely. **Show
  all** (F), Escape or a double-click on empty board returns to the fitted board.
- Arrow keys move the selection: left and right through one formation, up and down between
  formations. A tile's details appear in a card after a short rest when the tile is too small to
  show them.

## Live updates

While the tab shows, it follows live work. Elapsed times tick every second while a chat or any of
its subagents works; how long ago chats ended refreshes every half minute. A result that comes back
travels its route home to the lead once; a subagent that joins grows out of its rail. Only the lines
carry ambient motion: a tile never animates merely because it runs, since being on the board says
that. Reduced motion keeps the board still. While the tab is hidden it stops following and holds its
lines still, and catches up when it shows again. The glyph alone keeps following while hidden. A
view that cannot hold every live chat says so above the board.
