# Keyboard Shortcuts

All keyboard shortcuts in Nodex. Platform modifier: **⌘ (Cmd)** on Mac, **Ctrl** on Windows/Linux.

## Editable Command Shortcuts

Settings -> Keyboard shortcuts edits the command-keymap registry used by the workbench shortcut hook, Page editor chat actions, command-palette labels, shell panel actions, and desktop application-menu accelerators. User overrides persist in `~/.nodex/config.toml` under `[server.command_keybindings]`: a missing command id uses defaults, an empty array means explicitly unassigned, and an array of strings is the custom accelerator list.

The editable settings tab covers Nodex-supported command ids only. Page editor `Send to chat` (`pageEditorSendToChat`) is an editable command that runs only inside the Page editor. `Annotate` (`toggleBrowserAnnotation`) is one command for Page selections and Browser pages. Their menus and tooltips show the current platform binding. Editor-native formatting, block activation, and text input behavior remain owned by the editor surface and are documented separately below.

## Open Mini

**Shift+Alt+Space** (Shift+Option+Space on macOS) opens Mini over the current app on macOS and Windows. Edit or unassign the shortcut in **Settings → Keyboard shortcuts**. Mini uses a distinct chord from global dictation. See [Mini](product-specs/mini-behavior.md).

## Save Window to Inbox

**Shift+Option+S** saves the window in front of you, its picture and text, as an Inbox message, from any app on macOS. Edit or unassign it in **Settings → Keyboard shortcuts**; while it is assigned, no app receives the chord, so reassign it if your keyboard layout types a character with it. See [Saving a window](product-specs/inbox-behavior.md#saving-a-window).

## Focus and Typing

Chat, navigation, and panel modifier shortcuts work while focus is in the chat
or Inbox composer, a Page, or an ordinary field. Dialogs, menus, popovers, the
command palette, and Terminals keep their own keys. Workbench Find, Back and
Forward, Settings, the sidebar toggle, and the command-palette launchers also
work from local surfaces. The Terminal toggle works from inside the Terminal.

Focused controls get the first chance to handle a key, and keep only the keys they use. A
focused button keeps Return and Space. A Canvas keeps its drawing keys, so there `⌘/Ctrl+F`
searches the Canvas and `⌘/Ctrl+Shift+E` exports an image; `⌘/Ctrl+[` and `⌘/Ctrl+]` reorder
the selected shapes and `⌘/Ctrl+K` edits the link of a single one. Every other
shortcut works there as it does elsewhere. Workbench shortcuts skip
handled events, composition, and auto-repeat. Text input keeps AltGr and
text-producing Option shortcuts. On Linux, `Ctrl+Shift+U` stays with Unicode
entry while typing. A Page keeps the chords listed under
[Text Formatting](#text-formatting) and [Block Formatting](#block-formatting), plus
`⌘/Ctrl+Shift+E` for inline equations. Each means that exact chord, so the same letter
with Shift or Option still runs its workbench shortcut while the cursor is in a Page. A
message editor keeps the text formats listed under [Message Editor](#message-editor) the
same way.

A shortcut names the letter a key types, so on Dvorak or AZERTY it follows the layout.
On a layout that types another script, such as Cyrillic, Greek or Bopomofo, it follows
the key's place on a US keyboard.

`⌘/Ctrl+Shift+S` toggles the sidebar wherever the cursor is, Pages and Canvases
included. `⌘/Ctrl+B` does the same outside Pages and messages, and in one while
the cursor sits at the very start of the title, body or message with nothing
selected, where Bold has nothing to act on, so an empty composer still toggles
the sidebar. In a Terminal, both work on macOS; on Windows and Linux `Ctrl+B`
belongs to the program running there.

A web page in a Browser tab, an HTML file, a visualization and an app card get
every shortcut first, in whichever of their frames has the keyboard. One that the
page has no use for does what it does elsewhere, as if pressed where the page
shows. A Browser tab keeps a few shortcuts from its page, so that no page can take
them over: new chat and new window, the address, opening and closing tabs, the
panels, full view, and Back and Forward, which there move through the page's own
history. Keys that write stay with the page: those without `⌘`, `Ctrl` or `Alt`,
and on a Mac those that Option writes a character with. On macOS, the system keeps
`⌘⇧/` for its Help menu while such a page has the keyboard.

Bare bindings, Board commands, and sequences such as `G` then `P` require
workbench focus outside editors, fields, and local surfaces. Two-chord
sequences have a 900 ms continuation window. The first chord is consumed when
an available command owns the prefix. A mismatch is tried as a fresh shortcut.

## App-Wide

`⌘/Ctrl+O` opens a local folder as a Project and focuses its new-chat composer. An existing active Project for that folder is reused; canceling the folder picker leaves navigation unchanged.

| Shortcut                      | Action                           | Notes                                                                                                                                                                                                                           |
| ----------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `⌘/Ctrl+Alt+1`–`9`            | Jump to project by index         | Jumps to the first nine Projects in sidebar order                                                                                                                                                                               |
| `⌘/Ctrl+Shift+P`              | Search commands                  | Opens the global command palette in root command mode                                                                                                                                                                           |
| `⌘/Ctrl+K`                    | Search commands and chats        | Opens the command palette in root mode. In a focused Terminal this chord clears the Terminal                                                                                                                                    |
| `⌘/Ctrl+P`                    | Search Pages                     | Opens the global palette in Page-search mode                                                                                                                                                                                    |
| `C` / `⌘/Ctrl+Shift+C`        | Capture to Inbox                 | Writes to the Inbox where you are. Selected text on the workbench starts the message, and the modifier chord can capture selected Page text                                                                                     |
| `/`                           | Search                           | Opens the command palette                                                                                                                                                                                                       |
| `?` / `⌘/Ctrl+Shift+/`        | Keyboard shortcuts               | Opens the searchable contextual shortcut reference; its Customize action opens Settings                                                                                                                                         |
| `G` then `P`                  | Go to Space                      | Opens Space for Pages, Databases, and Canvases                                                                                                                                                                                  |
| `G` then `E`                  | Go to Settled                    | Opens the Settled page for the sidebar's Project, or every Project                                                                                                                                                              |
| `G` then `S`                  | Go to Settings                   | Opens Settings                                                                                                                                                                                                                  |
| `O` then `P`                  | Open Page                        | Opens Page search in the command palette                                                                                                                                                                                        |
| `O` then `T`                  | Open chat                        | Opens chat search in the command palette                                                                                                                                                                                        |
| `⌘/Ctrl+Alt+O`                | Latest notification action       | Runs the newest still-visible toast action and dismisses it when the action succeeds                                                                                                                                            |
| `⌘/Ctrl+[`                    | Back                             | Restores the previous shell-owned Project, Session, or Library target and its local presentation                                                                                                                                |
| `⌘/Ctrl+]`                    | Forward                          | Restores the next shell-owned Project, Session, or Library target and its local presentation                                                                                                                                    |
| `⌘/Ctrl+Shift+A`              | Archive chat                     | Archives the active project or projectless session                                                                                                                                                                              |
| Unassigned                    | Copy as Markdown                 | Copies the complete active chat when assigned                                                                                                                                                                                   |
| `⌘/Ctrl+Shift+D`              | Open Inbox                       | Shows the Inbox where you are and focuses its composer: a Project's Inbox Home in that Project or one of its chats, otherwise the Library Inbox; also available as `Open Inbox` in the command palette                          |
| `⌘/Ctrl+N` / `⌘/Ctrl+Shift+O` | New chat                         | Starts a new chat in the active Project and focuses its composer; pressed again there, chooses its Project                                                                                                                      |
| `⌘/Ctrl+Alt+Shift+O`          | Choose project for new chat      | Opens the Project picker of the unstarted chat on screen, or of a new chat when there is none                                                                                                                                   |
| `⌘/Ctrl+Alt+S`                | Open side chat                   | Opens a side chat for the active attached thread                                                                                                                                                                                |
| Unassigned                    | Open in new window               | Editable command; opens the active session in a new window once assigned                                                                                                                                                        |
| Unassigned                    | Show chat in sidebar             | Brings the active chat's row into view in Home's sidebar, opening the sidebar if it is collapsed                                                                                                                                |
| `⌘/Ctrl+Alt+N`                | New quick chat                   | Starts a new chat in the active Project and focuses its composer                                                                                                                                                                |
| `⌘/Ctrl+Alt+P`                | Toggle pin                       | Pins or unpins the active session                                                                                                                                                                                               |
| `⌘/Ctrl+Shift+U`              | Toggle unread                    | Marks the active chat unread to come back to it, or read; the dot stays until new activity or direct interaction with its transcript                                                                                            |
| `⌘/Ctrl+Alt+E`                | Settle chat                      | Settles the active chat and opens the chat that takes its place, or reopens a settled chat                                                                                                                                      |
| `⌘/Ctrl+Alt+Z`                | Snooze chat                      | Lists the snooze options for the active chat in the command palette, and reads a time typed there                                                                                                                               |
| `⌘/Ctrl+Shift+S` / `⌘/Ctrl+B` | Toggle sidebar                   | Shows or hides the sidebar, which returns to where it was last scrolled. Pages and messages keep `⌘/Ctrl+B` for Bold; see [Focus and Typing](#focus-and-typing)                                                                 |
| `⌘/Ctrl+Alt+↓`                | Next chat                        | Opens the next chat in the sidebar's order, wrapping to the top                                                                                                                                                                 |
| `⌘/Ctrl+Alt+↑`                | Previous chat                    | Opens the previous chat in the sidebar's order, wrapping to the bottom                                                                                                                                                          |
| `⌘/Ctrl+Alt+A`                | Next chat needing you            | Opens the next chat that is waiting on you or unread                                                                                                                                                                            |
| `⌘/Ctrl+Alt+U`                | Toggle Attention view            | Switches the sidebar between Attention view, which lists open chats by whose move they are, and grouping them by Project                                                                                                        |
| `⌘/Ctrl+Alt+K`                | Choose projects                  | Opens the list of places Home can show: every Project, recent solos, and the chats without a Project                                                                                                                            |
| `⌘/Ctrl+Alt+0`                | Show all projects or your choice | Switches Home between every place and the solos and mutes the window had last                                                                                                                                                   |
| `⌘/Ctrl+Alt+R`                | Rename chat                      | Opens `Rename chat` for the active session                                                                                                                                                                                      |
| `⌘/Ctrl+R`                    | Reload                           | Loads the Browser page or HTML file again that shows where the keyboard is, also from its tab or address field. Anywhere else it reloads the window                                                                             |
| `⌘/Ctrl+Shift+R`              | Force Reload                     | Reloads the same without using what is cached                                                                                                                                                                                   |
| `MouseBack`                   | Back                             | Desktop mouse back button; routes to the same app-window workbench history command                                                                                                                                              |
| `MouseForward`                | Forward                          | Desktop mouse forward button; routes to the same app-window workbench history command                                                                                                                                           |
| `⌘/Ctrl+,`                    | Toggle settings route            | Opens/closes the full-window settings route shell                                                                                                                                                                               |
| `⌘/Ctrl+Shift+N`              | Open new app window              | Electron desktop only; restores the most recently closed Window Session, otherwise clones the active window                                                                                                                     |
| `⌘/Ctrl+Shift+W`              | Close app window                 | Electron desktop only; kept distinct from `⌘/Ctrl+W` close-panel-tab                                                                                                                                                            |
| `⌘/Ctrl+F`                    | Content search                   | Opens Workbench Find for the focused Page editor, chat, review diff, or Browser. Repeating it in the Find input cycles the available domains; each retains its query. Database task search remains a Database-view-local action |
| `⌘/Ctrl+L`                    | Focus browser address bar        | Focuses and selects the address in the focused or active Browser tab                                                                                                                                                            |

Find uses one bar for Pages, chats, diffs and the Browser. `Enter` / `Shift+Enter` in the bar and `⌘/Ctrl+G` / `⌘/Ctrl+Shift+G` in the workbench advance to the next / previous match. While Find is open, previous-match takes precedence over `Ctrl+Shift+G` Review on Windows/Linux. Search chats remains a configurable command, the Chats palette scope, and `O` then `T`, with no default modifier shortcut.

## Sidebar Sections

| Shortcut                           | Action                      | Notes                                                                                                                                                                                                    |
| ---------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Alt+↑` / `Alt+↓`                  | Move focused custom Section | Works from the Section heading and persists the complete custom Section order.                                                                                                                           |
| `Space` / `Enter`, then arrow keys | Reorder a custom Section    | Starts keyboard drag from the focused Section heading; `Escape` cancels and `Space` / `Enter` drops.                                                                                                     |
| `Space` / `Enter`, then arrow keys | Move a Project or chat      | Uses the same sidebar drag model as pointer input. Project ownership is unchanged when moving into a custom Section; moving a chat to a Project keeps the existing ownership-move confirmation boundary. |

## Aerial View

These keys work while the Aerial view board has focus. See [Aerial view](product-specs/aerial-view-behavior.md#acting-from-it).

| Shortcut                | Action                   | Notes                                                                                    |
| ----------------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `Space`                 | Next chat that needs you | Selects the next chat waiting on its person, in board order                              |
| `Enter`                 | Open the selection       | Opens a chat (in a Project's Agent Dock), or a subagent beside its chat; confirms a Stop |
| `Z`                     | Focus                    | Glides to the selected formation at full detail; again to return                         |
| `F`                     | Show all                 | Returns to the fitted board                                                              |
| `S`                     | Stop                     | Stops the selected live subagent; asks once more first                                   |
| `Escape`                | Back                     | Cancels a pending Stop, then leaves Focus, then clears the selection                     |
| Arrow keys              | Move the selection       | Left and right within a formation, up and down between formations                        |
| `⌘/Ctrl` + wheel, pinch | Look closer              | Zooms around the pointer; dragging pans while looking closer                             |

## Panel Shortcuts

| Shortcut              | Action             | Notes                                                                                                                                                                                         |
| --------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `⌘/Ctrl+J`, `Ctrl+\`` | Toggle terminal    | Goes to the active Scene's Terminal, opening one when it has none. From inside the Terminal, goes back to what was there before it. Works from editable surfaces, Terminals and Browser pages |
| `⌘/Ctrl+Shift+F`      | Toggle full view   | Expands the Session content panel to fill the window, or returns to split view; works from editable surfaces and desktop Browser tabs                                                         |
| `⌘/Ctrl+Shift+E`      | Files              | Opens a Files tab in the active Scene                                                                                                                                                         |
| `Alt+⌘/Ctrl+S`        | Side chat          | Starts a side chat in the active panel target                                                                                                                                                 |
| `⌘/Ctrl+T`            | Browser            | Opens a durable New tab in a Session or Project Scene. From the address field or a focused Browser page, opens a New tab in that Browser group                                                |
| `Ctrl+Shift+G`        | Review             | Opens or focuses the singleton Review tab                                                                                                                                                     |
| `⌘/Ctrl+Alt+B`        | Toggle side panel  | Shows or hides the chat’s content panel. Works from editable surfaces and Browser pages; on Linux, a Terminal passes it to the running program                                                |
| `⌘/Ctrl+Shift+[`      | Previous panel tab | Uses the focused panel tab group in the active Session, Project, Inbox, or Library Scene; wraps within the same split group                                                                   |
| `⌘/Ctrl+Shift+]`      | Next panel tab     | Uses the focused panel tab group in the active Session, Project, Inbox, or Library Scene; wraps within the same split group                                                                   |
| `⌘/Ctrl+W`            | Close panel tab    | Closes the active closable tab in the focused panel tab group, then reveals that leaf's most recently active remaining tab                                                                    |

Panel tools use the same availability rules as the menus and command palette.
A projectless Session can open Browser, Terminal, and Files, and gains Side chat
once it has an attached chat. Close and cycle remain available from a panel
Page editor and the Browser address field. They act within the focused group.
After closing, the group reveals its most recently active remaining tab, or the
nearest neighbor when there is no selection history.

## Database View and Page Actions

These actions require the current Workbench tab to present a Database View. Board and List share one active Page and selection, so switching layout does not discard either state. Pointer activation or keyboard navigation establishes the active Page; hover remains transient visual feedback and never changes selection. List rows additionally use `ArrowUp`/`ArrowDown`, `Home`/`End`, `Space`, and `Enter` directly on the roving row focus target. When the active Page belongs to a multi-selection, move actions apply to that selection in visible order. Manual placement commands are accepted only when the effective View can compile the requested move atomically; sorted or read-only arrangements leave the key available to the local surface.

| Shortcut                      | Action                          | Notes                                                                                                 |
| ----------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `J` / `K` or `↓` / `↑`        | Highlight next / previous Page  | Uses visible column-major order and updates an open Peek                                              |
| `←` / `→`                     | Highlight adjacent Board column | Preserves the nearest visible row and skips empty columns                                             |
| Tap `Space`                   | Toggle Peek                     | Opens or closes the highlighted Page preview                                                          |
| Hold `Space`                  | Momentary Peek                  | Opens while held and closes on release; the threshold is 220 ms                                       |
| `Enter`                       | Open Page                       | Opens a durable Page Stage                                                                            |
| `X`                           | Toggle selection                | Adds or removes the highlighted Page from the selection                                               |
| `Space` in List               | Toggle selection                | Toggles the Page at the List roving focus target                                                      |
| `Shift+↑` / `Shift+↓` in List | Extend selection                | Extends the contiguous occurrence range from the selection anchor                                     |
| `⌘/Ctrl+A` in List            | Select all matching Pages       | Keeps a sparse all-matching selection and loads remaining Core windows before enabling bulk drag/move |
| `Escape`                      | Clear selection / close Peek    | Clears selection first, then closes the Page preview                                                  |
| `T` in List                   | Collapse or expand              | Toggles the active Page's containing group                                                            |
| `Alt+T` in List               | Collapse or expand all          | Toggles all currently available group boundaries                                                      |
| `S`                           | Set status                      | Opens the canonical status menu; moving multiple selected Pages is atomic                             |
| `P`                           | Set priority                    | Opens the canonical priority menu                                                                     |
| `Shift+E`                     | Set estimate                    | Opens the canonical estimate menu                                                                     |
| `L`                           | Set tags                        | Opens the canonical multi-select tag menu                                                             |
| `Alt+↑` / `Alt+↓`             | Move Page(s)                    | Moves by one visible position when the View permits manual placement                                  |
| `Alt+Shift+↑` / `Alt+Shift+↓` | Move to top / bottom            | Uses the same optimistic receipt-backed mutation path as drag-and-drop                                |
| `Alt+←` / `Alt+→`             | Move across columns             | Preserves the nearest visible row in the destination column                                           |
| `W` then `O`                  | Work on Page                    | Starts a new chat with the highlighted Page as context                                                |

### Browser

| Shortcut                                                 | Action                      | Notes                                                                                                                                                             |
| -------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `⌘/Ctrl+L`                                               | Focus address               | Selects the complete address of the focused Browser tab, including from its page                                                                                  |
| `⌘/Ctrl+Shift+.`                                         | Toggle annotations          | Rebindable; applies to the active Browser tab, including page focus. In a Page editor it annotates the selection                                                  |
| `Enter` / `⌘/Ctrl+Enter`                                 | Save / send annotation      | In the annotation editor. `Shift+Enter` adds a line                                                                                                               |
| Hold `Space`                                             | Suspend annotations         | Restores page interaction while held in the Browser or its annotation editor. Text inputs and focused overlays keep their keys.                                   |
| `⌘/Ctrl+F`                                               | Open Browser find           | Opens Workbench Find for the Browser. A focused web page can handle the chord first.                                                                              |
| `Enter` / `Shift+Enter` or `⌘/Ctrl+G` / `⌘/Ctrl+Shift+G` | Next / previous match       | Enter works in Find. A focused web page can handle the modifier chords first.                                                                                     |
| `Escape`                                                 | Close or revert             | The focused overlay, Find, or address field handles Escape first. In the Browser or its annotation editor, Escape cancels the selection or exits annotation mode. |
| `MouseBack` / `MouseForward`                             | Browser page back / forward | Mouse buttons pressed inside the remote page navigate that Browser tab; these are distinct from app-window mouse Back/Forward outside the guest                   |

**Zoom In** (`⌘/Ctrl` with `+` or `=`), **Zoom Out** (`⌘/Ctrl+-`) and **Actual Size**
(`⌘/Ctrl+0`) in the **View** menu zoom the focused web page along the steps of Browser
options, from 25% through 500%. With focus anywhere else they zoom the app, which leaves
web pages as they are. The number pad works too.

Print, screenshot, device emulation, Profile data clearing, downloads, and
annotation actions use the Browser toolbar/menu unless a separately listed app
command owns an accelerator.

### Workbench Panel Borders

| Shortcut         | Action                         | Scope                                                                                                           |
| ---------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `←` / `→`        | Resize focused panel separator | Legacy stage border handlers; project-session outer panes and split-group sashes are pointer-driven             |
| `⌘/Ctrl+Z`       | Undo local edit                | The focused surface's chronological local text and structural edits; remote and other-window edits are excluded |
| `⌘/Ctrl+Shift+Z` | Redo local edit                | The focused surface's chronological local text and structural edits                                             |
| `Ctrl+Y`         | Redo local edit                | Windows convention inside a focused collaborative editor                                                        |

## Threads Composer

| Shortcut             | Action                                      | Notes                                                                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Tab`, `→`, `Enter`  | Accept a visible prediction                 | Fills the draft and leaves it editable                                                                                                                                                                                                                                                         |
| `Escape`             | Dismiss a visible prediction                | Keeps focus and hides the suggestion for this turn                                                                                                                                                                                                                                             |
| `Enter`              | Primary submit                              | Default thread composer submit; in `Cmd/Ctrl+Enter to send long prompts` mode, multiline drafts use `Enter` for newline instead                                                                                                                                                                |
| `Shift+Enter`        | Start a new line, item or line of code      | On an empty item, leaves the list                                                                                                                                                                                                                                                              |
| `⌘/Ctrl+Enter`       | Save to Inbox                               | New Chat only. Keeps the chat open for another draft.                                                                                                                                                                                                                                          |
| `⌘/Ctrl+Shift+Enter` | Send a long prompt                          | New Chat only, for multiline drafts when `Cmd/Ctrl+Enter to send long prompts` is enabled.                                                                                                                                                                                                     |
| `⌘/Ctrl+Enter`       | Alternate follow-up submit                  | While a reply is running in default Enter mode, queues the draft. With **Queue follow-ups** enabled, it steers drafts that can join that reply. Drafts requiring their own Turn offer Queue as the primary action.                                                                             |
| `⌘/Ctrl+Enter`       | Modify current block                        | Toggles the current checkbox, native toggle/toggle heading, or Page/Page-reference disclosure; opens an image preview. A Page reference toggles in place even while its live title is focused; its independently owned body keeps the shortcut for its own editor. Ordinary text is unhandled. |
| `⌘/Ctrl+Shift+Enter` | Alternate queue/steer submit                | Running-thread composer only, when `Cmd/Ctrl+Enter to send long prompts` is enabled                                                                                                                                                                                                            |
| `Shift+Tab`          | Toggle Plan mode                            | Thread composer only when the prompt editor is focused, the caret is outside lists and code, Plan mode is available, and slash/mention menus are not handling the key                                                                                                                          |
| `Ctrl+Shift+M`       | Select model                                | Opens the model, effort, and speed picker for the active normal composer or `Implement this plan?` request; uses literal Control on macOS                                                                                                                                                      |
| `↑`                  | Recall queued follow-up or prompt history   | Thread composer only when the cursor is at the end and no modifier is pressed. Empty drafts first edit the latest visible queued follow-up; otherwise the empty composer recalls the newest persisted prompt history entry.                                                                    |
| `↓`                  | Walk prompt history forward or clear recall | Thread composer only when traversing recalled history. It walks toward newer entries; pressing from the newest recalled entry clears the composer and exits traversal.                                                                                                                         |
| `Escape`             | Leave the composer                          | When the docked composer is empty and no suggestion, popover, or dictation owns Escape, focus moves to the Conversation so scrolling and single-key shortcuts are available. An expanded floating composer collapses instead.                                                                  |
| `Ctrl+M`             | Hold to dictate                             | Electron only. Hold from the composer or with no editor focused. Releasing either key stops recording and inserts the transcript. The dictation button also starts recording. The active footer offers `Stop dictation` and `Transcribe and send`.                                             |

### Message Editor

These work wherever a message is written: a chat, the Inbox, and the editors of a sent message or
a waiting Inbox message. Editing a sent user message uses the Composer's Enter preference.

| Shortcut            | Action                         | Notes                                                                                   |
| ------------------- | ------------------------------ | --------------------------------------------------------------------------------------- |
| `⌘/Ctrl+B`          | Bold                           | Toggles the sidebar instead while the cursor is at the very start with nothing selected |
| `⌘/Ctrl+I`          | Italic                         |                                                                                         |
| `⌘/Ctrl+Shift+X`    | Strikethrough                  |                                                                                         |
| `⌘/Ctrl+E`          | Inline code                    |                                                                                         |
| `⌘/Ctrl+Shift+7`    | Numbered list                  | Also takes selected lines out of one                                                    |
| `⌘/Ctrl+Shift+8`    | Bulleted list                  | Also takes selected lines out of one                                                    |
| `⌘/Ctrl+Shift+9`    | Task list                      | Also takes selected lines out of one                                                    |
| `Tab` / `Shift+Tab` | Indent or outdent              | In a list or in code                                                                    |
| `Backspace`         | Take the line out of its Block | At the start of an item, a quote or a code block                                        |
| `⌘/Ctrl+Z`          | Undo                           | Right after a conversion, brings back the typed characters                              |

| Shortcut       | Action               | Notes                                                                                                                                                                                                                                                                                          |
| -------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Enter`        | Send edit            | In `Cmd/Ctrl+Enter to send long prompts` mode, multiline drafts use `Enter` for newline                                                                                                                                                                                                        |
| `⌘/Ctrl+Enter` | Modify current block | Toggles the current checkbox, native toggle/toggle heading, or Page/Page-reference disclosure; opens an image preview. A Page reference toggles in place even while its live title is focused; its independently owned body keeps the shortcut for its own editor. Ordinary text is unhandled. |
| `Shift+Enter`  | Insert newline       |                                                                                                                                                                                                                                                                                                |
| `Escape`       | Cancel edit          | Closes the editor without sending and discards its draft                                                                                                                                                                                                                                       |

### macOS Global Dictation

| Shortcut            | Action                        | Notes                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dictation shortcut  | Hold or double-tap in any app | Hold for 250 ms to record until key or required-modifier release. A short tap followed by a second press within 400 ms starts hands-free recording; a later press stops it. Supported bare modifiers, including Fn, require Input Monitoring. An eligible focused Composer records in-app; otherwise the compact global bar appears. |
| Single-tap shortcut | Start or finish dictation     | First press starts and the next press stops; key auto-repeat never starts another session. Uses a different key from the primary shortcut. Accessibility is required only to paste outside Nodex.                                                                                                                                    |

Configure the Dictation shortcut directly in Settings → Voice and the optional Single-tap shortcut inside Advanced; the full Settings → Keyboard shortcuts page edits the same bindings and also owns the Composer hold shortcut. Both surfaces use one chord recorder: modifier keydown remains pending for combinations such as `Ctrl+Y`, while supported modifier-only global bindings commit on matching keyup. Ordinary global chords must include Cmd/Ctrl or Alt plus exactly one supported non-modifier key; Shift alone does not satisfy that requirement. Capture uses the current keyboard layout and physical `KeyboardEvent.code`, so Option-produced characters such as `¥` are stored and displayed as their logical shortcut key and compile to the matching macOS key code. Fn is observed through a dedicated Fn-only native capture path and cannot cause Control or another modifier to commit early. Voice also owns microphone, Input Monitoring, and Accessibility controls.

### Request Input Cards

| Shortcut          | Action                             | Notes                                                                                                              |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `1`–`9`           | Activate numbered choice           | Advances to the next question or submits the final question; the free-form row follows the numbered preset options |
| `Enter` / `Space` | Activate selected choice           | The initially selected choice is not submitted until one of these deliberate activations                           |
| `←` / `→`         | Previous / next question           | Multi-question request-input cards only; preserves the equivalent answer-control focus                             |
| `↑` / `↓`         | Previous / next answer             | Moves through preset choices; the lower boundary can enter the free-form answer                                    |
| `Enter`           | Advance or submit free-form answer | Ignored while an IME composition is active                                                                         |
| `Shift+Enter`     | Insert newline                     | Free-form textarea only                                                                                            |
| `Escape`          | Dismiss request                    | Uses the request family’s dismiss semantics                                                                        |

## Page Editor (BlockNote)

### Find & Replace

| Shortcut         | Action                                                                     |
| ---------------- | -------------------------------------------------------------------------- |
| `⌘/Ctrl+F`       | Open Workbench Find for the focused editor; seed from selected editor text |
| `⌘/Ctrl+G`       | Next match                                                                 |
| `⌘/Ctrl+Shift+G` | Previous match                                                             |
| `Enter`          | Next match (in find input)                                                 |
| `Shift+Enter`    | Previous match (in find input)                                             |
| `Escape`         | Close Workbench Find                                                       |

### Text Formatting

These work on the selection in a Page's title and in its body.

| Shortcut         | Action        | Notes                                                                                   |
| ---------------- | ------------- | --------------------------------------------------------------------------------------- |
| `⌘/Ctrl+B`       | Bold          | Toggles the sidebar instead while the cursor is at the very start with nothing selected |
| `⌘/Ctrl+I`       | Italic        |                                                                                         |
| `⌘/Ctrl+U`       | Underline     |                                                                                         |
| `⌘/Ctrl+Shift+X` | Strikethrough |                                                                                         |
| `⌘/Ctrl+E`       | Code          |                                                                                         |
| `⌘/Ctrl+K`       | Link          | Body only, while text is selected; otherwise it opens the command palette               |

### Block Formatting

| Shortcut           | Action                                                  | Notes                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `⌘/Ctrl+Alt+0`     | Normal text                                             |                                                                                                                                                                                                                                                                                                                                                                 |
| `⌘/Ctrl+Alt+1`–`4` | Heading level 1–4                                       |                                                                                                                                                                                                                                                                                                                                                                 |
| `⌘/Ctrl+Enter`     | Modify current block                                    | Toggles the current checkbox, native toggle/toggle heading, or Page/Page-reference disclosure; opens an image preview; sends the Prompt holding the caret, including from its children. A Page reference toggles in place even while its live title is focused; its independently owned body keeps the shortcut for its own editor. Ordinary text is unhandled. |
| `⌘/Ctrl+A`         | Progressively select the current block, then the editor | The first press selects the active rich-text or plain-source Block content—including Code Block source—or an embedded Page title. Pressing it again while that leaf remains fully selected expands the selection to the whole editor.                                                                                                                           |
| `⌘/Ctrl+D`         | Duplicate                                               | Copies the selected Blocks, or the one holding the caret, right below, each with its children. The caret stays where it was. Also works while the Block menu is open                                                                                                                                                                                            |

### Sending to Chat

These editable commands follow [Page Editor Text Action Menu Behavior](product-specs/nfm-editor-text-action-menu-behavior.md#keyboard). The table shows their defaults; customize or unassign them in Settings → Keyboard shortcuts. macOS uses Command; Windows and Linux use Control.

| Shortcut             | Action       | Notes                                                                                                                                                                    |
| -------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `⌘/Ctrl+Shift+.`     | Annotate     | Comments on the selection, or with a bare caret on its Block, for the chat beside the Page                                                                               |
| `⌘/Ctrl+Shift+Enter` | Send to chat | Sends the selected Blocks, or with a bare caret the Prompt holding it, to the chat beside the Page; without a chat beside the Page, opens Send to chat for the selection |

Inside a Prompt, `⌘/Ctrl+Enter` also sends that Prompt through the fixed `Modify current block` activation shortcut. It is independent of the editable `Send to chat` binding.

### Input Rules (text triggers)

| Typed at line start       | Result                                        |
| ------------------------- | --------------------------------------------- |
| `> `                      | Toggle list item                              |
| `---`                     | Divider                                       |
| `\| `                     | Quote block                                   |
| `# `–`#### `              | Heading level 1–4                             |
| `/table`                  | Insert a 2x3 simple table from the slash menu |
| `$$ ` / `\[ `             | Create a Block Equation                       |
| `$source$` / `\(source\)` | Create an Inline Equation                     |

### Tables

| Shortcut    | Action                                                 |
| ----------- | ------------------------------------------------------ |
| `Tab`       | Move to the next table cell                            |
| `Shift+Tab` | Move to the previous table cell                        |
| `Enter`     | Move to the cell below when editing table cell content |

### Code Blocks

| Shortcut                                      | Action                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `Backspace` at Code Block start               | No-op; preserves the Code Block type and position                                                       |
| `Backspace` at the following text Block start | Merge that Block's plain text into the Code Block, promote its children, and keep the caret at the join |
| `Delete` at the end of a non-empty Code Block | Merge the immediately following editable text Block into the Code Block                                 |
| `Tab`                                         | Insert one literal tab at the start of every selected line                                              |
| `Shift+Tab`                                   | Remove one leading tab, two spaces, or one space from every selected line when present                  |

Mermaid Code previews additionally use Enter or Space on a focused diagram to open fullscreen, and Escape to close fullscreen and restore focus. Preview format changes are local UI state and do not enter editor Undo.

### Equations

| Shortcut         | Action                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `⌘/Ctrl+Shift+E` | Insert an Inline Equation at a text caret or convert selected text, then select its TeX source |
| `Enter`          | Submit valid TeX and close the Equation source popup                                           |
| `Shift+Enter`    | Insert a line break in Block Equation source                                                   |
| `Escape`         | Close the source popup and return focus to the Equation                                        |
| `⌘/Ctrl+A`       | Select only the active Equation source before any editor-wide selection                        |

### Navigation

| Shortcut  | Action                                              | Scope                                                                                                                                                                                                                         |
| --------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `↑` / `↓` | Traverse Page outliner surfaces                     | At a visual boundary, moves through the visible host Block order, an authoritative child `page` / `pageRef` title, and its disclosed body Blocks without changing disclosure; hidden collapsed-toggle descendants are skipped |
| `Escape`  | Return from an engaged Card title to its host shell | Keeps Card disclosure unchanged                                                                                                                                                                                               |
| `Enter`   | Continue from the Page title into the body          | Page Stage title. Puts the caret on the body's first line, opening an empty line above existing content; `Shift+Enter` keeps a line break inside the title                                                                    |
| `↓`       | Move from the end of the Page title into the body   | Page Stage title, caret at the end of the title                                                                                                                                                                               |
| `Space`   | Toggle large image preview                          | When an image block is focused (open), or while preview modal is open (close)                                                                                                                                                 |

## Forms & Dialogs

| Shortcut             | Action                         | Scope                                                                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Enter`              | Move from title to description | Project Board Page creation dialog title                                                                                                                                                                                                                                                       |
| `⌘/Ctrl+Enter`       | Modify current block           | Toggles the current checkbox, native toggle/toggle heading, or Page/Page-reference disclosure; opens an image preview. A Page reference toggles in place even while its live title is focused; its independently owned body keeps the shortcut for its own editor. Ordinary text is unhandled. |
| `⌘/Ctrl+Shift+Enter` | Create Page and continue       | Project Board Page creation dialog; retains Status, Priority, Estimate, and Tags                                                                                                                                                                                                               |
| `Escape`             | Close the topmost surface      | Project Board Page composer and its property menus; an open property menu closes first, a dirty composer offers a 10-second Restore action, and pending creation cannot be dismissed                                                                                                           |
| `Enter`              | Submit / confirm               | Project create/rename and tag input                                                                                                                                                                                                                                                            |
| `Escape`             | Cancel / close                 | Project forms and card-stage tag dropdown                                                                                                                                                                                                                                                      |
| `↑` / `↓`            | Navigate suggestions           | Card stage tag input                                                                                                                                                                                                                                                                           |
| `Tab`                | Select highlighted tag         | Card stage tag input                                                                                                                                                                                                                                                                           |
| `↑` / `↓`            | Navigate entries               | History panel                                                                                                                                                                                                                                                                                  |

## Implementation

The editable command registry and accelerator helpers live in `src/shared/command-keybindings.ts`. Renderer query/mutation state uses `codex-command-keymap-state`, `set-codex-command-keybinding`, and `reset-codex-command-keybindings`; main-process persistence writes user overrides to `~/.nodex/config.toml`.

Workbench navigation keyboard and mouse shortcuts are classified by `src/renderer/lib/keyboard-action-runtime.ts` and `src/renderer/lib/use-workbench-shortcuts.ts`, then routed into the shell's shared panel-action dispatcher in `src/renderer/components/workbench/workbench-shell.tsx`. Contextual surfaces register capabilities through `src/renderer/lib/contextual-keyboard-actions.ts`; the Workbench owns gesture arbitration and sequence state while the active Board owns Page state and execution. That dispatcher consumes `workbench-panel-capabilities.ts`, as do the command palette, browser-runtime keyboard fallback, and typed desktop application-menu request. Electron owns its application-menu accelerator while the browser runtime owns the renderer key listener, preventing one keypress from toggling twice. On every desktop system the focused page hears a key before that menu does. Keys that an embedded page leaves unused come to the menu alone, so it also holds the remaining modifier shortcuts out of sight (`buildEmbeddedPageShortcuts` in `src/main/application-menu.ts`), and `src/renderer/lib/embedded-page-input.ts` presses them again where the page shows. Owner-scoped panel tab cycling and close-tab remain owned by `WorkbenchShell` because they depend on the active Project, Session, Inbox, or Library Scene, focused panel leaf, and the owning Session projection or durable Scene surface registry. Retired stage/sliding-window shortcuts are deliberately left unhandled so the mounted editor or application surface can claim them.
Collaborative title/body undo is owned by the mounted Block Document surface. Its chronological lane combines local Yjs StackItems with opaque Core structural inverse tokens; remote changes never create local entries, and there is no Workbench- or Project-wide undo shortcut owner.
Terminal panel shortcut routing is in `src/renderer/lib/use-workbench-shortcuts.ts`. Toggle terminal reaches the Workbench from inside a Terminal, so the shortcut that opened it also puts it away; on Windows and Linux the default `Ctrl+J` therefore leaves the Terminal rather than sending the shell a newline. Tab cycling stays with the Terminal, so cycling onto a Terminal tab leaves the cursor outside it. A focused Terminal handles these keys first, in `src/renderer/lib/terminal-keyboard.ts`, and passes everything else to the running program:

| Shortcut                                               | Platform       | Action                                                                |
| ------------------------------------------------------ | -------------- | --------------------------------------------------------------------- |
| `⌘J`, `Ctrl+J`                                         | macOS, others  | Leave the Terminal through the application menu                       |
| `Ctrl+\``                                              | All            | Leave the Terminal                                                    |
| `⌘K`, `Ctrl+K`                                         | macOS, others  | Clear the Terminal's screen and scrollback                            |
| `⌘T`                                                   | macOS          | New Terminal tab                                                      |
| `⌘←` / `⌘↑`, `⌘→` / `⌘↓`                               | macOS          | Move to the start or end of the line                                  |
| `⌘⌫`, `⌘⌦`                                             | macOS          | Delete to the start or end of the line                                |
| `⌘C`, `⌘V`                                             | macOS          | Copy and paste through the Edit menu                                  |
| `Ctrl+Shift+C`, `Ctrl+Insert`, `Ctrl+C` with selection | Windows, Linux | Copy the selection                                                    |
| `Ctrl+Shift+V`, `Shift+Insert`, `Ctrl+V` on Windows    | Windows, Linux | Paste, marked as bracketed paste when the running program asks for it |
