# Mini Behavior

## Intent

Mini is Nodex's small presence over other apps. It shows how your chats stand without switching
to Nodex, answers in place what a short answer settles, and starts a chat in a few keystrokes.
It reads and acts through the same Member companion contract as the phone, so a chat that needs
you, a Turn that is your move, and what each action does read exactly as they do there.

## On screen

- **Dock.** A small pill: the Nodex mark, then `New chat` and `Dictate` when dictation is
  available. A dot beside the mark tells how your chats stand: pulsing green while work is under
  way, blue when something needs you, amber when something failed, none when all is quiet. While
  anything is your concern, the mark hides or shows the cards; with the cards hidden it carries the
  number of things waiting on you, never what is merely running.
- **Shown or hidden.** Mini starts hidden: only its shortcut opens it. **Show Mini** in the
  account menu at the foot of the rail shows it over other apps, and **Hide Mini** hides it again.
  Settings → General → **Mini** offers the same as `Off`, `When active` (rests on screen only
  while something is your concern) and `Always` (the default once shown); hiding and showing keep
  the last of the two.
- **Cards.** One card per chat or Page Turn that is your concern. A chat you just started from
  Mini comes first until it is under way, so you see it take; then, most urgent first: what needs
  your answer, approval, review or reply; what failed; a chat that finished and you have not seen;
  what is working. Newest first within each. A Page Turn about a chat stands in for that chat's
  own card. Collapsed, the front card shows with the next ones as plates behind it; clicking the
  stack unfolds the list, as a stack of notifications does. Unfolded, `Show less` folds it again
  and `Clear all` dismisses every card but a chat Mini is still starting or could not start.
- **Composer.** Grows from the dock when **Open Mini** (`Shift+Option+Space`) or `New chat` asks
  for it: the Inbox composer with images, dictation and a chip naming where a new chat works.
  Escape, the shortcut again or a click elsewhere give the keyboard back to the app you were in.
- Mini follows the app's appearance, light or dark. Its surfaces are opaque, with a hairline and
  a shadow, so they read over any app.

## Pet

- **Look.** Settings → General → **Look** under Mini chooses what stands at Mini's base: the
  dock, or a Pet. A Pet is a character that shows how your chats stand by how it behaves.
  Nodex ships none. Settings lists Pets to download, each with a still, its size and a credit
  line naming who made the character, where it comes from and the terms it is shared under;
  **Install from a file…** takes a `.nodexpet` file. A Pet can be used, replaced by a newer
  version from the list, or removed. Removing the Pet in use shows the dock until another is
  chosen; choosing **Pet** with none installed also shows the dock.
- **Standing in for the dock.** The Pet stands where the dock sits, in a footprint Main keeps
  inside the work area as it does the dock, and cards, the composer and docked previews grow
  from it exactly as they do from the dock. Clicking her shows or hides the cards, as the Nodex
  mark does, and with the cards hidden she carries the number of things waiting on you. Hovering
  her brings `New chat` and `Dictate` to her side. Dragging her moves Mini, with Option to snap,
  and she dangles from the pointer while carried.
- **How she behaves.** Quiet, she breathes, blinks and follows the pointer anywhere on screen
  with her eyes and head. While work is under way she is busy; when something needs you she
  looks at you expectantly; when something failed she is upset. A chat finishing earns a small
  celebration, once. She never loops a performance to get attention, never speaks for a chat,
  and falls asleep when nothing has happened for a while; moving the pointer near her wakes her.
  Stroking her head, a double click and her tail have their own small reactions.
- **Cost.** She draws at full rate only while something is happening and a fraction of it at
  rest, and the drawing engine loads only for people who chose a Pet. If a Pet cannot be drawn,
  its name stands in its place.
- **Pet files.** A Pet is data, never code: one file holding its drawn layers as images and the
  measurements Nodex's built-in puppet reads. Nodex validates every file before installing or
  drawing it, and downloads are checked against the catalog's SHA-256 before anything is
  written. Installed Pets live in the Profile's `mini-pets` folder.

## Cards

- A card names its chat or Page, its Project, and one line: the question or approval it waits on;
  else what the chat is doing now; else the start of its last reply.
- The front cards follow their chat live. A question whose answer is one of its options, and an
  approval, answer with one press. A Page Turn ready for review offers `Accept`; a question Turn
  offers its options. Anything that needs writing more or seeing more offers `Open in Nodex`.
- Hovering a card offers `Reply` (a follow-up to the chat, waiting behind a Run that is working,
  or a reply to the Turn), `Show preview` or `Hide preview` while its agent has a live preview of
  this computer, `Stop` while its Run works and you may stop it, and `Dismiss`.
  Dismissing a finished chat marks it read, as opening it would. A dismissed card returns when
  its chat or Turn changes again.
- Clicking a card on its own, or one in the unfolded list, opens it in Nodex; its buttons act
  in place either way.

## Starting and saving

- `Enter` starts a chat right away where the chip says: the Project chosen last, or no Project.
  It runs on the Inbox's chat Agent, as a chat started from the phone does. The composer folds
  back into the dock and a card shows the chat starting, then working, in front of the others
  until it settles.
- Mini keeps the message until the Host has the chat, also across Mini closing or Nodex quitting,
  and sends it again as the same chat when it comes back. A start that fails says why on its card
  and offers `Try again` and `Edit`, which puts the message back in the composer, after anything
  typed since, with its Project.
- `Cmd/Ctrl+Enter` saves the message to that place's Inbox instead, as the Inbox composer sends
  it, and Mini says `Saved to Inbox` for a moment, with `Open`. A save that does not go through
  waits under the composer with its reason and `Retry`, as in the Inbox.
- The draft, its images and the chosen Project stay until sent, also when Mini is closed. Until
  Mini has read the Projects, the chip names none and nothing is sent, so a chat never starts
  somewhere other than the chip says.
- `Dictate` on the dock opens the composer and starts recording, as its microphone does.

## Notifications

While Mini rests on screen, a chat card replaces system notifications for that chat finishing,
failing, stopping, or asking for approval or an answer. A Page Turn card replaces the system
notification for its exact Page and Turn episode. Other chats and episodes, including Team Space
Turns, follow the usual [Desktop notification rules](desktop-notification-behavior.md). A passing
notice such as `Saved to Inbox` can keep Mini visible. Request resolution still withdraws any
system notification already shown, and chat snooze notifications follow their usual rules.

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
  Nodex and gives it back to the other app when released, and it stays on
  screen when Nodex is hidden. Global Dictation can use a focused Mini composer.
- The Profile keeps whether Mini is shown (off by default) and how a shown Mini
  rests: **Always** (the default) keeps it on screen, **When active** follows
  the activity reported by the panel. A hidden Mini is on screen only while
  focused. A shown Mini stays on screen while a Nodex window is in front too, so
  the person decides where it sits rather than Nodex moving it away. Opening a
  Page, Inbox, or chat from Mini brings the personal Workbench forward.
- Mini first appears at bottom center. Drag it anywhere in the work area, including onto
  another display. A press that travels less than a few pixels stays a click. Hold Option
  (⌥) on macOS or Alt on Windows when releasing to snap to a corner or the center of the
  top or bottom edge. Cards and the composer grow away from the nearer top or bottom edge
  as Mini moves.
- Nodex remembers the dock's position for each display. If the last display is unavailable,
  Mini uses an available display's saved position or falls back to the last position. The dock
  stays inside the work area when display geometry changes. The pointer reaches the app
  beneath transparent areas outside Mini's content.
- Mini stays outside Window Session restoration. If its renderer stops
  unexpectedly, Main prepares a fresh panel for an enabled Mini.

## Companion session

Mini reads and acts through the same Member companion contract as Nodex Mobile, as the
personal Space's Owner on this desktop. Its companion session follows the panel renderer's
lifetime and never registers for push notifications.

Mini reads Projects with `projects.list` and the chat list and unread state with
`chats.list` and `chats.unread`. It starts chats with `chats.start`, watches them with
`chat.open` and `chat.close`, and uses `chat.send`, `chat.stop`, `chat.respond`, and
`chat.markRead` to act in them. A chat with no Agent selected uses the Inbox's chat Agent
and effort. Images imported into the Library attach by their Library File reference.

Mini reads the Library Inbox window and current Page Turns with `inbox.window` and
`inbox.turns`. It uses `inbox.decide` to accept, start, or reply when the Page Turn is the
person's move.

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
