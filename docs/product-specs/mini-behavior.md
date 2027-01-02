# Mini Behavior

## Intent

Mini is Nodex's small presence over other apps. It shows how your chats stand without switching
to Nodex, answers in place what a short answer settles, and starts a chat in a few keystrokes.
It reads and acts through the same Member companion contract as the phone, so a chat that needs
you, a Turn that is your move, and what each action does read exactly as they do there.

## On screen

- **Dock.** A small pill: the Nodex mark, then `New chat`, `Dictate` when dictation is
  available and, on macOS, `Save window to Inbox`. Pointing at `New chat` or `Save window to Inbox`
  names the shortcut that does the same from any app, while one is assigned and works. A dot beside the mark tells how your chats stand: pulsing green while work
  is under way, blue when something needs you, amber when something failed, none when all is quiet.
  Pressing the mark hides the current cards. With the cards hidden, it counts the reminders you
  can bring back, including finished chats. Press it again to show them. Work under way and
  passing glances never count. With only work under way, the mark toggles the list of chats at work.
- **Shown or hidden.** Mini starts hidden: only its shortcut opens it. **Show Mini** in the
  account menu at the foot of the rail shows it over other apps, and **Hide Mini** hides it again.
  Right-clicking the dock offers the same switch beside `Settings`, which opens Nodex's Settings.
  Settings → General → **Mini** offers the same as `Off`, `When active` (rests on screen only
  while something is your concern) and `Always` (the default once shown); hiding and showing keep
  the last of the two.
- **Cards.** One card per chat or Page Turn that is your concern. What is worth a glance comes
  first, for a moment: a chat you are starting from Mini, and what a working chat said it will do
  (see [Glances](#glances)); then, most urgent first: what needs your answer, approval, review or
  reply; what failed; a chat that finished. Newest first within each. A Page Turn about a chat
  stands in for that chat's own card. Work under way has no card of its own. Collapsed, the front
  card shows with the next ones as plates behind it; clicking the stack unfolds the list, as a
  stack of notifications does, and the list ends with the chats at work, one quiet row each.
  Unfolded, `Show less` folds it again and `Hide all` hides the current cards together. A chat
  Mini is still starting or could not start keeps its message in place.
- **Composer.** Grows from the dock when **Open Mini** (`Shift+Option+Space`) or `New chat` asks
  for it: the Inbox composer with images, dictation, a chip naming where a new chat works and,
  beside the microphone, the model it runs on.
  Escape, the shortcut again or a click elsewhere give the keyboard back to the app you were in,
  and the composer folds back into the dock.
- **Window saves.** Mini tells how [saving a window](inbox-behavior.md#saving-a-window) stands.
  Mini at hand shows the notice beside the dock. Put away, Mini comes on screen with the notice
  alone, without its dock or cards, and leaves with it. `Saved to Inbox` stays for about six
  seconds and what needs explaining for about twelve, longer while the pointer rests on it. A
  window that is not in the Inbox yet stays until it is, or until the person dismisses it.
- **Motion.** Mini moves between these states rather than cutting: the dock and the composer are
  one surface that grows and folds, cards unfold from their stack and fold back behind the front
  one, and cards and notices fade as they come and go. With reduced motion, each state shows at
  once.
- Mini follows the app's appearance, light or dark. Its surfaces, menus included, are opaque, with
  a hairline and a shadow, so they read over any app.

## Cards

- Mini never repeats the chat in front of you. While a focused Nodex window shows a chat, the card
  for it, or for a Page Turn about it, steps aside.
- A blue dot marks a finished chat with an unread reply. Seeing a chat in Nodex or on the phone
  or marking it read clears its reminder until it asks or ends again.
- Hovering shows `Hide and keep unread` at the upper left. Hiding one or all remembers just
  those reminders on this desktop. The chat stays unread and a Turn stays in the Inbox. A new
  request, a later finish in the same chat or a new Turn comes through without reopening the stack.
- A card tells its chat's own conversation. A side chat's reply is told by the side chat's own
  system notification, also while Mini rests, and brings no card for the chat it came from, whose
  own last reply is old. What a side chat asks shows on that chat's card until it is answered.
- A Page Turn is news the same way until you have seen it: by seeing its chat in Nodex, or by
  opening, answering or marking its card read. Its card then stays away until the Turn moves on,
  while the Turn itself stays your move in the Inbox. A Turn without a chat is seen from its card.
- Work under way is not news either, however long it runs: beyond a glance, it is a row in the
  unfolded list, with the chat's title and Project, while the chat works and you are not looking
  at it.
- A card names its chat or Page, its Project, and one line: the question or approval it waits on;
  else, for a glance, what the agent said it will do; else the start of its last reply.
- The front cards follow their chat live. A question whose answer is one of its options, and an
  approval, answer with one press. A Page Turn ready for review offers `Accept`; a question Turn
  offers its options. Anything that needs writing more or seeing more offers `Open in Nodex`.
- A card's actions show over the end of its title's line while the pointer is on it, and a long
  title fades out beneath them. Hovering never rewraps a card's text, changes its height or moves
  an action already showing.
- Hovering a card offers `Reply` (a follow-up to the chat, waiting behind a Run that is working;
  a glance's redirects the Run; or a reply to the Turn), `Show preview` or `Hide preview` while its
  agent has a live preview of this computer, and `Stop` while its Run works and you may stop it.
  Rows for chats at work offer the same actions.
- The checkmark on the right settles a finished or failed chat, or a reply or failed Turn with a
  chat. `Undo` on the brief `Settled` notice reopens the chat and restores its previous unread
  state. Questions, approvals and reviews keep their own actions.
- Right-click a reminder to `Mark as read` without settling it, or to `Snooze` with the times
  configured in Settings. A reminder with a chat also offers `Until I wake it`. Snoozing keeps
  the unread state and lets the reminder return when it wakes.
- Clicking a card on its own, or a card or row in the unfolded list, opens it in Nodex; its
  buttons act in place either way.

## Glances

A glance is a moment to see how a chat means to go about your request, and to catch a
misunderstanding before the agent acts on it, without having to keep watching it.

- While Mini stands in for a chat (see [Notifications](#notifications)), the chat's
  [Readback](desktop-notification-behavior.md#readback) shows on Mini as the chat's card instead
  of in a Nodex window: the agent's opening statement for a Run you started, as plain text over at
  most four lines.
- A glance stays for five seconds regardless of the statement's length, then the chat waits in
  the list until it has news. Only the front card of a visible, folded stack counts down.
  Pointing at the cards or replying pauses the clock. At least two seconds remain when it resumes.
- A chat you start from Mini shows `Starting chat…`, then a `Working…` glance for up to five
  seconds. The agent's opening statement gets its own five seconds when it arrives.
- `Stop` stops exactly the Run that spoke, and `Reply` redirects it now, as a Readback's do.
  A sent reply, opening the chat or `Hide` lets the glance go. When the Run ends, the card
  becomes how it ended, in place; seeing the chat, archiving it, or turning Readback off takes the
  glance back.

## Starting and saving

- `Enter` starts a chat right away where the chip says: the Project chosen last, or no Project,
  in the Project's checkout or, with `Use a worktree` on in that chip's menu, a new worktree; Mini
  keeps the switch as last set for every Project that can use one, and the chip carries its
  glyph while it is on. The chat runs on the model beside the microphone: `Default`, the
  Inbox's chat Agent as a chat started from the phone runs on, or a model chosen for this
  message, at its effort and the model's own speed. A choice belongs to the message, as in the
  Inbox composer: the next one starts from `Default` again, and `Set as Inbox default` keeps
  it. The message travels from the composer into its chat's card as the composer folds back into
  the dock; the card shows the chat starting, then working, in front of the others for a
  [glance](#glances).
- Mini keeps the message until the Host has the chat, also across Mini closing or Nodex quitting,
  and sends it again as the same chat when it comes back. A start that fails says why on its card
  and offers `Try again` and `Edit`, which puts the message back in the composer, after anything
  typed since, with its Project and model. `Discard` drops that unsent message.
- `Cmd/Ctrl+Enter` saves the message to that place's Inbox instead, as the Inbox composer sends
  it, with any model chosen for it as what does its work, and Mini says `Saved to Inbox` for a
  moment, with `Open`. The composer stays open with the keyboard, so several messages can go to
  the Inbox one after another. A save that does not go through waits under the composer with its
  reason and `Retry`, as in the Inbox.
- The draft, its images, its model and the chosen Project stay until sent, also when Mini is
  closed. Until Mini has read the Projects, the chip names none and nothing is sent, so a chat
  never starts somewhere other than the chip says.
- `Dictate` on the dock opens the composer and starts recording, as its microphone does.

## Notifications

While Mini rests, it stands in for the chats it lists: it tells their news with a card instead
of a system notification, and shows their Readbacks as [glances](#glances) instead of in a Nodex
window. That covers any chat it lists finishing, failing, stopping, or asking for approval or an
answer, also one whose card has stepped aside for now, since that news brings the card back. A
Page Turn card replaces the system notification for its exact Page and Turn episode. Mini rests
on screen with `Always`; with `When active` it stands in off screen too, since what it covers is
what brings it on screen. A card, a count of hidden reminders, a passing notice such as
`Saved to Inbox`, or the list while you have it open keeps it there. Work under way alone never does. A focused Mini, one shown
only by its shortcut, and a locked screen leave the usual rules in place. Cards follow the same
presence as those notifications: a chat in front of you has neither, and seeing a chat retires
its card as it withdraws its notifications. A notice about a window save changes none of this. Other chats and episodes, including Team Space Turns,
follow the usual [Desktop notification rules](desktop-notification-behavior.md). Request
resolution still withdraws any system notification already shown, and chat snooze notifications
follow their usual rules.

## Panel presence

- On macOS and Windows, Mini is a floating panel in the personal Space. With Mini off,
  Nodex first creates the panel when you ask for it. When Mini is enabled,
  Nodex prepares its panel at launch.
  **Open Mini** defaults to `Shift+Option+Space` on macOS and `Shift+Alt+Space`
  on Windows, from any app and from Nodex itself. Change or clear the shortcut in **Settings → Keyboard shortcuts**. The chord
  requires Command/Control or Alt and an ordinary key, must differ from global
  Dictation, and can be held by only one Nodex instance.
- Mini can be hidden, resting without the keyboard, or focused for typing.
  The shortcut toggles keyboard focus. Releasing the keyboard or clicking out
  returns Mini to its resting visibility. A native picker keeps Mini focused
  when the picker closes. On macOS, clicking Mini never activates Nodex or
  brings a Workbench window forward; Mini takes the keyboard without activating
  Nodex and gives it back to the other app when released, staying where it is
  on screen, and it stays on screen when Nodex is hidden. Global Dictation can
  use a focused Mini composer.
- The Profile keeps whether Mini is shown (off by default) and how a shown Mini
  rests: **Always** (the default) keeps it on screen, **When active** follows
  the activity reported by the panel. A hidden Mini is on screen only while
  focused. A shown Mini stays on screen while a Nodex window is in front too, so
  the person decides where it sits rather than Nodex moving it away. Opening a
  Page, Inbox, or chat from Mini brings the personal Workbench forward.
- Mini first appears at bottom center. Drag it anywhere in the work area, including onto
  another display. A press that travels less than a few pixels stays a click, and a press in a
  text field or an open menu or popup, such as on the model menu's effort slider, never moves
  Mini. Hold Option
  (⌥) on macOS or Alt on Windows when releasing to snap to a corner or the center of the
  top or bottom edge. Cards and the composer grow away from the nearer top or bottom edge
  as Mini moves.
- Nodex remembers the dock's position for each display. If the last display is unavailable,
  Mini uses an available display's saved position or falls back to the last position. The dock
  stays inside the work area when display geometry changes. The pointer reaches the app
  beneath transparent areas outside Mini's content and its open menus and popups.
- Mini stays outside Window Session restoration. If its renderer stops
  unexpectedly, Main prepares a fresh panel for an enabled Mini.

## Companion session

Mini reads and acts through the same Member companion contract as Nodex Mobile, as the
personal Space's Owner on this desktop. Its companion session follows the panel renderer's
lifetime and never registers for push notifications.

Mini reads Projects with `projects.list` and the chat list and unread state with
`chats.list` and `chats.unread`. It starts chats with `chats.start`, watches them with
`chat.open` and `chat.close`, and uses `chat.send`, `chat.stop`, `chat.respond`, `chat.markRead`,
`chat.setSettled` and `chat.snooze` to act in them. A chat with no Agent selected uses the Inbox's chat Agent
and effort. Images imported into the Library attach by their Library File reference. The
composer reads the desktop's Agent catalog for the models its chip offers, and may make one the
Inbox's chat Agent. Beyond that, Mini changes only whether it is shown, from its dock's menu.

Mini reads the Library Inbox window and current Page Turns with `inbox.window` and
`inbox.turns`. It uses `inbox.decide` to accept, start, reply, settle or snooze the displayed
Turn episode when it is the person's move.

## Live previews

When an agent uses this computer (Computer Use, Browser Use), its live preview shows in the
chat's Nodex window, as before. On macOS, **Send to Mini** on the preview shows Mini and docks
the previews of every chat in one stack beside Mini's content, level with its dock or composer:
to the right, or to the left when Mini sits at the right of the screen. The previews stay where
the person put them when another app comes forward. Dragging or snapping Mini moves the stack
with it. While previews are docked, Mini stays on screen even while **When active** would otherwise
hide it. **Return Picture-in-Picture to Nodex**, **Hide
Mini**, or setting Mini to **Off** moves the stack back to a Nodex window. A chat card's
`Hide preview` and `Show preview` set that chat's preview as its own preview controls do.
