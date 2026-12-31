# Aerial View Behavior

Status: Active
Last Updated: 2026-12-17

## Intent

Running many chats at once, each delegating to subagents that delegate again, leaves no single
place that answers what all of that work is doing right now. The sidebar shows each chat, the
Inbox what needs the person, Activity what already happened and the Board the work itself.
**Aerial view** (鸟瞰 in Simplified Chinese) shows the work in motion from above: every chat with
live work in its scope, the subagents at work under it and those just back, and how each part
stands, on one board that always fits its tab. Nothing scrolls: a glance answers where work is
under way, what came back and which chat needs its person. A chat's own Subagents map is the close-up of one tree; Aerial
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
the Runtime, running background work, or resting on a [Wait](chat-waits-behavior.md) Nodex will
wake it from. Side chats and Nodex's own conversation are not shown;
archived chats never are.

- The chat's **lead card** fills the formation's top-left corner: its Agent's mark, its title, how
  its work stands (elapsed time while it works, `Queued · #n`, `Background`, or what it waits for,
  such as `Waiting for CI on PR #374`), one line about the work (the request waiting on the person,
  else the Run's opening statement, else its background work, else how its Wait stood when Nodex
  last looked), its model and effort, and how many of its subagents have reported back. A lead with no
  tiles beside it stretches across its formation and keeps that count.
- Each subagent at work is a **tile** of one size, beside the lead and then in rows beneath it, in
  the order it was delegated. A new subagent takes the next free place and never moves an earlier
  one.
- **Results fold into the lead.** A subagent keeps its tile for a minute and a half after its work
  ends, long enough to see its result come home; then the tile fades and its result is counted on
  the lead alone. A failure keeps its tile for ten minutes. A subagent also keeps its tile while
  work it delegated goes on, and while it is selected. The tiles that remain close ranks smoothly,
  and the board grows once it can. The chat's own Subagents tab keeps the full list.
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
- The board holds up to 64 live subagents per chat and up to 600 across every chat, the earliest
  delegations first, with chats taking turns in start order. When a chat has more live work, its
  last tile counts the rest and opens the chat. Each chat also brings its eight latest results,
  as many as a moment needs.

A quiet label above each formation names its Project while every Project shares the view, the
work Page it is the active chat of, and the Nodex mark when Nodex watches it.

### Fit and detail

The board always fits its tab. It snaps to a short ladder of steps, the roomiest at which everything
fits, so one more subagent never shrinks everything a little. Text keeps its size at every step.

- While formations stay legible, the steps are scales, and the scale decides how much each tile
  says: at full size a card with its name, status and model, then a chip with its avatar and name.
- Where a smaller scale would leave tiles only an avatar, as in a narrow tab beside the Inbox, each
  formation becomes a **card** measured in pixels instead. At its roomiest a card keeps its label
  above and a lead of title, line, model and count; then the lead is one row that also names the
  Project and gives up its line and gauge as it narrows. Running subagents stay named chips on the
  same trunk beneath, and a workflow keeps its cells. At the tightest step a chat is one row, its
  subagents marks at the row's end. Cards take the fewest columns that fit, each as wide as it may
  be.
- Only a fleet too big even for one-row cards shrinks the board further, down to avatars and then
  states alone.

A formation with more than fourteen tiles spans two columns where the board has three or more, and
returns to one once it is down to seven, so a formation near the line never flips.

### Holding still

A view kept in sight does not jump:

- Formations keep the order their current work started in. Each keeps the column it first took for
  its whole life; only a change in the number of columns deals them again. A formation that grows
  pushes down only those beneath it in its column, smoothly.
- A change in how work stands changes what a tile shows, never where it is or how big it is.
- Nothing folds while the pointer is on the board; results that came due meanwhile fade out once it
  leaves, and a result kept by the selection fades out once the selection moves on.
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
  board's lower edge without moving anything. The board stays still and says how all work stands;
  the bar is the one place that follows a single chat or subagent live, one step closer than the
  board: what the selection is and how its work stands, its latest words, what it is doing this
  moment, and its actions. See [The selection](#the-selection).
- **Open chat** (Enter or a double-click) opens a lead's chat; in a Project Scene the chat opens in
  the Project's Agent Dock, so the tab stays in place, and anywhere else the window goes to the
  chat. While the chat waits on its person the action reads **Answer in chat**.
- **Open beside chat** (Enter or a double-click) opens a subagent beside its chat, as its row in
  the chat's Subagents tab does.
- **Stop** (S) appears while a subagent is live, its Agent can end it alone and the reader may
  stop its Run. S or Enter confirms and Escape cancels. To stop them all together, use Stop in the chat.
- **Focus** (Z) glides to the selected formation at full detail and fades the rest; a minimap of
  the whole board appears, and a chat that needs its person off screen pins to the nearest edge.
  On the board, pinching, Command or Control with the wheel, or dragging looks closer freely;
  cards already show everything at their size, and Focus from them switches to the board. **Show
  all** (F), Escape or a double-click on empty board returns to the fitted board.
- Arrow keys move the selection: left and right through one formation, up and down between
  formations. A tile's details appear in a card after a short rest when the tile is too small to
  show them.

### The selection

The command bar names the selection: the Agent's mark and model with how many subagents have
reported back for a lead, or the subagent's model and where it sits for a tile, then its title and
how its work stands. Beneath that it says two things, each in the Agent's own terms:

- **Its latest words**, up to two lines: the newest message of its current Run, commentary or
  answer, from its start, as it streams. Until it says anything, a lead shows its card's line. A
  chat waiting on its person shows its request instead, one resting on a Wait how that Wait stood,
  and a queued one its card's line.
- **What it is doing now**, one quieter line: the action under way in the present tense, such as
  `Running pnpm test:load`, or the subagent it waits for, such as `Waiting for Review the
  migration`, with how long it has run.
  Between actions it names the heading of the Agent's latest summarized Thought, else the
  [step](codex-thread-transcript-behavior.md#steps) under way, else `Thinking`; it says `Writing` while a message streams and
  `Waiting for 2 subagents` once the Agent has handed off its turn. Thinking prose never shows.
  When the Agent lists steps, cells lead the line: steps done recede, the step under way
  takes its harness colour and steps still to come show hollow, as a workflow's cells do.

A subagent that has come back shows the words it came back with and how long ago it ended, or
why it failed, in the danger tone. A workflow shows how many of its agents have settled, run and
wait to start. The bar follows its selection every two seconds while the tab shows and the work
goes on, and reads once more when the work ends, so its final words arrive.

## Live updates

While the tab shows, it follows live work. Elapsed times tick every second while a chat or any of
its subagents works; how long ago chats ended refreshes every half minute. A result that comes back
travels its route home to the lead once; a subagent that joins grows out of its rail. Only the lines
carry ambient motion: a tile never animates merely because it runs, since being on the board says
that. Reduced motion keeps the board still. While the tab is hidden it stops following and holds its
lines still, and catches up when it shows again. The glyph alone keeps following while hidden. A
view that cannot hold every live chat says so above the board.
