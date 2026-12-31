# Changelog

The notes of every Nodex release, newest first. Changes that have not been released yet are files in [`changes/`](changes/).

## [1.0.2] - 2026-12-31

Clearer usage limits and faster startup

### Added

- See whether you are spending a usage limit too fast. In the usage card, a small upright mark on each limit's bar shows how much would be left now if you had used it evenly since it last reset. A bar that reaches past the mark has some to spare; one that stops short of it will run out early if you keep going like this. Hover the bar for the percentage.

### Changed

- Usage rings now tell your 5-hour and weekly limits apart by shape. The short arc over the top is the 5-hour window and the long arc around the bottom is the week, in the same order as the usage card, and each empties from its right end. Colors and dotted readings mean what they did before, and Nodex Mobile draws the same rings.
- Nodex opens its workspace sooner. It no longer waits for the browsers it can control to answer, which took about half a second, and several seconds on a busy computer.

### Fixed

- Find no longer takes you out of the field you are typing in when a web page does not have the words. Once it stops at a link, closing it and pressing `Enter` opens that link, in an embedded part of the page too, and every new search starts at the page's first match.
- Web pages get the keyboard back where you were typing. After the command palette, a Terminal or Find closed over a page, a field in an embedded part of it, such as a comment box or a payment form, had lost the cursor, and beside a second page your next letters could go into the wrong one. The first click into such a field and answering a page's own message now leave you typing there too. If a menu opens just as you tap another field, you can type there as soon as it closes. After a click in an embedded frame, you can keep typing or scroll with Space when the page reloads, follows a link or removes the frame, and Find chosen in the command palette over a page takes what you type.
- Models you connect with an API key now get all of Nodex's tools when they run on Codex. Behind some providers and gateways, chats could run commands but not read Pages, open tabs or delegate tasks, and the Agent could not tell why.
- Pins and custom sidebar Sections sync with Codex again when you have thousands of chats. Unpinning a chat now also stays unpinned: before, the copy in Codex pinned it again.
- Closing a window or quitting while Nodex asks where to save a file no longer saves it. On a Mac, the file could be written under the suggested name, in place of a file of that name that was already there. A panel for choosing files is now left the same way, without choosing any.
- Nodex frees the undo history of closed windows again. After some upgrades, one record from before the upgrade stopped this cleanup, so the history kept taking up space.
- An Agent can type into a field embedded from another site. Previously, typing a whole string could appear to succeed while leaving the field empty.
- Answers to an Agent's optional questions show the question they answer again. A chat showed only the answer, and several answers sent together appeared as code with internal ids. The question now stays with its answer everywhere you read the message, including search, previews and your phone, and chats you already have are put right too. If you rewrite an answer that is still waiting its turn, the Agent gets your new words instead of the first ones.
- Agents no longer lose what they have set up when one of your browsers opens, quits or answers slowly. Their next message used to start with an empty JavaScript session, without the tabs and variables they were working with. An Agent can now also use a browser you open while its chat is running.
- On Windows, a browser you open while Nodex is already running connects by itself. Before, **Settings > Browser** kept waiting for its extension until you restarted Nodex.
- Archiving or deleting a chat ends everything its subagents were still doing. A command that a Codex subagent had left running, such as a development server, and a subagent still working after the reply had ended both went on unseen and kept using your plan. Commands that OpenCode 2.6.6 or later runs in the background for a subagent now end with the chat as well.
- Models on an API key connection that runs on Claude Code now let you choose their effort. Nodex asks the endpoint which levels each model takes and offers those, as it already did for custom endpoints on Codex. It also recognizes more endpoints on Codex, including ones that refuse a level without mentioning effort.
- Command rows no longer say “No output” while the result is loading or when it can’t be read. If you open a tool result while a chat is catching up after a restart, the result now appears without having to close and reopen the row.
- Permanently deleting a chat now stops its interactive responses and frees the memory they used, even after you switch to another chat.
- An edit you have just made goes through even if you switch tabs or close the Page right after it. Copying or cutting blocks and moving to another tab at once could cancel the copy, leave Pages out of what you pasted, or, when you closed the tab, lose what you had cut. A Page you cut also stays the same Page wherever you paste it, even after you close its tab or restart Nodex, instead of becoming a copy that existing links do not lead to.
- Nodex says why it can’t open a link you follow from another app. When a Page, View or chat had been deleted, or the link named no Space or one you haven’t joined, Nodex only came to the front and left you guessing.
- A chat you are watching keeps up with a busy Agent. When many messages and commands arrived in quick succession, the window could fall minutes behind and keep a processor core busy; it now shows them as they come.
- `nodex open page` and `nodex open view` open your Page or View in the app again. Nodex follows a link from outside only when it says which Space it belongs to, and these commands left that out, so nothing happened. The link they print with `--print`, and the one `nodex import` shows for what it imported, now also work wherever you paste them.
- Fixed a crash or hang when quitting Nodex with a Terminal open.
- Desktop error messages now show why an action failed without the internal command name. For example, if a subagent can’t be stopped, the explanation appears directly in the chat or subagent list.
- Nodex says at once why it can't make an edit, instead of silently trying again and again. Pasting a Page into itself, for example, did nothing at all, and edits after it, such as duplicating a Page in the text, could wait behind it without a word.
- After you stop a page before it first appears, Reload or Enter in the address bar now tries that address again.
- A chat you open again while your computer is busy no longer looks empty. Nodex could say “No messages yet” in a chat whose first reply was still running, and after a restart it showed none of a chat's messages until it had caught up. A chat now shows what Nodex has of it right away, and says when it is still checking for new messages.
- You can make the same move or copy again. Nodex refused to repeat one it had already made and showed a database error instead: dropping a card into a Page again after Undo, moving a block to another Page, back and there again, or copying the same block or card to the same place twice.
- Replies no longer stay at Thinking after an Agent's start was interrupted. This could happen when you sent a message in the moment Nodex was getting the Agent ready, for example right after opening the app, and it then affected every Codex chat until the app was restarted: Codex had answered, but its replies only appeared minutes later.
- Claude's replies no longer stall while Claude Code is busy. Nodex asked how full the chat's context was after every message and waited up to five seconds for the answer before showing the next one, so a long, busy reply could crawl. It now measures alongside the reply, and only the context ring can lag behind.
- **Stop** on a single subagent works in Codex and OpenCode chats. It answered with an error while the subagent went on working. Stopping a subagent now also ends the commands and subagents it started, the chat's own reply goes on, and a Codex Agent learns that you stopped it. OpenCode 2 can do this from version 2.6.6. Agents that can't end a subagent on its own no longer offer the button; use **Stop** in the chat to end everything there.
- A subagent's later answers no longer go missing. When an Agent gave new work to a subagent it had started before Nodex was restarted, the answer was not shown in Codex chats and appeared as another subagent in OpenCode chats. It now continues the conversation of the original subagent, which keeps its place in the list. The same goes for Codex subagents that were started by another subagent.
- Switching tabs or chats now keeps unfinished notes on web pages and images, GitHub comments and reviews, Inbox dispatch prompts, Automation edits, and searches in New tabs and Database Views. A commit message also stays with its chat when you close the dialog, until the commit succeeds.
- You can start typing as soon as you open **New chat**. Your first letters used to disappear or end up in the previous chat’s draft.
- Undo takes back a block you dragged from a Page onto a Board or List. Right after the drop, Undo did nothing, or undid something older in the Page instead. Undo also puts cards dragged into a Page back in their original groups and order. Pages and Boards in a window now share one undo history, so Undo always takes back what you did last. It keeps what you did on a Board while you look at something else, and says what it changed when that is not on screen. An edit that cannot be undone no longer blocks the ones before it: Undo says so once, then goes on.
- On Windows, an Agent that checks which tools it has now learns that it can use the Browser and Computer Use. Before, it was always told that they were not available in its chat, so it could give up on a browser task, above all right after Nodex had opened.
- A chat no longer loses steps when its Agent sends a burst of results faster than Nodex can record them. This could leave gaps in a reply, especially in a side chat where the Agent keeps no history to read back.
- On Linux, stopping an Agent connected over ACP no longer fails when an unrelated program happens to exit at the same moment. The chat could not continue after such a failed stop.

## [1.0.1] - 2026-12-30

Formatted messages and a steadier Browser

### Added

- Each custom endpoint you connect with an API key now has its own icon, so you can tell your gateways apart in Settings, chats and the model menu. Nodex gives every connection a different one, and you can choose another beside its name in **Settings > Agents > API keys**.
- A web page that keeps playing in another chat is now easy to find and stop. Its tab shows a speaker that mutes it with one press, and while a page you cannot see is playing, a button at the foot of the navigation rail lists it with its chat, so you can go to it, mute it or close it from anywhere. A page that uses the camera or microphone shows the same way, in red, for as long as it does. Archiving a chat silences its pages, and a page that loads in the background, such as one an Agent opens, stays quiet until you look at it.

### Changed

- Snooze a run of chats without moving the pointer: once you pick a time on the card beside a chat, the card goes on to the next chat in the list, ready for the next click. Move the pointer away and it closes.
- Snooze a chat or an Inbox item on your own terms. Edit the times every snooze menu offers, up to six of them, from **Edit options** or **Settings > Chats**; your phone offers the same ones. Pick `Until I wake it`, or `∞` on the card beside a chat, when a chat should stay away with no date in mind. Any other time now opens right where you asked for it, as two fields: a day and a time, or a length such as 2 hours. `⌥⌘Z` takes a time you type, such as `Snooze fri 3pm`. Snoozed chats count down to their return in the sidebar (`3h`, `6d`), and a chat you snoozed or settled says so above its composer when you open it, with the way back beside it.
- The card beside a chat in the sidebar now shows the steps its Agent is on, so you can see where the work stands without opening the chat. It shows the current step between the ones before and after it and says what the work waits for. A chat whose Agent lists no steps still shows what it said it would do.
- Models from a custom endpoint now show who made them and a name you can read at a glance. The model menu starts each one with its maker's logo and ends with the connection it runs on, and an ID such as `us.anthropic.claude-opus-5-6-v1:0` reads `Opus 5.6`. Hover to see the original ID, or search for it. Connections you already have pick up the new names after **Check again** in **Settings > Agents**.
- Long text you paste into a message now travels as a file, so a log or a transcript of any length goes along without crowding out the conversation. A card stands for it, titled with its first line: open the text beside the chat, put a shorter one back at the cursor, or take it out and undo. The card stays with an unsent draft through a restart, with a queued message, and with the sent one, where you can still open it or drop it as you rewrite the message.
- Press `⌘⇧S` (`Ctrl+Shift+S` on Windows and Linux) to show or hide the sidebar from anywhere, including while you write in a Page or draw in a Canvas. `⌘B` does the same wherever there is nothing to make bold: outside Pages and messages, and at the very start of one, such as in an empty composer. Strikethrough in Pages moves to `⌘⇧X`. You can change the sidebar's shortcuts in **Settings > Keyboard shortcuts**.
- Messages now show their formatting while you write them. Lists, tasks, quotes, code blocks, bold, italic, links and inline code look the same in the composer as they will once sent, whether you type the Markdown, use a shortcut such as ⌘B, or paste from a web page, a note or a Page. Undo right after a conversion brings back exactly what you typed, Shift+Enter starts the next item, and Tab indents it. The Inbox, a chat, and rewriting a message you already sent all use the same editor.

### Removed

- Nodex no longer tells every Agent to open its results beside your chat, so subagents stop filling your side panel with their files. Agents can still open a result when seeing it helps, or when you ask. **Open results beside the chat** is gone from **Customize > Instructions**; to have Agents ask first or never open anything, add it there as an instruction of your own.

### Fixed

- Web pages no longer linger after you close them in a side panel. Closing the tab clears the page right away, and hiding the panel folds and fades the page together with it.
- Chats keep up with their Agents when many of them work at once on a busy computer. Replies, tool steps and workflow cards could fall further and further behind what Agents were doing, so work that had finished still looked like it was running. Nodex now records what Agents do with far less waiting and disk writing, a very busy chat no longer holds up the rest, and the chat you have open goes first.
- Messages no longer fail with "Timed out waiting for a SQLite read connection" when your computer is busy. Nodex keeps each message on your computer and sends it as soon as it can. One that takes longer than two seconds shows "Sending…", and you can cancel it to get the text back. A message still on its way when Nodex quits goes out when you open Nodex again. Other work that failed the same way on a busy computer, such as updating the sidebar and preparing worktrees, now waits too, and Nodex reconnects to its data by itself instead of asking you to press Retry.
- An Agent's steps stay in view while it waits for a command it left running, and the current step says what it waits for. The steps of one piece of work now show once: when the Agent goes on in a later reply, they move there instead of leaving a copy in every earlier one.
- You can choose a reasoning level for every model on a custom gateway that doesn't check levels. Nodex used to hide the choice for these models, which could leave them answering without thinking. The menu now offers the standard levels and notes that some may have no effect.
- You can keep typing right after you fork a chat. The cursor now lands in the fork's composer when you fork with `/fork`, from **Chat actions** or from the sidebar. It used to disappear, so you had to click the composer first.
- New chat keeps its whole composer in view in a short window. The bottom of the composer used to be cut off; now the space, mark and heading above it make way instead.
- Pictures in a message you send to the Inbox show right away. They used to read "Image unavailable" until you left the Inbox and came back.
- A side chat that finishes no longer brings back an old reply from its main chat. When you had neither chat open, Mini showed the main chat as just finished, with the last thing it had said. Now only the side chat's own notification tells you, with its own reply. Approving what a side chat asks from Mini or a notification no longer does this either, and you still hear when the main chat finishes while a side chat waits for you.
- The sidebar you open by moving to the window's left edge stays while you use a menu from it. It used to slide away as soon as the pointer reached some menus, such as Snooze.
- Agents can click and type in a page while parts of it are still loading. In the built-in Browser, each click waited for the last picture to arrive, and failed after 20 seconds if one never did.
- The pictures an Agent takes of a web page look like the page. A picture of a whole page could be stretched or repeat parts of it, positions in a picture were off next to a scrollbar, and colors were dull on wide-gamut screens, such as those of most Macs. Taking one could also make the page in front of you blink or jump, and now leaves it alone.
- An Agent that checks a page at another size, such as a phone's, now sees it at that size, also in the tab in front of you. Your page returns to its own size when the Agent is done, and your device toolbar stays as you set it.
- Quitting Nodex no longer leaves its Agent process behind, and every reply it cuts goes on when you open Nodex again. After a force quit or a crash while Codex or Claude was replying, the process could keep running in the background for good, and an ordinary quit took several seconds longer. Replies from ACP Agents stayed stopped after reopening; they now continue where they left off, as Codex and Claude replies do.
- Ask an Agent about a page you have open beside the chat, and it can read that page. Agents could only see pages they had opened themselves, so they could not tell you what yours said or work in it. An Agent now works in your page when your request is about it, and leaves it open when it is done.
- The picture that goes with a Browser annotation shows what you annotated. It often showed another part of the page, and annotations toward the right edge had none. It is also sharp when the device toolbar scales the page down.
- Addresses you open in the Browser load once and no longer take a page back. When a site sent you on, such as from `example.com` to `example.com/en`, the old address stayed in the field and opened again as soon as you clicked the page. The page also gets the keyboard right away now, so you can scroll it without clicking first.
- Browser tabs keep their page's name when Nodex opens again. A tab you left before its page had loaded came back as “New tab”, and one whose page changed its title in the background came back under the old one. Pages that keep renaming themselves, such as players and inboxes, no longer fill **Back** with steps or take **Forward** away, and a tab's icon no longer returns to an earlier one.
- Pages that change their title all the time, such as a timer or an unread counter, no longer keep Nodex writing to disk. Every change used to save the back and forward history of all your Browser tabs again.
- Keyboard shortcuts work while you are in a Canvas, in a Page opened inside another Page, or on a button in the sidebar. Until now most of them did nothing there. A Canvas keeps the keys it draws and edits with, so `⌘K` edits the link of a selected shape and opens search when nothing is selected.
- The Browser's device toolbar shows a page whole at the size you pick. Anything larger than the panel was cut off, and text was blurry on high-resolution screens. The page is now scaled down to fit and stays sharp, you can type a size, and dragging an edge keeps it under the pointer.
- Opening the address of a file in the Browser downloads it and leaves your page alone. The page used to make way for an error although the download went well, and a tab opened for the file fetched it again every time Nodex started. Such a tab now shows the download until it is done.
- Nodex no longer keeps Browser and Computer Use helper processes for chats that are not using them. Every chat used to start its own set as soon as its Agent connected, and most of them stayed until Nodex quit, so memory use grew with each chat you opened. They now start when an Agent first uses a tool and close after 30 minutes without use. On macOS, chats that use them at the same time share one set, each with its own session and permissions.
- Keyboard shortcuts work with keyboards that type another script, such as Cyrillic, Greek or Bopomofo. Many did nothing there on Windows and Linux. On layouts such as Dvorak and AZERTY, shortcuts with Shift now follow the letter the key types.
- Web pages can use the camera in the Mac app. A site you had allowed, such as a video call, was still refused the camera. The first time a page uses it, macOS asks whether Nodex may, and the question says what Nodex wants it for in the language you use.
- Web pages can find your location in the Mac app. A site you had allowed, such as a map, kept waiting for it and never heard back. The first time a page asks, macOS asks whether Nodex may know your location, and the question says what Nodex wants it for in the language you use.
- Formatting keys in a Page no longer get in the way of other shortcuts. `⌘⇧U` marks the chat unread instead of underlining, and in a title on a Mac, Control-A and Control-E move to the start and end of the line again. Titles and body text format with the same keys, titles can be struck through, and the formatting buttons show their keys.
- Web pages in the Browser are now shown at the zoom their tab says. Zooming the app also zoomed every open page and was then remembered for its site, and a second tab of a site showed a different percentage than its real one. A site now keeps the zoom you give it, in every tab and after a restart, and zooming the app leaves web pages alone.
- A page an Agent was working in is yours again as soon as its reply ends, you stop it or its process stops. When the process crashed or you restarted it during a reply, or when the page did not respond, the page could stay marked as controlled by the Agent, so you could not annotate it or open the chat's pages in another window.
- Links work again in a page an Agent leaves open. Once the Agent was done with a page in the built-in Browser, nothing you opened from it finished loading.
- The sidebar comes back where you left it, and the chat you open stays in sight. Hiding and showing it, peeking at it from the rail, or switching to another sidebar and back no longer returns the list to the top. Moving through chats with `⌘⌥↓` and `⌘⌥↑` (`Ctrl+Alt` on Windows and Linux), or opening one from search, scrolls the list to it instead of leaving it out of view.
- A download that was under way when Nodex quit shows as interrupted the next time Nodex starts. It used to look as if it was still going, and Pause and Cancel did nothing.
- Dictation and voice conversations can start on Windows. Both used to stop before they opened the microphone, even one that works. When the system keeps the microphone from Nodex, both say so and offer **Open microphone settings**.
- Agents can type in the editors that websites use. In most rich-text and code editors an Agent's text arrived garbled or not at all. Its clicks and keys in a frame inside a page could also take the cursor out of your message and end up in it, and now stay in the page. In a frame of another site, such as a payment form, its clicks work wherever the page puts the frame.
- Agents can follow links that open a new tab. In a page an Agent had opened itself such a link did nothing. The Agent now goes on in the new tab, and one it opens out of your sight no longer covers what you are looking at.
- Annotating a web page no longer tells ChatGPT which page you are on. When you are signed in to ChatGPT, Nodex asks it whether a site may be annotated. It now names only the site, and asks nothing about pages on your computer or private network.
- Annotating goes on when the tab opens another page. **Annotate** stayed on, but the next page took no notes and `Escape` did not leave the mode. It also starts at once, instead of half a second or more after you ask for it, and holding `Space` to use the page in between works right after you press **Annotate** and no longer scrolls the page.
- Two downloads of the same name no longer overwrite each other when they run at the same time, and files with very long names can be saved.
- Find works in web pages. It counts the matches, `Enter` moves from one to the next, and it keeps searching when you open a link. Searching a page in the Browser used to show no results and could freeze the window.
- Find puts the cursor in its field every time and searches where you are. Chosen from the menu or the command palette, it often left the keyboard in your message, so what you typed went there. Beside an open web page or a second chat, it searched that instead of the chat you were in.
- Folding a toggle no longer leaves the cursor or a selection in the text it hides. The cursor moves to the end of the toggle's line. Before, Backspace could delete folded text you could not see, `⌘K` offered to link it, and the formatting menu jumped to the corner of the window.
- A site's permission request stays until you answer it. When a page changed its own address, as many do right after loading, the request vanished and counted as refused.
- Folders you mention with `@` can now be opened from the sent message. In a Project with one folder, the message used to show only their name, with nothing to click.
- Clicking into a text field while a menu is open puts the cursor there. Menus such as the project picker and the permission mode took it back as they closed, so what you typed next went nowhere.
- Copying text from one composer into another no longer doubles its line breaks. The copy keeps its lines, indentation, formatting and mentions exactly, and other apps receive it as rich text or Markdown.
- The effort slider in Mini's model menu can be dragged. Before, the pointer went through that part of the menu to the app beneath.
- **Move to bottom panel** works for the tabs of every group. In a split panel it did nothing for tabs of the second group.
- The shortcut for a new window works wherever the keyboard is. `⇧⌘N` did nothing unless a web page or an HTML file had it.
- A note you are writing on a web page no longer disappears when the page loads again or changes its own address, as pages do that name the section you have scrolled to. Once a note is saved or cancelled, the page has the keyboard again, so `Escape` leaves annotation mode as it should. A note that comes back when an Agent lets go of its page no longer interrupts you while you type elsewhere.
- Clicking in a web page, an HTML file or an interactive card now closes open menus, and your shortcuts act on the panel it is in. A menu used to stay open over the page, and in a split panel `⌘W` could close a tab of the other half.
- Web pages no longer open tabs on their own. A page opens one tab for each click or key press. When it tries without one, Nodex asks you first and remembers your answer for the site.
- Chats run in every Project that uses the same folder. When two Projects shared one, messages in the second were not sent, also after you archived the first.
- Reload acts on the page you are in. `⌘R` reloads the web page or HTML file that has the keyboard, also from its tab or address field, and the window everywhere else.
- Keyboard shortcuts work while an HTML file or an interactive card has the keyboard. The page still gets each key first, and a shortcut it has no use for now does what it does elsewhere in Nodex. Many of them, such as `⌘K`, `⌘P` and `⌘B`, used to do nothing there.
- What you type goes to what you see. Opening another tab over a web page you were typing in, also by a link, left the keyboard in the hidden page, and a dialog opened from the command palette over a page could appear without it. Closing the project picker now also returns you to where you were.
- On Windows, the Terminal, editors and pages get a key before the app's menu does. `Ctrl+R` now searches your history in the Terminal instead of reloading the window.

## [0.7.1] - 2026-12-27

Page annotations and far less memory

### Added

- Nodex can finish an update while you're away. Turn on Settings → General → **Install updates while you're away**, and Nodex restarts to install a downloaded update once the computer has been idle for an hour and no Agent, terminal, download or voice conversation is running.
- Nodex keeps a local record of how much memory its parts use. While you work, it notes every 30 seconds what its windows, Browser pages, Agents and their tools hold, so a slow computer can be explained afterwards. The record stays in the logs folder on your computer and names no chats, Pages or websites.
- Annotate any part of a Page to tell the Agent in the chat beside it what you mean. Select text and choose **Annotate**, or press `⌘/Ctrl+Shift+.`, and add a comment if you like. Each annotation gets a numbered highlight that follows its text as the Page changes. They gather in the chat's composer with any annotations of its replies, and the Agent gets every quote with a link to its place in the Page. Annotate replaces **Add to composer** in the Page menus, along with its `⌘/Ctrl+Alt+Enter` shortcut.

### Fixed

- A view that runs into an error no longer stays broken until you reopen the window. Switching to another chat opens it normally, and **Try again** reopens the view you were in. An error in a single message now affects only that message, so you can still read the rest of the chat and reply.
- Replies no longer fail, and no longer lose work, when many Codex subagents work or finish at the same time. A reply stays running while its Agent is too busy to answer Nodex. If Nodex loses track of a reply, it picks the same one up again, including one that finished in the meantime, and brings back what it missed: the work of every subagent, and any approval or question still waiting for you.
- Opening a side chat or forking a long Claude Code chat no longer freezes your other chats. In a chat with hundreds of screenshots, the copy that took half a minute and about 2 GB of memory now takes about a second and a small part of that memory.
- Nodex no longer refuses a message because it guesses that the conversation is full. **Compact and retry** now appears only when the Agent itself says so, and then continues the work instead of starting the request over.
- Nodex uses much less memory after you have worked in many Codex chats. It now keeps the ten chats you used most recently ready and puts the others away, along with the tools they started, instead of holding every chat of the day in memory. A chat still working in the background stays ready, and one that was put away picks up where it left off when you send the next message.
- Keeping Insights up to date takes far less processor time and memory when your Claude Code chats hold many screenshots. Nodex now passes over the images while it looks for usage.
- Having many Codex chats open takes far less memory. Codex chats now share one background process for JavaScript, browser and app control instead of each starting its own, which had cost about 35 MB per chat. Each chat keeps its own session, working folder and permissions.
- A Claude workflow or subagent that has already ended no longer stays on "Stopping…" when you stop it. Stop now shows how it really ended, with its results, or marks it stopped when nothing runs it any more. Nodex also keeps up better with workflows on a busy computer, and if it does miss how a workflow or subagent ended, it brings the outcome back by itself.
- Nodex's window takes much less memory when it stays open while Agents work. Whenever a chat changed, the window could keep another copy of the sidebar's chat list and of every reply on screen, and it never let them go.

## [0.7.0] - 2026-12-25

Follow-ups and step-by-step Agent work

### Added

- Choose where a new chat works without leaving the keyboard: press `⌘N` again in a new chat, or `⌘⌥⇧O` from anywhere, type a few letters of the project and press Enter. The current project comes first, then the ones you used last, and you land back in the message. On Windows and Linux the shortcuts are `Ctrl+N` and `Ctrl+Alt+Shift+O`, and `/project` can now also take a chat out of its project.
- Nodex now tells you when a newer Claude Code is out and updates it for you. The offer waits quietly at the end of the model menu, naming the models your version is too old for, and in **Settings > Agents > Claude Code**. **Update** runs the tool you installed Claude Code with, so npm, Homebrew and the native installer all stay in charge of their own copy, and new models appear in the menu as soon as it finishes. Open chats move to the new version at their next message.
- Claude Opus 5.6 and Claude Sonnet 5.6 are here, with effort levels from Low to Max. With your own Claude Code they need version 2.1.354 or newer; the Claude Code that Nodex installs for API keys and Nodex credits already runs them.
- Replies stopped by a Claude or Codex usage limit now continue on their own once the limit resets. The reply waits in the sidebar's Working lane with the time it continues, frees its place for other automatic chats, and picks up where it left off without sending your message again. **Continue now** tries at once, redeeming a Codex reset credit continues every waiting reply, and **Settings > Chats > Continue after usage limits reset** turns it off.
- What Agents notice while they work on something else now waits in Follow-ups, beside your Inbox, so the Inbox holds only what you asked for or have to answer. Nodex groups follow-ups that one change can finish, even when different chats noticed them, finds the ones already fixed or reported twice, and starts a whole batch in one chat when you choose it. You can rename a batch, drag messages in and out, or send one to the Inbox. The results come back as one card, where you accept everything that is ready at once. Follow-ups never count toward the Inbox badge or send a notification. To let Nodex start batches by itself, one at a time and only with usage to spare, turn on **Start batches of follow-ups** in **Settings > Inbox**. Follow-ups and batches are in Nodex Mobile too.
- See every picture of a batch at once in the image viewer. Open one of three or more pictures, such as the screenshots an Agent looked at, and a row of thumbnails beneath it shows them all; click one to jump to it, or press **Home** and **End** for the first and last. The header says where you are, such as `3 / 17`, and the viewer stays open when the Agent finishes and its work folds away. The same viewer opens from messages, drafts, generated images and a Page's Files.
- Switch an open chat to another model from your phone. Tap the model beside the Composer in **Nodex Mobile** to continue the same chat on any Agent's model from your next message, as on the desktop. When a chat can't move to a model, the list says why.
- See what is left of your subscriptions, API keys and Nodex credits from your phone: the menu in Nodex Mobile now shows the same usage rings as the desktop, and tapping them lists every limit and when it resets. The phone shows what your computer last read and never asks the provider itself, and only your own phones receive it.
- Duplicate a Page from its own menu. The copy lands right after the original with the same content and, in a Database, the same Properties. **Copy content as Markdown** now sits at the top level of that menu too.
- Rewrite a waiting Inbox message from your phone. Open it in Nodex Mobile and tap the pencil: its words become editable in place, with photos to remove or add, and saving updates it on every Device. If the message changed on your desktop meanwhile, the phone shows you the current text instead of saving over it, and a suggestion written for the old text can now be asked for again right there.
- Keep a Page up to date on a schedule. The new **Automations** button in a Page's toolbar lists what keeps that Page current, what each run last did and when the next one starts, with Run now and Pause in place. Choose **New automation…** to have an Agent refresh the Page itself, without a new card for every run, or ask for a suggestion and an Agent reads the Page and proposes a schedule for you to review.
- See what your Agents are working through, step by step. When work takes more than half a minute, or is shared with other Agents, a card under the newest message shows what you will get, what is done, what is under way and what comes next; scroll away and the current step stays with you above the message box. If the Agent needs your approval or waits for something like CI, the card says so on that step, and a stopped Agent leaves a mark on the step it was on. A step handed to another Agent shows that Agent and what it is doing right now. When everything is finished, the card folds into the `Worked for …` line. This works with every Agent, Codex and Claude Code included.
- Models that hear audio now listen to your recordings directly. Attach a WAV, MP3, M4A, WebM or OGG file and Codex sends the sound itself to a model that supports it, with no conversion step in the chat. Dictate a message and your recording goes with the transcript, so the model hears how you said it; it shows as a pill you can play or remove before sending, and stays with the sent message. With Computer Use on, those models can also ask to record the sound your Mac is playing.

### Changed

- New Databases, including each Project's tasks, now open as a List grouped by Status instead of a Board, so they read well even in a narrow side panel. Every Status shows in the List, including the empty ones, so you can still see the whole workflow and drop or create a Page in any stage. Existing Databases whose first View is still the untouched default Board switch to the same List, keeping your manual order; any View can still show as a Board, and **Show empty groups** in Display Options hides stages that have no Pages.
- A Page's toolbar keeps to what you use while writing. **History** now opens from the Page menu, and the remaining controls sit in three groups: where the Page is and its menu, the writing tools, then its automations and link. A narrow Page has room for more of the writing tools.
- Your phone now says what an Agent actually did at each step of a chat. A step names the command it ran, the files it read or edited with the lines that changed, what it searched for, or the Page, chat or integration it worked with. Opening a step shows how it ended and how long it took, with the command and its output ready to copy, each file's diff, a plan's checklist or a subagent's result.
- Messages on your phone now read as cleanly as they do on your computer. Inline code sits in a padded, rounded box on every line it wraps to, headings, lists and tables keep an even rhythm, and a file an Agent mentions shows its name and lines instead of a link that opens nothing.
- Usage rings now show your 5-hour and weekly limits side by side, so you can see at a glance which has less left. The left half is the 5-hour window and the right half the week; both rise from the bottom, and the higher side has more left. Only the side that runs low turns amber or red, a limit that has reset since it was read is dotted, and the usage card marks which side each limit is. An account with one limit, such as a prepaid balance, keeps a whole ring that runs clockwise from the top. The same rings are in the Inbox and in Nodex Mobile.

### Removed

- Chats no longer ask Nodex to run a command on an interval and wake them when it prints something. Agents watch builds, tests, scripts and logs on your computer with their own background tools, which tell them the moment the work ends, while the chat stays in Working; `wait_for` now watches what an Agent cannot see for itself: a pull request's checks, review or merge, and a time. Any such Wait still open when you update wakes its chat once so the Agent can check the work itself.

### Fixed

- A chat's goal shows again above the composer, whether you set it with `/goal` or the Agent set one itself. The row says whether the goal is being pursued, paused, blocked or limited, with the time or budget Codex has spent on it or the checks Claude Code has run. You can pause, resume or clear a Codex goal right there, and pausing takes effect even while Codex is still working on it. A Claude Code goal can be cleared.
- Agents can read the rows a Database View shows even when nobody has rearranged its Properties. Before, reading such a View, including the one every new Database opens on, always reported that the View had changed.
- Google's sign-in page no longer pops up in your browser while Nodex works with Antigravity in the background. When agy on your computer couldn't renew its sign-in, even because the connection dropped for a moment, it opened Google's consent page by itself whenever Nodex read your limits or loaded models, with nothing saying it came from Nodex. Now only **Sign in** in **Settings > Agents > Antigravity** opens Google; when agy can't use its sign-in, the usage meter tries again with its next check, and chats and model loads ask you to sign in there.
- On macOS, **Settings > Browser** no longer misses the ChatGPT extension or shows **Needs repair** when other apps leave sockets behind.
- Changing a Status, Priority, or any other Property in a List or Board now shows the moment you pick it, even in Views that are filtered, sorted, or grouped by that Property. Before, a List or a filtered or grouped View waited for Nodex to re-read the View, so a Status change could take a second to appear behind **Changes saved. Updating view…**, and the control stayed disabled until then. Now the Page shows its new value and moves into its new group right away, and you can change it again straight away. Changing a Card's grouping Property from its menu no longer drops a quick second change or rewrites the Property the Board is sorted by; the Card keeps its place in the View's manual order.
- What Nodex reports to a busy chat now reaches its Agent at the Agent's next step instead of after its whole reply. A Wait that ends, a delegated task that finishes or asks something and a background command that finishes after a Codex reply all join the reply in progress without interrupting it, and start one when the chat is idle; a comment on a followed pull request still opens a reply of its own so the chat can hand it back. Claude Code receives them as reports from Nodex rather than as your words, and the chat shows each as a compact event where the Agent received it, which opens to exactly what the Agent was told.
- **Add project** works again in Settings › Worktrees › Environments. It opens the Create project dialog, and the new project appears in the list without leaving Settings; before, the button did nothing.
- Agents can open tabs in the built-in Browser again. A tab an Agent opened in the background could stay empty until the Agent gave up waiting for it.
- Nodex no longer uses CPU to watch your other windows while it is in the background. Attaching an appshot still offers the window you just came from. Nodex now finds it when you open the composer's **+** menu, and reads what the window shows only when you attach it, so the text always matches the picture.
- An Automation that starts from a script now notifies you when its run fails after a failed script check. Before, the problem appeared in the Inbox without a notification.
- OpenCode and other Agents are recognized when your shell forces colored output. Setting `FORCE_COLOR` no longer hides OpenCode's models behind a message that its version could not be determined.
- Boards, Lists, terminals and Canvases now stay clear of the floating composer. Scroll a Board or List to its end and **Show 50 more** sits above the composer, along with the actions for the Pages you selected and the save status. A terminal keeps its prompt in view, and a Canvas keeps its tools in reach.
- Creating, deleting, dragging and moving Pages in a Database now shows at once, in every place that is open. A Status changed on a Page updates the Board beside it in the same moment, and the other way around; before, the other side took more than half a second in a large Database. You can drag one card right after another, and switching between a Board and a List after an edit no longer shows a loading screen. Renaming, reordering or deleting Views, Properties and options also takes effect right away, and Database settings stay usable while earlier changes save. When you change a filter, sort or group, the current rows stay readable until the new ones are ready. A changed card also no longer blinks away for a moment on a Board you grouped or filtered for yourself.
- Boards and Lists grouped by Priority, or by any other option Property, now name each group after its option and follow the option order. Before, groups showed internal names such as `p1-high`, and a Board left out groups that had no Pages, so you could not drop a card there. **Show empty groups** now also works on Boards.
- A sidebar section you delete stays deleted. When its chats were also grouped in Codex, an empty section with the same name came back a moment later.
- `⌘D` (`Ctrl+D` on Windows and Linux) now duplicates the Blocks you selected, or the one you are writing in. The Block menu already showed that shortcut, but it did nothing. **Move to** no longer shows a shortcut that opens the command palette instead, and `Delete` works while the menu is open.
- A hidden sidebar now appears the moment your pointer reaches the navigation rail, without waiting for it to come to rest. Overshooting past the window's left edge brings it back too, slipping off it briefly no longer closes it, and passing over the controls at the foot of the rail leaves it open until you press one.
- **Undo** brings an Inbox message back after you add it to Todo or mark it done. It answered with an error, and the message stayed where it had gone.
- What you do in the sidebar and the Inbox now shows the moment you do it. Pinning, renaming, snoozing, settling and archiving a chat, moving chats and Projects between sections, arranging the sections themselves, deciding or sending an Inbox message, and deleting or running an automation used to wait for Nodex to save the change and read the list again. The next chat also opens right away when you settle or archive the one you are in. If a change can't be saved, only that change goes back, and Nodex tells you why.
- You can add Pages to a Board after saving a sort, filter or grouping for everyone. When that Board was its Database's default View, every new Page was refused, and removing the sort again did not help.
- Creating a project while choosing where a new chat works now keeps you in that chat. The chat moves into the new project with your draft, and the cursor returns to the message; before, Nodex opened the new project and left the draft where it was.
- OpenCode 2.6 shows all of its models. It adds them one provider at a time as it starts, and Nodex now waits for the list to finish instead of sometimes keeping only the first providers.
- Boards and Lists you have filtered, sorted or grouped for yourself now open as you left them. Nodex already read the Views of a chat before you opened it, but with everyone's settings, so your own rows arrived a moment later.
- Claude chats, and chats with other agents besides Codex, can be pinned when they belong to no Project. Choosing **Pin** on one did nothing and said nothing.
- Menus with a search field now work from the keyboard. Choosing a project, branch or location, or jumping to a file in a review, puts the cursor in the search field however you open the menu, and the arrow keys and Enter pick from the results.
- A message you send while a chat is still loading its history now stays in view. It used to vanish until the history arrived, for example in the first chat you wrote to after restarting Nodex. If the history cannot load, the message stays in view beside the error.
- Terminals find your commands again after a slow start. When your login shell took more than five seconds to answer as Nodex launched, every terminal you opened until the next launch missed the `PATH` and other settings it provides; now only terminals opened before it answers do.
- In a team Space you joined, you can answer an Agent's question from the Inbox again. Choosing one of its answers failed with "This feature runs on the Space host", and so did starting, snoozing or settling work from its row.
- An Agent waiting for CI is no longer told that everything passed when CI never started. If a merge conflict keeps GitHub from starting a pull request's workflows, the Agent hears about the conflict, and every CI result now names the workflows and checks it covers. A workflow run that a newer one replaced no longer counts as a failure.
- Images with a caption stay images while you edit an Inbox message. The editor used to show them as Markdown and could refuse to save words written after them; now they sit with the message's other images and keep their captions.
- Editing a long message in the Inbox now saves. A message longer than the Inbox shows could be opened for editing, but saving it was always refused.
- Inbox messages with images inside their text open as their Page when you edit them. They used to open in the message editor, which could never save them.
- Codex conversations with many large pictures can be imported. Before, a few pictures you had sent close together could stop the import with "Part of this conversation is too large to import"; now only a single picture over 10 MB or a single step over 32 MB does, and the message says which.
- Clicking a notification about work an Agent did for a Page now opens that chat. It used to open the Page's Inbox row, or the Page itself once the row had left the Inbox, so the reply you clicked was somewhere else. The notification also leaves once you have seen the chat, and a chat that works on several Pages tells you about one reply once.
- A chat that was waiting for CI, a review or a time no longer tells you it needs your reply at the moment Nodex wakes it. Its Page stays quiet while the Agent picks the work up again, and you hear from it once that reply ends or asks you something.
- An Automation's runbook keeps its own Status. Starting a run no longer moves the runbook Page to In progress or assigns it to the run's Agent.
- Finishing one Page no longer stops a chat from waiting for another. When a chat works on several Pages, moving one to Done, or an Agent reporting it blocked, now ends only what the chat was waiting for on that Page, so CI, a review or a merge the other Pages need still wakes it.
- Agents can read and edit any Page from a chat that has no Project. `nodex` commands that name a Page, Database or File no longer ask for a Project first, and `nodex tree` shows the top level of your Library when there is none. When a command does need a Project's defaults, it says what to name instead.
- The context ring in Claude Code chats now fills up as automatic compaction approaches. Claude Code compacts most chats on 1M models near 400K tokens, but the ring still measured against the full 1M, so a chat could compact while it looked barely a third full. It now uses the window Claude Code reports for that chat, including an auto-compact size you set yourself.
- Codex now offers your new models as soon as your ChatGPT plan changes. Upgrade in your browser, come back to Nodex, and it notices the new plan and reads Codex's models again. Every Agent's models are also checked every few minutes while you are at a Nodex window. **Settings > Agents** shows your Codex account and plan, when each Agent's models were last checked, and a button to check them now.
- Your account picture comes back on its own when Nodex opens before your network or proxy is ready. The account button at the bottom of the rail used to keep showing your initials until you restarted Nodex.
- Ask rules in your Claude Code settings now always wait for your answer in **Full access**. A command that matched one was mistaken for a safety check of Claude Code's own and declined after two minutes without an answer.
- Claude Code chats in **Full access** no longer stop to ask you about Claude Code's own safety check. Claude Code holds back a command when it can't rule out a dangerous removal, even one that only reads files, and the chat used to wait up to two minutes for you. The command is now declined at once and Claude is told why, so it rewrites the command and carries on, or leaves a risky removal for you to run.

## [0.6.9] - 2026-12-19

Live Aerial view and multiple heartbeats

### Changed

- Selecting a chat or subagent in **Aerial view** now shows what it is actually doing. The bar along the bottom gives its latest words as it writes them, then what it is doing right now: the command it is running and for how long, the file it is editing, the subagent it is waiting for, or the heading of what it is thinking about. When it keeps a to-do list, a row of cells shows how far it has come. A subagent that has come back shows the words it came back with, or why it failed.
- A chat can now hold several heartbeats, so one conversation can keep a morning plan, a midday check and an evening review together, with all of their context in one place. The chat's summary lists each heartbeat with when it next runs, pauses or resumes one from its row, and adds another with **Add heartbeat**. Heartbeats that come due together take turns instead of interrupting each other, and Agents check a chat's heartbeats before adding one so they update the matching one rather than starting a duplicate.
- With the sidebar hidden, resting the pointer anywhere on the navigation rail now brings back the sidebar you were using, so you no longer have to find its small button. Hovering another destination still previews that destination's sidebar, and moving across empty rail keeps whichever sidebar is showing; the destination you are previewing stays highlighted on the rail. Sweeping along the rail to the controls at its foot does not flash the sidebar open, and Customize now previews its sidebar on hover too.

### Fixed

- A chat that stops to wait for CI, a review, a merge or a time no longer notifies you or turns unread at that moment, since nothing is needed from you yet. It stays in **Working** with its hourglass, and you hear from it once, when the Agent has picked up the result and finished, or sooner if it asks you something. The same now holds for a turn that ends while delegated work is still under way. If Nodex cannot wake a chat when its wait ends, the chat comes back to you unread and you are told on your desktop and phone, instead of it quietly dropping out of **Working**; its summary keeps the wait under **Waiting** with **Wake again**, which hands the chat the same result once more.
- Choosing another Project for a new chat no longer leaves an empty **New chat** behind in the Project you started from. The chat itself moves to the Project you pick, with what you have typed and attached, so it shows in the sidebar where it will run and sending starts that same chat. Choosing a folder after **Don't work in a project** works too, and a chat you have not started yet can be moved from its sidebar menu's **Project** submenu like any other chat.
- Antigravity models that Google turns on for your account now show up in the model picker within an hour. Before, they only appeared after you signed in again or started an Antigravity chat.
- Nodex now finds new versions while it stays open, instead of only when it starts. With **Check automatically** on in **Settings > About**, it checks once an hour and downloads an update in the background, so **Restart to update** is ready without quitting first. Waking your computer catches up on a check missed while it slept, a moment after the network returns.
- Reopening a chat now brings its history up to date in one step. Returning to a recently viewed subagent also keeps its conversation visible while Nodex checks which actions are available.

## [0.6.8] - 2026-12-15

Faster chats and quieter GitHub updates

### Changed

- Chats in your personal Space reopen faster, even after restarting Nodex. Switching chats highlights the new chat immediately and gets the composer ready for typing sooner. Long chats open at the right width when you return from the Inbox. Nodex shows a saved copy of recent chats while it catches up on new messages and keeps working chats up to date in the background. When you step through chats quickly with `⌥⌘↓` or `⌥⌘↑`, only the chat you stop on opens.

### Fixed

- Reopening a Browser tab restores your place and Back and Forward history without showing a false load error. If the history cannot be restored, Nodex opens the saved address automatically.
- Older GitHub events no longer show **Starting** indefinitely in Automation history. When no run record is available, **Matched** shows why the event triggered the Automation.
- GitHub polling now catches up without waking old chats for past merges and closures. Nodex updates work and summarizes older events in Activity. New comments and outstanding review requests still reach the chat. Nodex records only changes, retries failures, and shows when each repository was last checked in **Settings > GitHub**.

## [0.6.7] - 2026-12-15

Faster chats and Agents that wait for CI

### Added

- Chats waiting for CI, a review, a merge, a time or a script stay in **Working** with an hourglass. See what a chat is waiting for or stop the wait from its summary. Nodex wakes the Agent when the result arrives, the deadline passes or the check stops working.
- An Automation can start when a local script reports something new. Print one JSON object with an `id` per line, or plain text for a single record. Nodex skips repeats and leaves the Agent idle when there is no output. The script runs with your permissions even in **Ask first**, which asks before starting the Agent.

### Changed

- Chats in your personal Space reopen faster, even after restarting Nodex. Switching chats highlights the new chat immediately and gets the composer ready for typing sooner. Nodex shows a saved copy of recent chats while it catches up on new messages and keeps working chats up to date in the background. When you step through chats quickly with `⌥⌘↓` or `⌥⌘↑`, only the chat you stop on opens.

### Fixed

- Agents can read Boards, Lists and Data Sources again, and now see what a person sees on them. Their queries failed with an internal error as soon as a View or Data Source held any Page, which also kept Automations that review a Project's Board from reading its work. Each row now carries every selected Property, including Owner and Assignee; option names come with the Property, so tags read as names rather than codes; and Relations such as Waits for list the Pages they point to.
- Automations set to Ask first reach your Inbox again on Profiles that have been in use for more than a week. Each time one came due, Nodex failed to place its message in the Inbox and quietly tried again every 30 seconds, indefinitely, without telling you. Its message now arrives as expected, and if an occurrence still cannot be placed in the Inbox, the Automation's Problem tells you why and the next occurrence runs on schedule.
- Send to chat and the other chat pickers open with their chats at once, and searching chat history stays quick while Agents keep the computer busy. A picker shows the chats it listed last while it refreshes them, and the menus that open it read them ahead. A history search reads only as much history as its results show, stops when typing moves on, and no longer waits on rereading every chat, so its matches arrive in a fraction of the time. The Inbox's chat picker now lists its Project's chats first and then every other chat in a single list.
- Opening a chat from a Page, creating a chat or Page, and changing a Page's properties respond the moment you act, even while Agents keep Nodex busy. A **Linked chats** chip, a chat reference in a Page and a Prompt's **Open in chat** used to wait for up to three checks before the chat appeared, and froze the Page's other controls meanwhile; they now open a chat Nodex already knows at once, show a spinner only while an unknown chat is looked up, and say so when a chat is gone. **New page** opens its Page right away while it is saved, instead of after it was saved and every list refreshed, and **New chat** shows the chat on its way and opens it as soon as it exists. A Page's Status, Assignee, Owner and other properties show the value you choose immediately instead of after the Page was read twice, and return with a message if it could not be saved.
- Chats open promptly again while many Agents are working. Nodex's own checks on running chats could take the place reserved for what you are waiting to see, so opening a chat or sending a selection to one sometimes waited ten seconds or more. What you ask for now has its own room in Agent execution, and reading a long chat's latest reply no longer slows with the length of the conversation.
- Claude Code subagents working in the background now show how they stand as it happens, even when the chat itself has stopped replying. A subagent that had finished could keep its line moving on the Subagents map and offer Stop, and the chat kept counting it as background work, until Claude happened to reply again. A subagent that another subagent started now appears and streams its work at once, and one that Claude resumes on its own shows its work and its end instead of staying behind, or turning back to running after it had finished.
- Database View blocks inside Pages show their rows. A View embedded in a Page failed to load whenever the View held any Page, and showed an internal message instead of the Board.
- Sending images or files in a Codex chat works again on Profiles that have been in use for more than a week. The same failure also stopped **New chat** in the Windows notification area and stopped Agents from organizing sidebar Sections.
- Boards and Lists offer Owner and Assignee in their filter, sort and group menus. The menus left both out, so a Board could not show only your work or group cards by who holds them.
- Whatever you send from a Page — a selection with **Send to chat**, a Prompt, or a whole Page from its card's **Send to chat** — appears in its chat the moment you send it, as a message typed in the Composer does. Sends used to show up only after several seconds when Nodex was busy, because each waited on a chain of checks and refreshes before anything appeared. Now the message takes its place in the chat at once, as the next message, inside the current turn or in the queue, and the menu closes; a Prompt says `Sending…` until the chat has it. Delivery follows in the background, and if it fails the message stays in the chat marked Not sent.
- Pressing **Start** on a Page shows its Agent starting the moment you press it, and linking or removing a Page's chats, pausing and resuming work show at once too. These used to wait seconds for Nodex to prepare the work or re-read lists, longest when the computer was busy, and Nodex kept re-reading pause state and Page details every few seconds in the background. Pages, Boards and chats now refresh only when something they show changes, and a change to one Board card no longer blanks the chat activity of the others.
- Pages with sent Prompts open quickly again and no longer start Agent execution or keep it running just to show each Prompt's status. A Prompt's reply is read when you point at or open its status, and a status that could not be read is read again instead of staying stuck on `Working…`.
- When something goes wrong just as Nodex finishes starting, it now reports the failure and restarts instead of staying open with a window that never becomes ready. A failure at that moment used to leave Nodex waiting for a quit that never came, with nothing in its logs.
- Desktop notifications arrive when a Page needs your turn or a snoozed item comes back to your Inbox, and phones are notified when a snoozed item returns. Nodex could fail to claim these notifications, so they never appeared, and it tried again on every check without telling you.
- Changing settings on Windows no longer fails with "resource busy or locked" when a security scanner is looking at a Nodex file. Antivirus and search indexers often open a file for a moment right after it is written, and replacing it meanwhile used to fail at once, so a settings change or other saved state could be lost. Nodex now waits for the file to be free, everywhere it saves or moves one.
- GitHub polling now recovers when a busy repository falls behind. Nodex records only changes, retries failures, and shows when each repository was last checked in **Settings > GitHub**.
- Settling a chat clears its **Needs your reply** Turn from the Inbox. Use **Settle chat** on a finished or failed Turn and **Undo** to bring it back. On a reply Turn, choose **Mark done** to finish the Page. On your phone, settle from the Inbox, the chat header or a long press in Chats. Reopen chats in **Chats > History > Settled**. Agents can settle Turns on request, and Inbox suggestions can recommend settling an answered question while keeping promised follow-ups visible.

## [0.6.6] - 2026-12-14

Nodex handles your Inbox, chats at a glance

### Added

- Nodex can now handle your whole Inbox with you: its mark in the composer shows how many rows it can take care of, and opening it lists what one **Confirm** will do, such as starting chats, replying to chats waiting on you and marking reports done, with a single Undo. Reviews, questions and chats waiting for a reply now get Nodex's advice too when you ask, and you can tell Nodex in a sentence how to handle the rest. Under **Settings > Inbox** you can let Nodex return Agents' follow-ups, file messages or answer waiting chats without asking, and any Agent you ask can read and decide your Inbox through new Inbox tools and `nodex inbox list` and `nodex inbox decide`.
- Choose which model each Agent runs by default in **Settings → Agents**. Hand-offs and reviews, delegated tasks, Automations and Inbox chats that name no model run that Agent's default, and every **Default model** choice shows which model that is. Until you choose one, each Agent follows its own recommendation, such as the newest model Codex recommends, or DeepSeek V4.1 Flash on a DeepSeek API key.
- Side chats now have their own summary and actions menu. Two buttons at the top of a side chat open a summary of that side conversation, such as its sources and outputs, and a menu with its tab's actions, where you can now also rename the side chat or open it as an ordinary chat that keeps the whole conversation and works without side-chat limits.

### Changed

- **Aerial view** now fits every working chat and its subagents on one screen, so a busy day reads at a glance without scrolling. Each chat is a formation with its lead card and a tile for each subagent at work; a result lands on its lead and folds into the lead's count a moment later, so the room goes to work under way. In a narrow tab beside the Inbox, chats become compact cards that keep their titles and running subagents legible. A chat waiting on you carries the board's one flag: press Space to go to it. Click to select and see what a subagent did last, double-click or press Enter to open it, Z to look closer and F to see everything again; finished chats fold into Recent along the bottom.
- Every Automation run now shows up in its history with what became of it, including runs that never got to start a chat, and a failed run says why and offers the one fix. When an Automation fails, its owner's **Inbox** shows one Problem for it until it runs again or is changed, and an Automation that can't start, for example because its model is off in **Settings > Agents**, says so before its next run. Runs now tell you only when they find something worth your attention, so routine checks stay quiet; choose **Every run** under Notifications to hear about each one.
- Forking a chat now brings its side panel along. The fork opens with the same tabs, groups and layout beside it, so the Pages, files, Browser pages and terminals you were working with are already there. A fork in a new worktree opens its files from that worktree, and its Browser pages and terminals are its own, independent of the chat it came from.
- Mini no longer keeps a card up for every chat that is working. When a chat you started says how it will go about your request, Mini shows that for a glance, long enough to read it, then lets it go, with **Stop** and **Reply** to set it straight right there. Cards now stay only for what needs you, failed or finished, and the stack or the Nodex mark lists the chats still at work when you want them. Set to **When active**, Mini stays off screen while chats simply work and comes back with their news in place of a system notification.

### Fixed

- Accepting work now takes effect the moment you click **Accept**: the chat leaves your open chats for the top of the Settled shelf and its Page shows Done right away, instead of a few seconds later once the Undo window ended. Undo still puts everything back exactly, and the review no longer flashes back for an instant when the accept goes through.
- Claude Fable 5.2 now offers Fast, and older Claude models no longer show a Fast toggle they can't use. Each Claude model's Fast toggle and effort levels now follow what your Claude Code reports for your account and platform, so Fast appears wherever Claude Code can run it.
- New Codex chats start on GPT-6.3 Astra when your account offers it, as 0.6.5 announced, instead of GPT-6.2 Astra. Nodex now follows the default model Codex itself recommends, so when Codex recommends a newer model, new chats start on it without waiting for a Nodex update.
- While Codex downloads after an update, Nodex shows the download instead of asking you to sign in again. The Codex slot at the foot of the rail traces the download and shows your account as soon as Codex is ready, and a Codex chat says `Installing Codex…` with its progress instead of reconnecting. Codex and Claude Code now install before Desktop Tools, and the add-on a chat or sign-in is waiting for goes first.
- Fast follow-ups keep the action you chose while an Agent is starting its reply. Steered messages appear in the thread right away. If the original reply has ended by delivery time, the message joins the current reply or starts a fresh one ahead of the queue. Stop reaches a reply that is still starting and cancels follow-ups waiting to join it. Pause marks steers waiting to be sent as Not sent. Queued messages appear after a short pause and keep their previews and actions in place as they save.
- Chats no longer keep waiting on you for a question you've moved past. When you write your own message instead of answering an Agent's optional question, the question is put away: the chat leaves your Inbox and the sidebar stops marking it as waiting. Questions that were already answered or dismissed no longer linger either, including ones from delegated tasks that you could neither open nor answer.
- Agents working in Nodex write far less to disk and spend less time compiling database queries, so long sessions no longer slow down the rest of your computer. Each update to a chat now writes only what changed instead of rewriting the item and every index on it, frequent queries stay compiled instead of being prepared again on every run, temporary database files no longer pass through the disk, and chat search re-indexes only the messages and commands that changed instead of the whole chat.
- Nodex no longer stops itself when your computer is under heavy load. A slow answer from its local data service used to be treated as an unrecoverable error, which closed every window, stopped running chats and waited behind a dialog until someone clicked Quit. Nodex now waits for the service and reconnects. If a genuine failure does stop it, Nodex restarts on its own, running chats pick up where they left off, and the window says when and why it restarted. Packaged builds also keep a small local record of warnings and errors, so a failure always leaves evidence on your computer.
- Nodex opens again after an update if Pages with colored or highlighted text prevented startup. It rebuilds affected previews and plain text without changing your Pages or their edit history.
- Nodex no longer keeps writing to disk when it cannot remove a finished Page's checkout. Completing or canceling a Page removes its idle checkout, and when removal could not finish, Nodex tried again several times a minute, recording every try in the Page's chats for as long as it ran. A failed removal now waits a minute before trying again, doubling up to an hour, and starts over at once when the Page changes again.
- A side chat that is working now shows on its chat in the sidebar, and its reply no longer goes unnoticed. While a side chat works, its chat's row shows a quiet spinner, and its own tab and its row in the chat's summary show a spinner too. A reply you haven't seen marks the chat unread and puts a dot on the side chat's tab. If you closed the tab, it comes back when the reply arrives or when you return to the chat.
- Codex, Claude Code and Desktop Tools no longer fail to install on Windows with "Nodex could not install this component" when the computer is busy. Securing their folder starts a small helper, and on a freshly set-up or heavily loaded computer it could take longer than Nodex allowed, so the install stopped until you retried it. Nodex now waits for the helper, and when it does fail, the log says why.
- Updating Nodex on Windows no longer fails when a security scanner briefly holds one of its files. Antivirus and similar tools often open an app's executables just as it closes, and an update used to give up after a few seconds with "Nodex could not remove its installed files". The update now waits for them to finish. If another program keeps the installation busy, the installer log names it.
- Agents start again right away after Nodex was force-quit, crashed or stopped by an update. A run that ended without closing cleanly could leave its Agent work claimed, and on Windows the next start sometimes failed with "Nodex could not initialize the application". That claim now ends with the process that held it, and Agents also shut down cleanly when the Desktop disappears underneath them.

## [0.6.5] - 2026-12-12

GPT-6.3 Astra and Persistent Codex chats

### Added

- Codex chats can choose Persistent, which keeps Codex working on a long-running task until it is done. On models that offer it, such as GPT-6.3 Astra, it waits past the effort track as a loop of its own; choosing it again returns to the level you had.
- Codex chats can use GPT-6.3 Astra, OpenAI's newest Astra model, and new Codex chats start on it when your account offers it. A Codex executable you chose in **Settings → Agents → Codex** needs 0.177.1 or newer to list it; older ones show which update unlocks it.

### Changed

- Claude chats need Claude Code 2.1.326 or newer. When the Claude Code you selected is older, the composer and **Settings** name the version to update to before a chat starts, instead of the chat failing to open.
- Sending a message now feels immediate and keeps you with the reply. Your message rises into the conversation from just above the composer as it fades in, its Thinking line fades in beneath it, and a conversation you were following stays at its newest content as the reply streams in, rather than lifting your message to the top of the window. Sending while you read a little way up reveals just your new message, and sending from further back in the history leaves your place untouched.

### Fixed

- Large images now reach your Agent instead of stopping the message with a size error. A full-screen screenshot, a big GIF or a photo of up to 64 MB attaches the same way whether you paste, drop or pick it, or send it from your phone or Mini. Your Agent works with your original: an image you drop from disk is handed over by its real path, Codex and Claude Code fit the picture for their own models, and other Agents see a fitted copy and are told where the original is. An image over 64 MB is turned away as you add it, with its name and the limit, rather than failing when you press Send.
- Claude Code replies show why Claude could not start, including an expired organization sign-in or a conversation that could not be reopened. If Claude cannot check a tool call in Auto mode and ends the reply, Nodex shows the failure and its cause.
- Delegated tasks now finish when their reply ends, even if they leave a dev server or another process running. The result lists the background work the subagent left running, and a later reply prompted by that work arrives as a new result.

## [0.6.4] - 2026-12-11

Solo and mute Projects, faster updates

### Added

- Solo and mute Projects straight from Attention view, the way a mixer solos and mutes its tracks. Turn on **Solo and mute switches** in the Projects heading's options, then hover a Project and press **S** to show only it in Home or **M** to hide it. A lit switch stays in view and turns off with a click, and releasing a solo brings back the Projects you had muted rather than every Project; Shift-click **S** to solo several together. The switches appear when the sidebar has room for them. `Show only this project` and `Hide from Home` in a Project's menu now solo and mute it too, so a Project you hide stays hidden while new Projects still show up in Home.

### Changed

- App updates on Mac and Windows download much faster where GitHub is slow, because Nodex now fetches them from its own download host at Cloudflare's edge. Every update is still checked against its signature before it installs.

### Removed

- **View options** in Attention view no longer sets **Projects per row**. Projects always list one to a row, which leaves room for each Project's name, Inbox count and actions.

### Fixed

- Fixed faded copies of buttons and labels lingering in the sidebar on macOS after the pointer moved on. A window that opened large, or with Reduce transparency on, could leave them behind once its translucent material returned.
- Fixed Agents being unable to delegate tasks after a chat switched to another Agent and back. The returning Agent keeps its own connection to Nodex's tools, Claude and Codex are no longer refused a tool call just because Nodex could not tell which reply made it, and an Agent that cannot delegate is told the real reason instead of being told delegation is allowed. Switching Agents also releases the previous Agent's session once it is idle, rather than keeping it running for the rest of the chat.

## [0.6.3] - 2026-12-08

Antigravity chats reach every Nodex tool

### Fixed

- Antigravity setup now explains when the downloaded runtime needs 4 KiB memory pages or IPv6 support, even if it exits before the startup handshake finishes.
- Clicking a chat in the sidebar now puts the cursor in the message box even when its preview is open.
- Undo and other notification actions stay available under the pointer when another notification disappears.
- Pasting immediately after clicking a new position in a Page now uses the new caret. Previously, a second paste could replace the Block you had just pasted.
- Clicking Show less in a long sidebar list keeps the button under the pointer even when the last animation frame is delayed.
- Antigravity chats can now reach every Nodex tool, including delegating tasks to other Agents, reading and writing pages, and the browser. Nodex gives Antigravity its essential tools directly and lets it find and run the rest with `tool_search` and `tool_call`, and delegating a task no longer asks the Agent for a Run ID.
- Fixed fast-loading pages sometimes disappearing from the Browser just after opening.

### Security

- Mermaid diagram previews and exports now use DOMPurify 3.5.1, which fixes two issues in how the sanitizer handles template expressions.

## [0.6.2] - 2026-12-03

Import your notes and guide your Agents

### Added

- Everything your Agents are told on every turn now lives in one place, **Customize → Instructions**. Switch on **Hand off work to Codex** and Claude or Gemini chats hand backend, tests and exploration to Codex while keeping UI, copy and the final review; pick the Agent, model and reasoning effort, move kinds of work between **Hands off** and **Keeps**, or rewrite the exact text Agents receive. Add a hand-off to any Agent you have set up, such as DeepSeek for research, an **Independent review** before a change is reported finished, or instructions of your own for the Agents you choose. The same page lists the `CLAUDE.md`, `AGENTS.md` and `GEMINI.md` files each Agent reads, from its home and the Project's folders, and edits them in place; open **Nodex guidance** to preview what an Agent receives, including the instructions Nodex adds. Everything Customize lists, instructions, their files, skills and plugins, opens beside its list, so you can edit one while picking the next, an instruction, file or skill also opens beside a chat, and the command palette finds instructions and their files. Turn any instruction on or off from Customize's sidebar, and the rail entry is now named **Customize**. Customize follows links the way your Agents do: a `~/.codex/AGENTS.md` that links to a shared `~/.agents/AGENTS.md`, or a skill linked into `~/.claude/skills` from `~/.agents/skills`, shows and edits the file or skill it leads to, with every Agent that reads it. Skills now cover the shared `.agents/skills` folders and the folders Antigravity and OpenCode read, and a Project without `CLAUDE.md` shows Claude Code reading its `AGENTS.md`.
- Databases can hold collections such as reading lists and recipes without giving every Page a workflow stage. Remove Status in Database settings to turn a Data Source into a collection, or restore it to track work again.
- Bring your notes from Obsidian, Notion, Evernote or any folder of Markdown files into Nodex, and keep working on them with Agents. Choose a source in **Settings > Import**, the Library's new menu or the command palette, or drop it onto the sidebar, then review what will arrive before importing. Folders become nested Pages, collections can become Databases with typed Properties, attachments become Files, and links between notes keep working as Page mentions. The import runs in the background, leaves the original files untouched, and reports anything that didn't come across exactly, with a way to ask an Agent to tidy it up.
- Home can show just the projects you are working on. Hide a project or show only that one from its menu in the **Projects** list, or pick several from the list `⌥⌘K` opens; hidden projects fold into one row that still tells you when they need you, and brings them all back. Both sidebar arrangements, the Settled shelf and page, the Inbox entry and New chat follow your choice, `⌥⌘0` switches between every project and your choice, and each window keeps its own. In Attention view, projects now sit two to a row, **View options** sets one, two or three, and you can drag them into the order you want.
- Connect either or both WorkBuddy sites in Settings → Agents. Each connection shows its own models, rates and available balance. Zero-rate models appear automatically. Enable a paid model at its displayed rate when you want to use it. Each chat checks its chosen rate before sending.
- Claude Code chats can now suggest your next message. In Claude Code and Codex chats, press **Tab**, **→** or **Enter** to edit a suggestion before sending, or **Esc** to dismiss it for that turn. Turn suggestions off in **Settings → Chats → Show predictions**.
- When Nodex is in Chinese, credits now come with yuan: **Settings → Account** shows what ¥1 buys at a live reference rate, an estimated yuan price under each Top up tier and the yuan value of your balance, and **Model prices** can switch between credits and yuan. Top up also names the payment methods Checkout accepts, such as Alipay. You are still charged in US dollars; yuan amounts are estimates.

### Changed

- A message can now go to work in any Project, whichever Inbox it waits in. Handling it yourself starts its chat in the message's own Project, and you can choose another Project or none, or send it to any chat, with that Project's chats listed first; the message's Page moves with its work. On the phone, `Start chat` on a message starts in its own Project, and a Project chosen there applies to that message alone. Suggestions still keep a Project's messages in that Project.
- Nodex Accounts now offer GPT-6.2 Astra and replace GPT-6.1 Sol with GPT-6.2 Sol. Settings and the model picker now follow changes to your account’s models without restarting or updating Nodex.

### Fixed

- Pages created from Nodex Markdown or imported notes now display inline text colors and highlights in the editor. Previously saved colors are visible when those Pages are reopened.
- An API key on your own endpoint now connects on Claude Code when its URL ends in `/v1`, such as `https://gateway.example.com/v1`. Claude Code adds `/v1` to every request itself, so the check asked for `/v1/v1/models` and the connection failed, or saved and then failed every conversation. Nodex now reads the URL as the endpoint's root, and connections you already saved this way work too.
- Nodex now finds GitHub CLI installations from your login shell when you open the app from Finder. If you already signed in to GitHub CLI, Nodex can use that account without asking you to reconnect.
- Starting a new chat from the Library Inbox now works for a message that belongs to a Project: the chat starts in that Project instead of failing with "A chat started from a Project's Inbox runs in that Project".
- Existing-browser control on macOS can connect to the ChatGPT extension again. Nodex now reaches the extension's native host from a child of its signed Node runtime, which is the process lineage the host trusts, so Browser Use works in the production app instead of the host closing the connection after the first request.
- Control of existing browsers no longer stops at **Registered elsewhere** when another app or Nodex Profile has registered the ChatGPT browser extension's host. When that host carries the same trusted signature, Nodex leaves the registration in place and uses it, on macOS and Windows. Nodex asks before replacing a registration only when it can't verify the host. Nodex also cleans up host registrations and older host copies that no longer belong to anything.
- After you switch a chat to another Agent, the new Agent can use Nodex's tools again. Before, if the chat's previous Agent was still running in the background, the new one's calls to tools such as delegating tasks or reading Pages failed with "This MCP client has no captured execution identity".
- Agents now find browser control on their first try, including Codex chats that use your own API key. Ask any Agent to open a page in the in-app Browser or in your own Chrome, Edge, Brave, Opera, Vivaldi, Dia or Arc, and it goes straight to the Browser skill instead of searching your computer for a way in. Chats that run on another computer, or where browser control isn't set up, now say why.
- Closing a Browser tab or quitting Nodex with Browser pages open no longer throws a desktop error during cleanup.
- Nodex discovers reasoning choices when you connect a custom Responses gateway and keeps the level you select across sends. Hover over a sent message to see its model and any explicit level.
- Opening a chat from the Inbox while its Agent starts no longer leaves the chat stuck on the starting screen. The conversation appears in the same window as soon as it is available.
- Self-contained interactive replies now open offline and keep their original content when the source file changes. Nodex retries stalled replies and can show a recent preview while interaction returns.
- Built-in Database Properties, workflow stages and priorities now follow your display language. In Simplified Chinese you can search for them by either label. File activity also follows your language and groups related reads and searches across Agents.
- On macOS, models connected through a Nodex Account or API key now use your fixed system web proxy when you haven’t configured one in the environment. This fixes repeated connection failures on networks that require a proxy.
- Expanded tool results are readable in light mode again. Previously, the output and Copy button could appear white on white.

## [0.6.1] - 2026-12-01

Lighter chats and complete draft recovery

### Changed

- What's new now shows pictures of what changed. A change that comes with one shows it under its text, in light or dark to match Nodex, and clicking it opens the picture full size, where **View on the changelog** leads to that change's own page.

### Fixed

- Browsing through many chats no longer makes Nodex use more and more memory. Chats, Inbox views and Terminals you leave are released instead of lingering in the background, including the history of Codex chats that stay in the list, and image previews share a bounded cache, so a window that has visited dozens of long chats returns to its usual footprint.
- Nodex no longer keeps the computer busy while you are idle or while Agents are working. Chat lists update only the chats that changed instead of reloading for every streamed step, chats that have finished stay quiet after a restart, paused and held chats are checked only when their hold changes, busy Terminals send their output in batches, and a session that has run for hours no longer slows down as it ages.
- Long Agent replies and long thinking no longer slow Nodex down or fill your disk as they stream. Nodex now saves only the new text of each update instead of the whole reply again, so the space and work a reply takes grow with its length; a half-megabyte stretch of thinking that used to write over 600 MB now writes about 8 MB, and a reply cut off by a crash still keeps everything saved before it.
- An unsent chat draft now comes back whole after you quit and reopen Nodex, not just its text. Reply text you added to the chat with your comments, code-review comments, files and Goal mode return with the draft alongside its words and images, even a comment you were still typing. A draft with no text, such as one holding only your comments on a reply, now shows as unsent in the sidebar, and its hover card shows your first comment.
- Agents start again on computers whose `NODE_OPTIONS` sets an option Nodex's Node rejects or loads a preload it cannot find, and Desktop Tools JavaScript and Nodex's tools in ACP Agents keep working there too. Before, every Agent failed to start and Nodex reported only that startup transport failed. The commands your Agents run still receive your `NODE_OPTIONS` unchanged.

## [0.6.0] - 2026-11-29

Mini and Claude Code workflow runs

### Added

- A chat whose worktree is gone can keep going in the Project folder. When its working directory no longer exists, the composer says so before you send and offers **Work locally**, which continues the same chat, with its history, in the Project folder; a worktree that was cleaned up with a snapshot also offers **Restore worktree**. A message that couldn't start because its directory was missing is sent once the chat works locally or its worktree is restored, and **Continue in** › **Local** in the summary panel does the same move.
- Agents can see which of your chats are working, waiting for you, snoozed, unread or settled, and list them in the sidebar’s attention order.
- Bring your Codex and Claude scheduled tasks into Nodex from **Settings > Import**. Each arrives as a paused automation in the project for its folder, with its runs from the last 30 days; Codex notes become its runbook, and setup can bring them in alongside your projects.
- Nodex can open at login. Turn on **Settings > General > Open at login** and Nodex starts in the background without opening a window, so the Mini shortcut is ready as soon as you sign in.
- Screenshots and other images an Agent's tools return now open full size when you click them in the chat. The viewer zooms, pans and downloads, and moves between the images of one tool call with the arrow keys; right-click an image to copy it, add it to your message or open it in a tab.
- A chat now shows what its Agent left in your Inbox, and you can hand it straight back. Each follow-up appears beneath the reply that raised it and under **Follow-ups** in the chat's summary, with where it stands now: waiting, sent to a chat, in Todo, or done. **Continue here** gives it to the same chat, and **Fork** starts a fork of that chat to work on it with the same context, from the chat or from the Inbox.
- GitHub issues and pull requests now open as native tabs where you can review and land the change. With GitHub connected in **Settings → GitHub**, a link to an issue or pull request in a chat, a Page or the Inbox opens beside your work and shows its state, checks, reviews, description, activity and changed files, plus the Pages and chats linked to it. Attached images and videos display inline, including in private repositories your account can access. Review the change there: comment on lines in **Files**, alone or in a pending review, reply to and resolve conversations, mark files viewed, then approve or request changes. React, edit or delete your comments, edit the title and description, filter activity to people's comments, and merge now or when ready. Add a comment, a conversation, every open comment or every failing check to a chat's draft for an Agent to address. Your browser shortcut and the link menu still open GitHub itself.
- Mini keeps your chats in view over any app and starts a new one in a few keystrokes. Press **Shift+Option+Space** anywhere to type a request: Enter starts a chat in the Project you picked, and **Cmd+Enter** saves it to your Inbox instead. Choose **Show Mini** in the account menu to keep a small dock on your screen with a card for each chat that needs you, failed, finished or is working. You can answer a question, approve, accept a review, reply or stop right on the card, and drag Mini anywhere. Hold ⌥ when dropping it to snap to a corner or edge. Using Mini never pulls Nodex forward, and it stays where you put it while you work in Nodex too. Mini's cards stand in for system notifications and leave the way they do: a chat you are looking at in Nodex has no card, and once you have seen what a chat asked or how it ended, its card stays away until there is something new. **Settings > General > Mini** chooses whether it shows only while something is happening or always. When an agent uses your computer, **Send to Mini** on its live preview docks the previews beside Mini so you can watch from any app. Type `/mini` in a chat to show or hide it.
- Page Files and inline attachments can now be revealed in Finder, ready to drag into another app or open with one. **Reveal in Finder** (**Open in Explorer** on Windows) shows a read-only copy of the File under its own name, which Nodex clears once it has gone unused for two weeks. Use **Save a copy** to keep an editable copy. The File menus also show an icon beside each action.
- Links now show where they go. Every web link in chats, the Inbox and Pages starts with its site's icon, and a link to a GitHub pull request or issue shows the thread's live state; written as a bare URL, it reads as the pull request's number and title instead of a long address. Icons for sites Nodex doesn't draw itself come from Google's icon service, which receives only each site's domain; **Website icons for links** in Settings → General turns that off. Links to this device and private networks never leave it.
- Choose what does a message's work right beside Send. The Inbox and Mini composers now name a model the way a chat's composer does: leave it on **Auto** and Nodex picks a model for each message it routes, or choose an Agent, model and effort for this message alone. The choice becomes the message's Assignee, so whichever chat takes the work, started now or from a suggestion later, runs on it, and **Set as Inbox default** keeps it for the chats the Inbox starts. The same menu shows which model writes your suggestions and lets you change it, and Mini can now start a chat in a new worktree.

### Changed

- Scheduled automations no longer add a chat to your project every time they run. Each run's chat stays with its automation in **Automations**, and joins your chat list once you or your agent reply in it.
- Type when a snooze should end, such as `fri 3pm`, `in 2 hours` or `明天下午3点`, after choosing **Custom…** in any Snooze menu. The same dialog now pairs a calendar with a list of times, keeps past days and times out of reach, and says when the item will come back before you confirm.
- The window has a calmer layout: the navigation rail and sidebar now share one column down the window's full height, and your content fills the rest of the window edge to edge. Each pane's title and tabs sit in the titlebar row above it, with a quiet line between panes; Back and Forward move to the end of the sidebar's titlebar row, and tabs grow wider before they start to shrink. Settings follows the same style, with flat rows instead of cards, Search at the top of its sidebar, and buttons, pickers and switches that match the rest of the app; Back in the titlebar, Escape or the rail takes you back to where you were.
- Choose where an Inbox chat works right on its suggestion. The menu beside **Start chat** now holds **Use a worktree** under the model, so one message can start in a worktree or in your checkout without rewriting its dispatch. The decision shows **Worktree** or **Local** whenever a message differs from your Inbox setting, its tooltip says where the chat will work, and **Set as Inbox default** keeps both choices for every new Inbox chat. A chat without a Project, or in a folder that is not a Git repository, is no longer offered a worktree it cannot use.
- A New tab's search now fills the page with what it finds. Start typing and **Open** and **Recents** give way to matching pages, databases, canvases, tools, open tabs and a web search, right under the field; Escape brings them back. Every page shows its Status, so active work stands out, and a match inside a page shows the sentence it came from. Before you type, press ↓ to move from the field into **Recents** and Enter to open one. **Open page…** is no longer a New tab tool, since the search opens pages directly; it stays in the panel's `+` menu.
- Imported chats go to the Project for their working folder. Nodex creates Projects for eligible folders as needed. Use **Sort chats into projects** in the Chats sidebar menu to organize chats you already have.
- Renaming a Project now renames its primary Database and Canvas while they still use their default names. Older primary Databases named “Cards” and primary Canvases named “Canvas” now use their Project’s name.
- The sidebar's Snoozed list now says when each chat comes back. In Attention view, a snoozed chat ends its row with its return: a time today, **Tomorrow**, a weekday or a date. Chats returning after tomorrow fold behind one quiet row, such as `2 later · Mon – Dec 8`, until you open it. **View options** now stays visible beside the first list's heading, and its new **Previews** sets how many lines rows in Pinned, Active and Working give to what each chat is about: **Two lines**, **One line** or **Off**. Snoozed and settled rows keep to one line.
- The sidebar's **Arrange by attention** is now called **Attention view**, and it introduces itself. While your chats sit under their projects and two of them wait on you at once, a tip beside the toggle says what the view does. It goes away for good when you dismiss it or turn the view on, with the toggle, `⌥⌘U` or **Toggle Attention view** in the command palette, and **Settings > General > Show tips** turns it off with every other tip. The view now opens with your projects, right beneath the Inbox that counts them all, since each project there is its own Inbox; every project in the sidebar marks when something in its Inbox waits for your answer, and in Attention view sums up its chats only while you're showing another project.
- A ready Nodex update now waits at the foot of the rail instead of in a banner over your work. The round button fills while the update downloads; hover it to see the version and what it brings, then click it to restart and update, or choose **Later** to hide it for an hour.
- Messages that Agents, GitHub and Automations leave in your Inbox now read as briefs: their title, then the first three lines, with **Show more** to read the rest in place, so a report no longer fills the whole Inbox. Nodex's suggestion for such a message is now a one-line note on what the chat should do, since the chat receives the message itself, and Agents lead their messages with the point, in your language.
- Insights now opens on your Skyline and Receipt cards, ready to share. Both follow the period and agents you pick on the page. Hover a card to copy it, save it as a PNG or post it on X, and add your name, hide the cost or switch between dark and light cards right below them. Both cards name the agents they counted and show `npx nodex-card`, so anyone who sees yours can make their own, and the Receipt leads with what your usage is worth at API list price.
- The Windows installer and each app update are about 70% smaller. Desktop Tools download in the background when Nodex starts, Codex and Claude Code download the first time you use them, and later updates download a Component again only when it changed. Manage them in **Settings → General → Add-ons**, where you can remove any of them to free up space; after you update from an earlier version, Nodex downloads Desktop Tools once, and Codex and Claude Code once if you already use them.
- Every picture an Agent looks at now shows right on the step that brought it back, whichever Agent and tool it was. A file it viewed reads as **Viewed** and the file's name, a screenshot a script or browser tool takes sits beside that step, and a folded run of work shows its pictures on its summary line, on the desktop and on your phone. Hover a picture for a closer look, or open it to move through all of them full size.
- Audio in a chat now plays in one player wherever it appears: in a reply, in a tool's result and in a file preview. Each clip shows its name and format with Play, a seek bar and its length, and its menu copies the path, reveals the file, saves a copy or changes the playback speed. Starting one clip pauses whatever else was playing, and every Agent now knows it can show you an audio file by embedding its path, as in `![voice](/path/to/voice.wav)`.
- Desktop Tools and Document Tools download much faster where GitHub is slow, because Nodex now fetches them from its own download host at Cloudflare's edge. If that download is unavailable or interrupted, Nodex switches to GitHub and continues where it stopped, and both sources are verified against the same pinned checksum.
- A Claude Code workflow now opens as a run: its plan of phases, each with the agents that worked it, instead of a chat holding its script. The transcript shows one row for the launch, with the phase it is on and a rail that fills as each phase's agents finish; the Subagents map and list show the run as one subagent. Opening it lists every declared phase from the start, opens the ones still working or failed, and shows each agent's state, answer or error, retries, tokens and time. Members open in read-only conversations as soon as they appear, even after the launching reply ends. Each conversation shows the agent’s thinking and tool use, and Back returns to the run. The completion report opens the run and shows its final phase counts. The result and the script it ran follow the plan, and Stop ends the whole run. Imported Claude Code conversations also show their workflow runs and saved member transcripts.

### Fixed

- Nodex keeps new worktrees out of system temporary folders, where the operating system can delete them automatically. Profiles with a temporary worktree root fall back to the default.
- Nodex shortcuts keep working while a page in the Browser has focus. `⌘L`, `⌘T`, `⌘W` and `⌘N` always reach Nodex, while `⌘K`, `⌘F` and other shortcuts a page may use for itself reach Nodex when the page leaves them alone. Annotation keys stay with the Browser you are annotating.
- The composer keeps the cursor after you send, so a follow-up can be typed straight away. This also holds when you queue or steer a running reply, save a queued edit, branch into a new chat, or switch the chat between split and full view. Pressing Escape in an empty composer moves the keyboard to the conversation, where single-key shortcuts work.
- Members can reply in chats that run on their Team Space host, answer the questions those chats ask from a joined desktop or phone, and open images in the conversation.
- Hosted Agents can report work ready for review as soon as their chat resumes.
- The cursor now lands where you will type next. Opening a chat from the sidebar, the command palette, a notification or a chat shortcut puts it in that chat's composer, as does the chat that takes the place of one you settle, snooze or archive. Back and Forward return it to where it was, and closing a tab, Settings, Find or Quick Capture hands it back instead of losing it. Opening a Project focuses its Inbox only when the Inbox is what it shows.
- Library search finds titles like `Équipe` whether you type `Équipe`, `équipe`, or `equipe`. This applies to Database and Canvas results in New tabs, the Space home list, and the Pages tab picker.
- Nodex now prevents moving a Database into one of its own Pages or moving a Page into a Database it contains. Move pickers hide those destinations, and an affected Database can be recovered by moving it back to Space.
- A narrow Inbox, such as one beside a Page or Aerial view, no longer stacks its views under its tools, where clicking **Activity** could open the Board instead. As the Inbox narrows, its header gathers its tools into **More actions** and then shows views by their icons, keeping the current view's name longest. A suggestion that no longer fits beside a message's icons moves under them, and **How the Inbox plans** moves each label above its value.
- Pages now say where they actually live, however you opened them. A Page in a Project's Database no longer reads "Library" when it was opened from the Inbox, Space or a link. The Page header shows the Databases and Pages that hold it, such as `Atlas DB › Launch plan`, and each one opens on click. Tab tooltips, tabs with the same title, search results and Space lists name the same place, with Space for content at the top level.
- A Page offers the same controls however you opened it. Open its History, delete it, or send content to the chat beside it from the Inbox, a Project, a chat, or Space.
- Renamed Pages show their new titles in search previews as soon as the edit is saved, even when full Page search is unavailable.
- Recent pages show when they were last edited again. **Recents** in a New tab and the Space home list once more show each page's edit time and order pages, databases and canvases together by when they changed, instead of listing every page first.
- Opening an Agent's search in a chat now lists every result it found, chats included. A search that matched only chats used to say `2 results` and then open to nothing. Each Page and chat now opens on click and shows the text that matched, such as the message that mentioned your query.
- Setting up Antigravity no longer ends Nodex's first-run setup before you choose where agents work. Antigravity now installs and signs in right in its setup row, and anything setup sends you to Settings for brings you back to the same step when you leave Settings.
- Chat and panel shortcuts now work while you are typing in a composer, the Inbox or a Page: `⌘N` starts a new chat, `⌥⌘↓` / `⌥⌘↑` move between chats, and archive, pin, unread, settle, snooze, side chat, Browser tab, Files and Review all respond without clicking away first. Dialogs, menus and Terminals keep the keys they use, and AltGr or input-method typing never triggers a shortcut.
- On Windows, `Ctrl+Shift+N`, `Ctrl+J` and `Ctrl+Shift+F` open a new window, toggle the bottom panel and toggle full view again, including from a Terminal.
- In **Aerial view**, the line to a subagent at work moves again, so you can tell work under way from work waiting on you at a glance. Lines held still in every chat that was already working when the view opened, and a result coming back no longer sent its dot home along the line; both now play as they do in a chat's Subagents map.
- Clearing site data from a site's information menu in the Browser now clears only that site. It used to remove cookies and stored data for every site you had visited. Browser options still offers the clear for every site.
- On a desktop that joined a team Space, the sidebar's chat lists load when several of them open at once.
- On a desktop that joined a team Space, replying in the Inbox to a conversation that only its desktop can continue says where to continue it, instead of failing when you send.
- On a desktop that joined a team Space, a side chat you closed can be opened again from its chat.
- On a desktop that joined a team Space, you can stop an Inbox suggestion while Nodex is still working on it.
- On your phone, a conversation connected from a desktop opens read-only and says where to continue it, instead of saying the chat is unavailable.
- Antigravity's edits to larger files now show their diff in the chat. An edit to any file longer than about 8,000 characters said **Diff unavailable**, while the same edit to a short file showed its changed lines. Antigravity's edits, overwrites and new files now show their changed lines at their place in the file, with line counts, like other Agents' edits. Edits made before this update stay without a diff.
- Reading your Antigravity limits no longer risks your Google account. Nodex now asks `agy` for them, the same answer `/usage` gives in a terminal, instead of calling Google's internal quota service with your sign-in, which Google may flag. Limits are read only while the Antigravity usage meter is on: every five minutes while Agents run, when you open its card, and when you turn the meter on. Turning it off in **Settings > Appearance > Usage meters** now stops every read.
- Antigravity replies no longer stay on Running after Antigravity has finished. When its updates stop reaching Nodex, Nodex recovers the reply's outcome and text from Antigravity instead of waiting indefinitely.
- Answering an Agent’s question from the question panel now starts its reply. The reply stays attributed to the person who answered, including in a team Space.
- Desktop logs now include the underlying error message and stack trace when available, making failed operations easier to investigate.
- A Page sent to an existing chat now follows the work that chat does for the Page. A later, unrelated question or failure in the same chat no longer changes the Page’s Turn, Status, or Inbox notification.
- Importing a native chat waits for the source Agent's models to load after sign-in. If the original model is off, the copy uses another model from the same Agent when one is on. If all its models are off, Import directs you to Settings > Agents to turn one on.
- Screenshots that Antigravity's tools take, and pictures in imported Claude Code and Antigravity chats, now stay with the steps that made them instead of going missing or showing up as separate viewed images. An image Codex generates in a chat Nodex runs appears in the reply's gallery rather than as a picture it viewed.
- Typing `---` in a Page now leaves the caret on a fresh line below the new divider, so you can keep writing without pressing Enter first. Choosing **Divider** from the `/` menu does the same, and an immediate Backspace still turns the divider back into `---`. Typing `---` at the start of a line that already holds text no longer deletes that text.
- Dropping a Markdown file from Finder or Explorer into a Page now adds its text right where you drop it, with headings, lists and other formatting intact. Front matter at the top of the file stays as a YAML code block, and a file too large to add directly is offered as an attachment. Other dropped files and folders open the same **Save a Copy** or **Keep as Link** choice a paste does, instead of disappearing.
- A chat you come back to no longer makes you wait several seconds for its Agent to start. Nodex keeps the Agents of your recent chats ready between messages and starts a chat's Agent as soon as you begin typing to it.
- Sending a message no longer waits on a busy computer. Your message leaves the composer the moment you send it and appears in the chat right away; a follow-up you send while a reply is starting waits beside the composer and goes in order. When an Agent takes a moment to start, the reply says so, such as `Starting Claude Code…`, instead of leaving your message on Sending.
- Sending the first message in a new chat no longer pulls you back to it once its Agent has started. Move to another chat, a Page or a fresh **New chat** right after sending and you stay there, while the chat you started waits in the sidebar, already named by your message and showing that it is working. Forks, worktrees and other chats that open once they are ready follow the same rule, and a first message that fails while you are elsewhere offers **Open** to take you back to its draft.
- Plugins opens at once when you come back to it. It shows what it last loaded while it checks for changes, instead of loading placeholders, also when you open it from another Project, after you rename a Project, or after Codex restarts. Pointing at **Plugins** in the app rail starts loading it before you click, and opening it the first time asks Codex for less.
- Audio and video a reply names by a path relative to the chat's folder, or by a `file:` link, now play instead of showing as a broken image.
- Audio a tool returns in an Agent chat now plays instead of filling the step with truncated text. Clips load when you open the step, including in Team Space chats, and one that is too large or in an unsupported format says **Audio unavailable**.

### Security

- `Stop reading history` in Insights now also stops a history read that is still in progress, so Nodex keeps nothing from your Claude Code and Codex history after you withdraw access. Before, a read already under way could keep recording counts and transcript locations after Insights showed the history as forgotten.

## [0.5.15] - 2026-11-26

Aerial view and tables that fit their content

### Added

- See every Agent at work from above. **Aerial view** shows each chat that is working, waiting on you or queued, with the whole tree of subagents it delegated to and how each stands, so you can watch many chats at once. Open it from **Aerial view** in the Inbox header to keep it beside your Inbox, or from a chat's Subagents map; in a Project, opening a chat from it shows the chat in the Agent Dock so the overview stays in view.
- Agents can use your signed-in Dia and Arc profiles on macOS through the ChatGPT extension. For account work, Nodex checks connected browser profiles and your system default, and the Agent explains when it needs to use the in-app Browser instead.

### Changed

- Nodex no longer keeps a hidden conversation of its own: each Inbox suggestion and each event Automation assessment now runs on its own, with only what that decision needs, so suggestions arrive faster and cost far less. In Activity, **How Nodex decided** opens the run behind any of its decisions. Work that finished a turn waiting on you now shows **Needs your reply** in the Inbox and on its card, and reviews, problems and replies notify you directly. **Open Nodex** and **Start Nodex fresh** are gone, as are Nodex's notes on work and the **Managed by Nodex** chat option.
- Tables in Pages and chat now size their columns to what they hold. Short values stay on one line, prose columns take the room the page has instead of wrapping at a fixed width, and many-column tables no longer overflow the page just for having columns; a table that does outgrow the page fades at the edge you can scroll toward. Dragging a column edge keeps every column where it is and moves only that edge; double-click an edge to let that column follow its content again. A table's block menu adds **Fit to page width** and **Fit columns to content**. Tables also take a quieter look: a rounded frame with row rules, column rules that appear while you work the table, and slightly smaller type with aligned figures.
- Your Notes are one click away from every Inbox. **Open Notes** now sits beside **Open Board** from the start, not only after your first save, and **Saved to Notes** offers **Open** to see where the note landed. A Project's Notes page is named after its Project, such as `nodex Notes`, so Notes from different Projects no longer look alike.
- Gemini, OpenCode and other ACP Agents now set their thinking level on the same effort track as Codex and Claude, and the model menu names each level the same way for every Agent. OpenCode's reasoning level is now offered wherever its models are chosen, including the Inbox.
- Subpages open with a click. A subpage now reads as a link to its page, with the page's icon and title; rest the pointer on the icon to expand it in place instead. An embedded page shows its content from the start and stays collapsed once you collapse it.

### Fixed

- Agents can reliably capture built-in Browser screenshots as the panel opens or while the tab is in the background. When a tab cannot produce a frame, the screenshot includes a reason and can be retried.
- On macOS, desktop tool scripts and their child commands now follow the chat’s execution permissions. They get a private scratch directory, and a Full access chat can pass a secret directly from a browser into a command without displaying it or using the clipboard.
- Drags no longer stay stuck to the pointer when you let go over a Browser page. Releasing the mouse over a web page used to go unnoticed, so a panel edge, a sidebar reorder, a text or terminal selection, or an image resize kept following the pointer after the button was up. While you hold the button, web pages now leave the pointer to Nodex, so every drag ends where you let go. A sidebar reorder also clears its drop line when the chat you drag moves elsewhere mid-drag, and a Project or Library item released beside the sidebar stays where it was.
- Plugin skills in Claude Code and ACP chats can now use the scripts, references and assets their plugin ships, as they do in Codex. The Browser and Computer Use skills appear once in a chat, not twice.
- Adding an ACP Agent no longer stops conversations from opening. ACP Agents you already added keep their settings and work again.
- Conversations open again on Windows after you connect an API key, such as DeepSeek or Kimi, or use Nodex credits. Every conversation could fail with “Agent operation could not be completed” until the connection was turned off. The connection now runs with your usual environment, apart from other providers' credentials.
- Dropping a file into chat after canceling a Browser image drag now attaches the file you dropped. The Composer highlights a Browser image drop only while you drag that image over it.
- Managed chats can follow the PR they open from their own branch. GitHub updates reach the chat and pull request milestones move the Page’s Status.
- Followed pull requests send a single CI summary to active work once all checks and commit statuses on the current commit finish. The summary names failed checks and links to their results, while individual check updates remain available in Activity.
- Profiles with snoozed Inbox messages open successfully after upgrading, and those messages keep their scheduled return times.
- A problem with one Agent no longer stops the others. Nodex marks that Agent unavailable with the reason and restores it once the problem is fixed, while other Agents and conversations keep working. If Agent execution cannot start at all, opening a conversation now says so.
- Pages, Views and chats mentioned in a chat now open when you click them, wherever they appear. An Agent's reply, your own messages, tool activity, plans and Inbox messages show each reference under its current name with a preview on hover. A Page opens beside the chat, ⌘-click or middle-click opens it in the background, and a chat reference takes you to that chat, with Back to return. Agents now link the Pages and chats they mention, and a link to a Block scrolls to it.
- Page history stays available after changes made outside a Project. If the timeline cannot load, you can still read the current Page in the preview and retry the timeline.
- Start a new chat or return to an existing chat in your personal Space from the Windows notification area.

## [0.5.14] - 2026-11-25

See every Agent at work in one tab

### Added

- Accept work from the chat where you reviewed it. When a Page is ready for your review, its chat shows the Page and **Accept** right above where you type, so you can decide without leaving what the Agent did; replying instead sends the work back with your changes.
- See every Agent at work in one place. The new **Agents** tab shows each chat that is working, waiting on you or queued, with the whole tree of subagents it delegated to and how each stands, so you can watch many chats at once. Open it from **Agents** in the Inbox header to keep it beside your Inbox, or from **All agents** in a chat's Subagents map; in a Project, opening a chat from it shows the chat in the Agent Dock so the overview stays in view.
- Antigravity chats show running background commands in the Chat Summary. Select a command to follow its live output.
- Create a linked Page, jump to a chat's Project, or change a linked Page's Status straight from a chat's sidebar hover card. Chats without a linked Page now show a **New page** button at the bottom of their hover card that creates and links a new Page titled after the chat and pre-opens it in that chat's right panel without leaving your current view, new Pages created inside any chat now default to that chat's title instead of `Untitled`, clicking the Project row opens the Project Scene, and clicking a linked Page's Status glyph opens the Status picker in place.
- Browse every settled chat on the new **Settled** page. Open it from **View all** on the Settled shelf, the shelf's heading or **Go to Settled** (`G` `E`): it counts your settled chats, groups them by when you settled them, searches their titles and first messages, shows one Project's at a time, and reopens a chat from its row. The shelf itself now says how many settled chats there are and when you have reached the end.

### Changed

- Accepting work gives you a few seconds to undo it, wherever you accept it: the Inbox, the Page, its chat or its row in the sidebar. A chat waiting for your review now offers **Accept** by name on its row instead of the Settle check, and every action on a chat's row names itself when you point at it.
- Agents now leave problems they notice outside their task in your Inbox, so they are not lost. A defect, a recurring friction or a better long-term design an Agent finds while working arrives as a message from its chat, with its evidence and a suggested direction, ready to hand to another chat. The Agent keeps its current change to the task. It sends one only when the finding matters beyond the task and is not already tracked.
- The usage ring now shows when the 5-hour limit, not the week, is what's holding you back. While the 5-hour window has less left than the weekly one, the ring is solid only up to the 5-hour level and fades on to the weekly level, which returns when the 5-hour window resets; a used-up 5-hour window turns only that faded stretch red, so it no longer looks like a used-up week. The card counts down to the 5-hour reset.

### Removed

- Windows releases and automatic updates now support x64 PCs only; Nodex no longer ships a separate Windows on Arm build.

### Fixed

- Antigravity profiles and API key connections now show model switches in **Settings > Agents** as soon as their models are discovered.
- A chat waiting on a long command no longer shows "Stalled · needs you" in the sidebar and Inbox. A build or test that ran quietly for more than twenty minutes, in the foreground or as a background command or Monitor the chat would be woken by, looked like a stall because a command shows no progress while it runs. Waiting on commands no longer counts toward a stall, and the twenty minutes start over once the command ends. An Agent that stops responding is still flagged, even while a command such as a dev server runs beside it.
- **Show more** on the Settled shelf no longer stops after about fifty chats. Chat lists threw away the older chats they had just read whenever any other chat changed, and folded back to their first fifty on every change; they now keep everything you revealed, read on from where they stopped, and offer **Retry** when a read fails.

## [0.5.13] - 2026-11-25

Snooze, settle and organize chats

### Added

- See what is left on an API key. DeepSeek and Kimi connections show their prepaid balance, such as `¥2.90 left`, and a MiniMax plan key shows its five-hour and weekly windows: beside the connection in **Settings > Agents > API keys**, on a meter of its own at the foot of the rail, and in the Inbox's plan. The meter measures a balance against your last top-up and turns amber and then red as it runs low; turn it off in **Settings > Appearance > Usage meters**.
- See what's new in Nodex without leaving the app. **Feedback & community** in the account menu now opens on the three newest releases, each with its headline and date, and a filled dot marks the ones released since you last looked. Choose one to read its release notes in place, or open the full changelog on the website.
- Arrange the sidebar by attention. Turn on the toggle beside Search (`⌥⌘U`) to list **Pinned** chats, then **Active** chats waiting on you, **Working** chats whose Agents are busy and **Snoozed** chats, and **View options** beside the first list chooses which lists show and whether they cover every Project or just one. Each row names its Project and previews what came back, and a chat whose Page waits on you says so first, such as **Ready for your review**. Rows hold still while you point at the sidebar, `⌥⌘↑` and `⌥⌘↓` move between chats, and `⌥⌘A` jumps to the next one that needs you.
- Settle a chat when you’re finished with it. The check on its row, its menu or `⌥⌘E` moves it to the Settled shelf and opens the next chat, and Undo puts it back. **Settle read chats** clears the rest of the read ones at once. A settled chat reopens when you write to it or its Agent needs you; chats also settle after the idle days you choose and when their Page’s work is Done, and on a chat waiting for your review the check reads **Accept and settle**.
- Snooze a chat from the clock on its row or `⌥⌘Z`, until a preset time or one you pick. A snooze can hold a question or an approval until later, and its Inbox item returns at the same time; a new request brings the chat back sooner, and a chat whose snooze ends says **Back from snooze**.

### Changed

- API keys now run on Nodex's built-in Codex. Codex talks to the provider's OpenAI Responses API and knows each model's context window and reasoning levels, such as DeepSeek's Low, High and Max, and connecting a key no longer downloads Claude Code. Choose **Runs on: Claude Code** when connecting to keep using Claude Code, or for an endpoint that only serves the Anthropic Messages API; keys you already connected keep running on Claude Code with their chats.
- Nodex's model guide now covers GPT-6.2 Sol, Claude Opus 5.5 and Gemini 4 Neon, each judged on its own. Inbox suggestions send backend and systems work to GPT-6.2 Sol and can give UI work to Gemini 4 Neon when the Claude budget runs low. GPT-6.1 models and OpenCode's free models no longer carry a guide note, so the Inbox's plan no longer marks free models `Free`.
- Automations that react to GitHub events no longer take a schedule. Each Automation now has one `trigger`: a clock with an RRULE and timezone, or GitHub events, which has no RRULE, timezone or next run. Agents and `nodex automations create|update` put the schedule or event filter under `trigger`, and the old top-level `rrule`, `timezone` and `source_condition` fields are refused instead of silently replaced.
- File search finds files from loose abbreviations. Type the letters of a name in order, like `fileindxmod` for `file-index-module.ts`, or several words such as `palette test`, and the matches come up with the matched letters highlighted. A file named exactly what you typed comes first. `'` matches exact text, `^` and `$` anchor to the start or end of the path, and `!` leaves matches out. Search on this computer and on remote computers now ranks the same way.
- **Remind me** on chats and **Later** in the Inbox are now one **Snooze**. **Wake** ends a chat’s snooze early, the Inbox’s **Snoozed** view lists items by when they’ll return, and pinning a chat lives in its menu.

### Fixed

- Antigravity and other ACP chats that can resume now pick up your installed plugins on a later reply if they opened before Nodex finished reading them.
- An API key connection's chats, assignments, Inbox lines and usage show the provider's own mark instead of Claude Code's.
- Chats started with Claude Code get generated titles again. Nodex titles them with Claude Code's own settings for reaching the model, such as a proxy in its `env`, so a Claude Code that connects through one no longer leaves new chats named after the first 120 characters of their prompt. If the chat's Agent still cannot write a title, another available Agent writes it.
- Titles and Git drafts written with a Codex that uses its own model provider now go to that provider. They used to ignore the provider, endpoint and sign-in settings in Codex's `config.toml` and fall back to OpenAI.
- File search no longer shows matches and then replaces them with "File search is unavailable". Matches stay put, and when a folder can't be searched completely, a line below the results says why: the folder is too large, no longer exists, or Nodex isn't allowed to read it. If search itself stops, select **Couldn’t search files** to try again. A linked folder that points back inside the same folder is now searched only at its real location, so files your ignore rules hide no longer flood the results through the link.
- A subagent that received a follow-up now appears once in the Subagents tab. Before, each follow-up added another row, the map kept showing the finished first turn while the follow-up was still running, and counts such as "4/5 back" counted turns instead of subagents. The subagent's row and card now show the turn it is working on and keep their place, and Stop stops that turn. The chat's Subagents summary and the Composer's agent mentions list it once too.
- A subagent's result arrives once its work is done. A follow-up that delegated more work no longer reports back before that work finishes, a result no longer waits for a follow-up queued behind it, and a subagent woken by its own subagents' results reports the answer it gave after reading them.
- Stopping a subagent now stops all of it. Its running turn ends, follow-ups waiting behind it never run, and none of them reports back to the Agent that delegated it, while turns that already finished keep their results. A follow-up held after you stop a subagent's own chat no longer keeps the parent chat looking busy, and a message steered into a turn that was just starting no longer reports a separate, cancelled task.
- Agent replies keep showing completed paragraphs when the Agent pauses mid-response.
- Sessions an Agent starts in a new worktree on a named branch now start instead of failing with `Worktree worker host message violates protocol version 9`. Saying whether a missing branch should be created or reported no longer breaks workspace preparation.
- Pausing or resuming an Automation that reacts to GitHub events keeps it reacting to GitHub events. It used to lose its event filter and turn into a daily schedule.
- Menus, pickers and previews no longer act on what sits behind them. Dragging inside a List row's Priority or Status picker no longer moves the Page, Undo pressed in a Page's Linked chats no longer reverses a Database edit, closing a Readback's image preview no longer opens its chat, and right-clicking in the Page link picker no longer opens the editor's menu.
- Pinned chats reorder when you drag them, in **Pinned** and in each Project's pinned group. Chats running on Claude Code or another ACP Agent, and drafts, used to ignore the drag or snap back; now every pinned chat keeps the place you drop it in, and pins in other lists stay put.
- On Windows, Nodex finds Claude Code conversations in your Windows user profile even when your shell sets a different home directory. Import and Insights also recognize Claude configuration paths written with Windows home-relative separators.
- Local plugin servers that need the Windows system directory can now start in Nodex, so their tools and plugin apps are available.

## [0.5.12] - 2026-11-24

Plugin tools for Claude Code and ACP

### Fixed

- Claude Code chats can use your plugins' MCP tools. Each plugin server turned Claude Code away with "Invalid lease" as it connected, because Claude Code checks a server before it initializes and Nodex tied the credential to that first check. Plugin servers now accept the chat's credential on every request until the plugin changes or the chat closes.
- Antigravity chats open again. Every message to Antigravity failed with "Nodex application authority is unavailable for this request" while Nodex prepared its plugins. Antigravity now receives your installed plugins' skills and MCP servers like Claude Code and other ACP Agents, and an Agent that hits a problem Nodex can name now shows that problem instead of the same generic message.
- ACP Agents that do not announce HTTP MCP support now get your plugins' MCP servers. They used to receive only the plugins' skills, so tools such as a plugin's local command server were missing from their chats; Nodex now connects those servers the same way it connects its own tools.
- Plugins no longer stop you from sending messages to Claude Code or ACP Agents. Opening several chats at once, or Codex being slow to list your installed plugins, could fail a reply with "Timed out preparing the Session's plugins" until you refreshed the Plugins page. Nodex now keeps the plugins it last read and rereads them in the background, so a reply waits at most a few seconds and starts with the plugins it has, picking up the rest at a later reply. Chats with the same plugins now share one prepared copy of their skills instead of each copying all of them, and a plugin's skills or servers that cannot be prepared are left out without holding up the rest.

## [0.5.11] - 2026-11-23

Google Antigravity and a smaller Nodex

### Added

- See the pages an Agent's web search found. Open a search in a chat to get its results as chips with each site's icon and page title; a chip opens the page. Codex and Claude searches both show their pages, live and when you come back to a chat.
- Google Antigravity is a built-in Agent with its own section in **Settings > Agents**. It starts with a profile that uses the account `agy` is signed in to on your computer, so an `agy` you already use works with no setup. Add a profile for each other account and sign in with Google or connect a Gemini API key, Gemini Enterprise or Agent Platform. Nodex downloads and updates the Antigravity runtime for you, or runs the `agy` you point it at. Chats use the models on your plan with each model's thinking levels, list what Antigravity's subagents did, and its limits sit beside your other usage meters.
- Antigravity conversations, from the Antigravity app or its `agy` command line, can be imported from **Settings > Import** beside Codex and Claude Code. They appear in the same list across every folder, with search, filters and batch import. Each import is a new chat that already shows the full history, including thoughts, commands, file edits and tool calls, and continues as your Antigravity profile. The original conversation stays unchanged.
- Choose which large parts of Nodex stay on your Mac. **Settings > General > Add-ons** lists the parts that install after the app, with a switch to remove each one and get its space back: Desktop Tools (the Browser, your Chrome tabs and Computer Use for Agents), Codex, Claude Code (for Claude with an API key or Nodex credits) and Document Tools (Word, PowerPoint, Excel and PDF files for Agents).
- Run your own Codex. **Settings > Agents > Codex > Codex executable** takes a command or path, and Nodex runs that Codex instead of its own. Nodex shows its version and warns when it differs from the one Nodex is tested with; Desktop Tools stay off in Codex chats while you use it.
- The Subagents tab opens on a map of how a chat's work was delegated. The lead sits on one side and each subagent is a card naming its Agent, model and effort. Each edge takes the color of the harness the work went to and shows whether that work is under way, waiting on you, or back. Subagents that delegate further appear beneath their own card, at any depth. A switch at the top returns to the list.
- Decide whether subagents can hand work to more Agents. **Settings > Chats > Let subagents delegate** sets it for every chat, and the Subagents tab can answer differently for one chat. When it is off, only the Agent you talk to delegates or starts new chats; you can also just ask that Agent to keep a task to itself. Subagents now work on their own task first and delegate only when the task calls for it.
- Your agents work together from the first chat. When setup finds two different agents ready, such as Codex and Claude Code, it says so, and the first task asks one to bring in the other by name: they study your project independently and compare notes, or one builds and the other reviews. You watch the second agent at work in the same chat. Asking for an agent by name works in any chat afterwards.
- Nodex introduces things as you meet them. The first time an agent writes a Page, another agent could give a second opinion, or you start a chat while one is still working, one quiet sentence above the Composer says what it is and offers a way to try it, such as `Ask Claude Code` or `Open Inbox`. Each tip appears once and leaves when you act on it, dismiss it or send your next message. **Settings > General > Show tips** turns them off.
- Reach the people who make Nodex from inside the app. **Feedback & community** in the account menu at the bottom of the rail opens the Nodex Discord server, or copies the number of the Nodex QQ group so you can find it in QQ. Bring bug reports, ideas and questions.
- Codex replies that OpenAI's safeguards hide or block after they stream now stay hidden. Nodex shows a short notice in their place, on your phone too, and other Agents reading the chat see the notice instead of the reply. A reply shown with a support note keeps that note beneath it.

### Changed

- Settings is easier to find your way around. The sidebar now groups pages by what they are about — the App, your Agents, Integrations, Coding and Data — and every page says what it controls. **Chats** gathers what chats may do without asking, your instructions and how chats look; **Editor** gathers typing, pasting and links; Hooks moved into **Plugins** and Environments into **Worktrees**. **Spaces** is now **Remote**, where you link your phone, invite people and join other computers, and Link a device turns remote connections on for you. Conversations is now **Import**, and Data controls is **Archived chats**.
- Each Agent's models are now in its own card in **Settings > Agents**, beside how it signs in, with Nodex's credit-spending models first. A filter at the top finds any model across them. Only Nodex keeps a switch for all of its models; turn another Agent or profile off to turn all of it off.
- Branches Nodex creates for chats now start with `nodex/` instead of `codex/`. A prefix you set in **Settings > Git** stays as it is.
- A busy computer no longer puts "Agent execution isn't responding" on every window. Running many Agents, builds and tests at once now only slows Agent execution, and a chat that is still opening says your computer is busy and opens when Nodex catches up. The notice and its Restart appear only when Agent execution has made no progress for a minute. Opening a chat also goes ahead of background work and no longer waits while other Agents save their progress.
- Nodex uses less memory and CPU while Agents work. When a chat changes, search now rereads only that chat instead of every chat, which on a Profile with thousands of chats removes about a gigabyte of short-lived memory a minute. Nodex's processes also hold about 75 MB less code and data for as long as they run, and a minimized or covered window stops redrawing until you show it.
- Typing no longer waits on your disk. Drafts and other window state used to be rewritten and synced to disk with every keystroke, so a disk kept busy by builds and tests could hold up every window; they are now saved in the background, with changes made meanwhile saved together.
- Opening many Pages no longer keeps them all in memory. A window keeps the four Pages you viewed most recently ready to show, and a Page older than that loads again when you return to its tab, with its undo history starting fresh.
- A New tab is now a calm launcher: a search field for Pages, tools and websites, then the tools you pinned under Open. Pin, unpin and reorder tools from Open's … menu or with Customize, and every New tab in that panel follows your choice. Browser controls appear once the tab loads a site.
- Setup lists the Agents that are ready first, then the ones already on your computer that need one more step, then the rest. A row keeps its place once it has one.
- Antigravity has one place in Nodex: **Settings > Agents > Antigravity**. An Antigravity you connected under **Other agents** becomes its profile that uses `agy`'s sign-in on your computer, and its chats continue there once you choose an Antigravity model. Searching the ACP Registry for Antigravity, Codex, Claude Code or OpenCode now leads to the built-in Agent instead of adding a second copy.
- Nodex for Mac is less than a third of its size: the installer drops from about 600 MB to 180 MB and the app from 2.1 GB to 0.64 GB. Desktop Tools download in the background after Nodex starts and work as soon as they arrive, with no restart. Codex, Claude Code and Document Tools download the first time you use them; if you already use Codex in Nodex, it comes back by itself after you update. Updates are less than a third of the size too, and bring a new version of a part only when that part changed, fetching it before you restart.
- Nodex opens and works without Codex. Pages, search, Git and every other Agent no longer depend on it, so a missing or damaged Codex no longer stops the app from starting.
- Streaming replies and long chats take far less work. While a long answer streams, Nodex's processes exchange about 17 times less data, and about 90 times less during a long thought: a reply's text travels between them once instead of with every update, and nothing is re-sent when it has not changed. Each update touches only its own message, and a long chat keeps only the messages near what you are reading on screen.
- Chats no longer keep their JavaScript processes running after you stop using them. A chat's JavaScript session now closes after 30 minutes without use and starts fresh with its next JavaScript call, so a Nodex left running no longer collects a set of background processes for every chat that ran JavaScript.
- Nodex opens with much less code in the way. Its window appears once about 1.4 MB of the app has loaded instead of 9.9 MB, with the rest loading behind it, and each window loads about 8 MB less: Pages, Databases, the Browser, the drawing canvas, the Terminal, the code highlighter and other surfaces load only when you open them, and error reporting only when it is on.
- Returning to a chat you just left shows it at once. Each window keeps the three chats it most recently showed up to date for a minute, so switching back reads nothing again, and opening a chat now takes half the requests it did.
- Code in chats and documents no longer slows the window while it is colored. Its text appears at once and is colored in the background as it scrolls into view; while a reply streams a code block, the part already colored keeps its colors as new lines arrive.
- Nodex opens straight onto your first view. The window used to step from the Nodex mark to a blank window, then to a sidebar beside an empty pane, before the view appeared; now the mark stays until the view is ready and dissolves into it in one step, or swaps at once with Reduce motion.
- Process Manager no longer weighs on the app while it is open. Each refresh reads every process once, away from the windows' main work, however many chats have background processes, and CPU now shows the share used since the previous refresh.
- Searching chats no longer holds up the rest of Nodex. Results are ranked in the background, so typing in Find stays smooth while replies stream, and an idle Nodex no longer rereads every Codex chat each second: it refreshes only the chats that changed or whose host reconnected.
- One Writing model writes chat titles, commit messages and pull request descriptions. Choose it in **Settings > Chats**; it replaces the chat title model, and any Agent can do the writing. When your choice is unavailable, Nodex uses the Agent of the chat you are in, then another available Agent.
- Setup's first task reads in plain words and in your display language. It no longer asks for a "Nodex Page" before you have seen one.
- An Agent's work in a chat reads as one live line. While it works, the line names the tool that is running, and each new tool's words wipe in as the last ones fade, without cutting in mid-shimmer. Its icon animates while the tool runs and holds still between tools. Opened, the steps hang from a thin line at their full length instead of scrolling in a short box: each command shows the command itself, each edit its file and line counts.

### Fixed

- Searching a Page no longer takes over your cursor. After `Cmd/Ctrl+F` or opening a Page from a search result, the matched words used to stay selected, so clicking elsewhere and typing could jump back and replace them. Find now only highlights matches: you can click and type anywhere while it stays open, and its highlights follow your edits without scrolling the Page. Pressing Escape hands the current match to the Page as your selection.
- Menus keep up with the pointer. Moving across the rows of a menu opened from a Page, Inbox item or other panel tab used to stall each highlight for a moment, because every row the pointer crossed made the whole window redraw. Rows now highlight as soon as the pointer reaches them, and hovering a menu no longer adds Back steps or clears Forward.
- Clicking the group beside a Project's or Inbox's Home tab makes that group active. It used to switch straight back to Home's group.
- Claude Agent can use Nodex's tools again. Its current releases ask for them in a form Nodex did not answer, so Nodex's own tools, such as Pages and Desktop Tools, were missing from its chats. Nodex now hands its tools to Claude Agent the way it does to every other ACP Agent.
- Claude Agent chats offer Claude's slash commands as soon as they open, and its work no longer lists "Unsupported ACP update" steps. Nodex now speaks the current Agent Client Protocol, so commands an Agent lists when a chat starts reach the `/` menu and its newer updates are understood.
- Drafting a commit message or pull request description works again. The draft buttons in **Commit or push** and **Create pull request** failed on every attempt.
- A chat waiting on a long delegated task no longer shows as stalled in the Inbox. Nodex used to count only the chat's own messages as progress, so a chat that handed work to another Agent for more than twenty minutes was marked "Stalled · needs you" while that Agent was still working. Progress anywhere in the delegated work now counts.
- A signed-in Codex no longer shows as "Isn't ready" with nothing to do. Setup, the Composer and the model menu now say what happened: signed in but unable to connect, not answering in time, or unable to start, each with Check again. Nodex reads Codex's sign-in from your computer before it asks the network, so being offline never hides your account. Codex is ready in about a second instead of about nine, and turns ready by itself when the connection returns.
- Agents installed on your computer are found however Nodex was opened. Claude Code, OpenCode and Google Antigravity are found when Nodex starts from the Dock or Finder, even if your shell's startup files are slow or fail, and an older copy earlier on your PATH no longer hides a working one. A version too old to connect is shown with the version it needs, in setup and in Settings → Agents.

## [0.5.10] - 2026-11-18

A search-first command palette

### Changed

- The command palette opens on the search field, with its scope tabs at the bottom next to each scope's options: Everywhere or one Project, a folder, or file types. Each result is one line, with the title on the left and its Project on the right. A second line appears only to show why it matched. A spinner in the corner shows while a search is still running.

### Fixed

- Nodex starts and upgrades normally after a chat continues work that it previously reported ready for review.
- Chat search and heartbeats recover when an action is canceled during Agent startup.
- Space content loads when a window opens during startup, without needing a reload.
- A message that did not go through from your phone stays in the chat. It used to vanish behind a brief notice, and sending it again could deliver it twice. It now shows that it is sending, waits out a short gap in the connection, and if it could not be sent says why and offers Retry and Delete; Retry never delivers the same message twice. Starting a new chat again after a lost connection opens the same chat instead of a second one.
- Stop on your phone stops the Run you are looking at. If that Run finished a moment earlier, Stop no longer reports a failure or reaches the next Run.
- `/compact`, `/goal` and signing out sent while an Agent is working wait for their own turn instead of failing.
- Starting a chat from your phone while work is paused asks you to resume work, instead of reporting that the request could not be completed.

## [0.5.9] - 2026-11-18

GPT-6.2 Ultrafast and sharper search

### Added

- Run GPT-6.2 Sol at Ultrafast. Hover the speed button in the model picker to choose Standard, Fast or Ultrafast, each with what it costs; the button shows the speed in force, and `/ultrafast` switches it from the composer. Only the speeds a model offers are listed, and **Settings > Agents > Codex > Speed** can make Ultrafast the default for new chats. A chat whose model lacks the speed you carried over runs at the next speed down instead of failing.
- Start a skill by typing `/` in the Composer. Your skills appear under **Skills** after the chat's commands, each showing where it comes from and which plugin supplies it; type part of a name to narrow the list and press Enter to put the skill in your message. Commands and skills now match the way `@` does, with the matched letters highlighted.

### Changed

- New Codex chats start on GPT-6.2 Astra, and Inbox suggestions run on GPT-6.2 Sol. GPT-6 Astra and GPT-6.1 Sol stay available in the model picker.
- Choosing a model, reasoning level, project or fork from `/` now works like the rest of the menu. The choices open in place, you can type to narrow them (spaces included) and pick with the arrow keys and Enter, the current setting is checked, and Backspace takes you back. Model and Reasoning list exactly what the model picker offers, for every Agent, and apply the same way.
- Claude Code's `/` menu shows only commands that work in a chat, under **Claude Code**. Commands for its terminal display, internal handoffs and ones Nodex already offers, such as `/model`, `/effort`, `/usage` or `/clear`, no longer appear twice or do nothing; Nodex's own version is listed instead. Feedback opens its own dialog.
- Search finds the text you can see. Typing part of a Page or chat now finds it wherever that text sits: a Chinese word in the middle of a sentence, one part of `local-first`, `page_search.rs` or `PageSearchKernel`, another form of a word (`migrate` finds `migration`), a small typo, or full-width text typed in half-width. Close matches are listed after exact ones. The same query finds the same things in the command palette, `@` mentions, Database View search, Relation pickers, the Browser address bar, the Agent’s `search` tool, and `nodex search`. Attachment names, link addresses, mentioned Page titles and Property names are searchable too. Database View search reaches every eligible Page in the Data Source, including Pages you haven’t scrolled to, and keeps the View’s filters, sorting and groups.
- Choosing a search result opens it where it matched. A Page opens scrolled to the matching Block and a chat to the matching message, with Find already on the matched text so Enter steps through the other occurrences.
- Chat search no longer misses older or scattered matches. A chat is found when the words you type are spread across its title and several messages, commands the Agent ran and files it changed are searchable, and a strong match in an old chat is no longer hidden behind weaker recent ones. Native Codex chats use the same matching and open at the selected message. History joins in the background, including readable remote hosts; search says when history is still catching up or more matches exist than it shows.
- Find Pages and chats across the Space, including archived results. The palette can narrow search to one Project and highlights a strong Top result in All. Agents can search Pages, Blocks, and chats with the same tool.
- Find uses one bar for Pages, chats, diffs and the Browser. It ignores accents and character width, finds text across inline formatting, and offers Replace in writable Pages. `Cmd/Ctrl+G` and `Cmd/Ctrl+Shift+G` move to the next and previous match; chat search remains in the command palette and `O T`.
- Searching a Database View finds every matching row, not only the rows already loaded. The View keeps its own filters, sort and groups, and Agents reading the View you see get the same rows.
- Pasting a Page link on an empty line inserts a mention instead of embedding the whole Page. To embed it, right-click the mention and choose **Turn into embed**; the same menu opens the Page or copies its deeplink.

### Removed

- The command palette's Page Filter. Narrow a search to one Project with the place control beside the search field, and filter by Status, Priority, Tags or Assignee in a Database View.

### Fixed

- Turning a Page embed into Text, a heading or a list keeps the Page as a mention. It used to leave an empty line and lose the connection.
- A message sent while a chat is still starting is no longer rejected. Sending from your phone in the moments after a chat began, before the Agent was at work, failed with "Your message wasn't sent"; it now waits and joins the Agent's turn as soon as that turn begins. A message sent while the Agent compacts its context waits as the next message instead of failing.

## [0.5.8] - 2026-11-17

Simplified Chinese and your own API keys

### Added

- Use Nodex in Simplified Chinese. **Settings > General > Language** follows your system language by default, or you can choose English or 简体中文. Open windows and menus switch at once, without a restart, and dialogs and notifications follow. Your Pages, chats and Agent replies stay in the language they were written in.
- Use DeepSeek, Kimi, GLM or MiniMax with your own API key. Paste a key in setup or **Settings > Agents > API keys** and Nodex checks it, lists the provider's models and runs them on its built-in Claude Code, so there is nothing to install. Any other Anthropic-compatible endpoint, such as your team's gateway, works too. Keys are stored encrypted with your system keychain and are never shown again.
- Nodex finds Google Antigravity on your computer and connects it in one click. If Antigravity's `agy` command line is installed, setup and **Settings > Agents > Other agents** offer it with its version, and connecting it keeps your existing Google sign-in and models.

### Fixed

- Nodex waits for a chat and its delegated work to finish before offering Accept. Only the chat's root Agent can report the Page ready, and a later round reopens the work unless you have since changed its Status.
- Chats with agents added through the Agent Client Protocol get a real title. They used to keep their whole opening prompt as the title; Nodex now uses the name the agent gives its own session, unless you chose a title model in Settings or renamed the chat first.
- Google Antigravity can answer in Nodex. Every message to it used to fail before it could start, because it couldn’t read the format of one of Nodex’s tools; Nodex now describes its tools in a form every Agent accepts.

## [0.5.7] - 2026-11-16

Send Browser annotations to Agents

### Added

- Send a Browser annotation straight to the Agent. In the annotation editor, ⌘↵ sends the note as its own message, steering a working Agent or queueing as a typed message would, and leaves what you were typing in the chat alone; **Quick annotate** in a page's context menu sends on Enter. The Browser toolbar sends every saved annotation at once, ⌘⇧. turns annotating on and off, and holding Space lets you use the page without leaving it.

### Changed

- Browser annotations stay on the page until they reach the Agent. A saved annotation used to leave nothing behind but a small tag in the chat, and was lost if its screenshot failed or the Browser had no chat beside it. Each one is now a numbered pin you can reopen, edit or remove; it is kept when you leave annotating, switch tabs or lose the screenshot; and a Project's Browser sends to its Agent Dock. Pins follow text, elements inside frames and scrolling areas, and the Agent is told exactly what each one points at.

### Fixed

- Updating a plugin outside Nodex no longer blocks Claude Code or ACP replies. Nodex reloads the installed plugin before the next reply.
- A terminal or background helper that loses its connection no longer leaves Nodex in a broken state, which happened most often on Windows. The affected terminal or operation now ends cleanly, and you can start it again without restarting Nodex.

## [0.5.6] - 2026-11-15

Plugins in every Agent chat

### Added

- Plugins work in every Agent chat. A plugin installed in Customize → Plugins reaches Codex natively, and Nodex brings its skills and the MCP servers it can run to Claude Code and ACP Agents. Limit a plugin to chosen Projects from its page; servers that need a sign-in, connected apps and hooks stay in Codex, and the plugin's page says so.
- Add a plugin from any folder. Customize → Plugins → Add → Plugin from folder shows what the folder contains before installing it, and Update from folder picks up later changes.
- Open plugin apps from the navigation rail, beside a chat, or in a read-only viewer for supported workspace files.
- Read and edit the instructions Agents receive in **Settings > Agents**. **Full Nodex instructions** shows the guidance every chat gets, and **Your instructions** lets you add standing instructions for all of your chats. **Artifact opening** chooses whether Agents open artifacts beside the chat on their own, ask first, or never.
- Type `@Nodex` to turn the block you are writing into a Prompt for Nodex. The `@` menu offers Nodex first, and the block keeps its text and child blocks, so `⌘↵` sends it to the chat beside the Page.
- Choose whether a new chat from your Inbox works in a worktree. **New chats use a worktree** in Inbox settings sets the default, and the dispatch editor shows **Worktree** or **Local** beside the chat's Agent so each message can choose its own. A chat that runs in your checkout stays linked to its message's Page.
- Set anything in your Inbox aside with **Later** when it can wait. Choose a time and the message or the work waiting on you leaves your Inbox, then comes back with a notification when that time arrives; if it needs you for a new reason before then, it shows at once. The new Later view lists everything you set aside in the order it returns, and Nodex can suggest Later for a message that says when the work should wait until. It works on the phone too.
- Share to Nodex from other apps on your phone. Nodex now appears when you share a photo, a link, a web page or text on iPhone and Android, and what you share opens in your Inbox Composer, ready to send or to add a note to first. On iPhone, the share sheet also offers **Add to Nodex Inbox** among its actions.
- Choose how hard a model reasons from your phone. The Agent chip in Nodex Mobile's Composer now names the model and its reasoning effort, and its sheet lists the efforts that model offers, for a new chat or one started from an Inbox message. In an open chat the Composer shows the effort in force and changes it from your next message on.
- Save a thought that asks for no work with **Save to Notes**. Each Project, and the Inbox itself, gets a Notes page; a saved message becomes a page beneath it, off the Board, where you can arrange notes into sections. Nodex suggests it for references and can file a note under a section you already have.
- Agents can set properties on many Pages in one step. Ask a chat to mark a batch of cards Done or re-prioritize a Board and it commits the whole change together and reports each card's resulting values, instead of editing cards one at a time. On the command line, `nodex page properties set NODEX-4 NODEX-8 --set Status=done --set Priority=p1-high` does the same, `nodex page create` takes `--set`, and `nodex page move` moves several Pages at once.
- Agents running locally on Windows can use Nodex’s in-app Browser, with the same site access approvals as on macOS.
- Computer Use can control desktop apps on Windows. Manage availability and saved app approvals in Computer use settings.
- A Page's toolbar now holds the tools for writing it. **Text style**, **Image**, **Table**, and **Insert** sit beside the Page's menu and act where your caret is, and **Insert** lists every Block with a short description. The Page menu gathers Rename, Copy, **Download as Markdown**, **Open on right**, and **Open in new window** with the Page's view options, and **Copy link** has its own button.
- Start an empty Page from a shape. A new Page offers **Task brief**, **Bug report**, **To-do list**, and **Meeting notes** under its first line; choosing one writes its headings and puts your caret where to begin.

### Changed

- Alerts and confirmations from a web page now appear inside its Browser tab. They name the site that asked, leave the rest of Nodex usable, and stop taking the keyboard from the chat you are typing in. A page that keeps opening them can be told to stop, and an Agent working in the page answers them itself.
- A message you send from your phone while an Agent is working now redirects it right away, as sending from the desktop does. Nodex Mobile used to queue it behind the Run unless you knew to press and hold send; now holding send is what queues it, and the Composer says so.
- The Inbox and the Board now agree about every message. A message waits in your Inbox while its card is in Triage and yours to decide, so moving the card on the Board handles it, and moving it back to Triage brings it back. **Keep** is now **Add to Todo**, and a card appears in the Inbox once, whether it waits to be routed or needs your answer or review. In a shared Space, each person's Inbox shows the messages they own.
- Stable updates reach you sooner with the same build already tested on Nightly. Both channels show app versions as `x.y.z`, and you can choose your channel in Settings.
- Opening `N more properties` on a Page now lists its empty properties by name instead of a column of rows that say Empty. Choose one and it joins the list with its editor already open, and it stays there while the Page is open. Hidden properties that hold a value still open as rows.
- The built-in Parent property is now called **Part of**, so a Page under another reads "Part of" followed by that Page. A property you renamed keeps your name. Part of and Waits for also have their own icons.
- Clicking an image in a Page's Files, or an image attachment in its body, now shows it over the Page instead of opening a tab. Step through the Page's images with the arrow keys, and choose **Open in tab** when you want to keep one open; Cmd/Ctrl-click still opens the tab directly.
- A Page's Files now hang beneath the Files property as an outline instead of sitting in a frame of their own. Folders and Files are indented under the **Files** label, which folds and unfolds them, and pointing at a File adds Save and its menu beside its size. Files the Page body already shows start folded, and you can drop files from your computer onto the property to add them. Property icons also line up with the Page's title, and every value starts on one edge.
- Images without a filename of their own get readable names. A screenshot pasted from the clipboard is now called `Pasted image.png`, and other unnamed images `Image.png`, instead of a long identifier, in a Page's Files, the Library and chats. Images that come with a real filename keep it, and Files you already have keep their names.
- Nodex tells you when a chat finishes while you are reading another one. Turn completion notifications used to stay silent whenever a Nodex window was focused, so an Automation's run or a second chat could finish unnoticed. Now only the chat in front of you stays quiet by default. Settings offers this as **When the chat isn't in view**; choose **When Nodex is in the background** to keep banners away while a Nodex window is focused.
- Heartbeat chats read like conversations. A heartbeat's message shows its instructions and names the Automation that sent it, and the Agent's reply shows what it wrote, without the surrounding markup. Checks that found nothing to report fold into a single **Quiet check** line, and a run of them shares one line with their count and latest result; expand it to see any check in full.
- Agents run `nodex` directly in their shells. Nodex resolves who is asking each time the command runs, so a script an Agent wrote in an earlier turn keeps working after Nodex restarts, and its changes stay credited to the chat that made them. `nodex context` shows who the command is acting as and which Space and Project it targets, and a refused command says why and what to do next.
- A retry key can be any text up to 128 characters, in chats and with `--idempotency-key`. Reuse a key with the same request to retry a call whose result you did not see; Nodex remembers it for seven days.
- Command line results are short. A write reports what changed on each Page, with the values before and after, and leaves out internal detail.

### Fixed

- Sending a message while an Agent is working in the Browser no longer makes it start over. The message used to wipe the Agent's script session, so it lost its connection to the Browser and had to find its pages again. The session now stays as it was, and whatever the Agent was doing finishes first; Stop still ends it immediately.
- An Agent reloading a page in the Browser no longer reloads all of Nodex. The whole window used to start over, which interrupted the chat you were reading and closed every Browser tab, losing anything unsaved in them. Only the Agent's page reloads now.
- Links that open a new tab work in the built-in Browser. Clicking one did nothing, and neither did ⌘-click, middle-click or a page opening a window itself. They now open a tab right beside the page, in the background for ⌘-click and middle-click, including from a page you are not looking at. Mail and phone links that ask for a new tab open their app, and a tab opened only to download a file closes once the download finishes.
- A page with unsaved changes asks before you leave it. Following a link, reloading or entering another address did nothing on such a page; Nodex now asks **Leave site?**, and a page an Agent is working in moves on without asking.
- The Browser stays idle with several tabs open. With two or more live tabs Nodex re-sent their state many times a second, which used the processor continuously and could leave a new tab titled “Browser”. Background tabs now also show their page's title as soon as it loads.
- Claude Code chats in Full access no longer stall on a safety check while you are away. Claude Code still asks before a command whose removals it cannot verify, even a harmless script, and the request used to wait for you indefinitely. It now waits two minutes and shows that deadline; if no one answers, the command is declined, the Agent rewrites it safely or leaves the removal to you, and the turn carries on.
- Starting a chat no longer fails with **Request declined** while Nodex is busy in the background. Automatic work such as Inbox routing, scheduled work, and syncing now waits behind what you are doing, and a brief busy moment is retried instead of ending the turn.
- Claude Code chats honor the selected model when an older version is turned off. If Claude Code cannot apply the selection, the chat explains why the message was held. If Claude Code changes models during a reply, the chat names the model it used.
- A follow-up sent to a delegated task while it is still working now wakes the Agent that sent it. Before, a follow-up queued behind the task's unfinished work could complete without ever reporting back, and the reply named the task that had not run it. Each follow-up now gets its own task, and the task ID it returns is the one that reports the result.
- Bash commands in Claude chats no longer stop with "still settling" after an earlier command was cut short. Nodex no longer holds a command back to check which Run started its shell, so every command runs. A background command that outlives its Run is credited to the chat's current Run.
- Linking a phone or inviting a Member works again on Spaces that have been in use for more than a week. Creating a link, redeeming one, and changing Space or Member administration no longer fail with "legacy operation identity".
- Local images load more reliably on Windows.
- A new Windows host can start a team Space. Nodex protects its settings encryption key with native Windows permissions when it creates the key.
- A chat's composer no longer disappears. Opening a chat that finished in the background could show its messages with nothing below them while it reconnected, after its connection failed, or after its worktree was cleaned up. The composer now stays with your draft, and a line above it says what is holding the next message and offers the fix, such as Retry or Restore worktree. A chat that failed to connect also tries again on its own when you come back to it.
- Ended background tasks clear from the Session summary after you stop an Agent. You can also use Stop to dismiss an already-ended task that still appears.
- A heartbeat that has nothing to report stays quiet. It no longer marks its chat unread or adds to unread Automation runs, matching the notification it already skipped. Automations set to notify on failed runs only keep their successful runs quiet the same way.
- A Database no longer fails to open after a card moves into it. Moving a card to another Database without choosing a column could leave it with no Status, and the receiving Database then showed an invalid workflow status error. A moved card now keeps its Status, Status can no longer be cleared, and cards already affected are repaired to Triage.
- Editing a card's properties updates its last-edited time, so sorting and filtering by recent edits include cards whose Status or other properties changed.
- `nodex page replace` rewrites long Pages in one step and keeps unchanged blocks, with their comments and links, in place.
- `nodex page move --to page:ID` works as its help describes, a move prepared for one destination cannot be applied to another, and `nodex page rename` takes the Page first and points out swapped arguments.
- Command line input errors name the field that is wrong and the values allowed there, and an unknown command suggests the one you likely meant.

## [0.5.5] - 2026-11-11

Team Spaces and coordinated Agent work

### Added

- Open and edit skills as pages. Customize groups skills by folder and shows which Agents read each one. Open a skill from a chat or the command palette, edit its instructions with changes saved directly to disk, or duplicate a read-only skill to make your own copy.
- Mention skills in Pages with `$` or the Skills section of `@`. Click a mention to open the skill’s instructions. When you send the Page text to a chat, the mention becomes a skill invocation in the message.
- Nodex now coordinates your chats. One long-lived Nodex conversation routes every Inbox message knowing what is already running, watches the chats it starts, and keeps your Inbox focused on waiting messages and Pages waiting for you. Nodex adds a note when a Page needs more context, and one notification follows each episode. A chat can return a misrouted message with a reason for Nodex to route again. Reply to a Page waiting for you and your words go straight to its active chat, or answer the question it asked; open Nodex from the Inbox header to talk to it directly, and turn on Start my requests to let it start what you clearly ask for without a click. Work advances through Triage, Todo, In Progress and In Review as it starts and reports; your later Status choices take precedence. Accept reviewed work with `nodex page accept`; canceled work retires without releasing its dependents.
- Pages have an Owner and one Assignee, either a person or an Agent. Board cards can wait for one another, and an Agent Assignee can be set to Start automatically. Cards, List rows, the Inbox and each Page’s Status say plainly whose move a Page waits for, such as Needs your answer, Ready for Alice’s review, Codex is working, Queued · 2nd or Waiting for NODEX-2. A Page’s Status offers Start, Resume, Accept or Open chat when you can act, while your later Status choices take precedence. Start hands a card to a chat Nodex watches, a card set to Start automatically starts once the cards it waits for are done, and for a bigger request Nodex can propose a plan that creates and starts its cards in one step.
- Each Page’s Agent work in a Git Project gets its own branch and worktree, shared by its later chats. A new chat opens with its prompt while Nodex prepares the checkout. If preparation fails, the chat shows the reason and lets you retry. The Page shows its pull request and the GitHub threads it follows, the Board shows its pull request, and completing or canceling the Page removes the idle checkout while keeping the branch and PR link.
- Work that starts without you, such as Automations and Pages set to start automatically, waits behind a limit you choose in Agents settings, initially four, and shows its place in the queue. Your own chats and the tasks they delegate never wait.
- Pause Agent work for a Page, a Project, or the whole Space. Running work stops while queued messages and results wait for you to resume, including across restarts.
- Your Agents can do what you can in Nodex. Ask a chat to start, pause, resume or accept work, set a card to Start automatically, set up an Automation that runs on its own or start one waiting for you in the Inbox, and History and Activity show it acted on your behalf. By default it asks before unattended work, leaves its own work for your review and leaves work you paused alone.
- Watch GitHub from Settings → GitHub. Choose repositories and discover assignments, review requests and mentions. Updates on followed threads reach the Page's active chat, verified PR milestones move its stage, and new GitHub requests arrive in the Inbox for your decision. Nodex can acknowledge a request and post its result back to its GitHub origin. Problems in the Inbox offer a fix, and Activity explains routing, milestones, delivery and recovery. Polling, delivery and replies resume safely after restart.
- Work with other people in a team Space. Join one from the account menu at the bottom of the rail, then switch between Spaces there or from the command palette, moving between a team's Pages, Boards and Inbox alongside your personal Space; each Space keeps its own layout, and losing access to a team leaves personal work untouched. Settings → Spaces shows who is in the Space and which devices reach it: Owners invite people, revoke Devices, remove Members and rename the Space, and everyone links and revokes their own Devices. Remote access lets your phone and other computers reach your personal Space without sharing it. Connections pin the host's certificate and resume live after a dropped network. History records who made each change, and each person keeps their own Inbox, unread chats, pins, reminders and View preferences across devices.
- Run a team Space on an always-on machine with `nodex serve`. It initializes the Space, its Owner and certificate, runs Agents, Sources and Automations without desktop windows, and keeps working while everyone's laptops are closed. Members start chats and work on the host from their desktops and phones and use hosted chats as they would their own: attach images, files and Pages, fork, open side chats and edit their last message. The person who started a chat and the Space's Owners rename, archive, compact or stop it, and questions and approvals stay with the Member entitled to answer them. Host status reports when Agents share the host account's file access.
- Claude Fable 5.2 is available, and new Claude models appear as soon as your Claude Code offers them. Claude chats list the models your installed Claude Code offers your account, with their effort, Fast and Ultracode choices, without waiting for a Nodex update. The default Fable model and the name `fable` follow the Fable model Claude Code gives you; Fable 5.2 needs Claude Code 2.1.321 or newer.
- See how an agent understood your request without going back to its chat. When you send a message and move on, the agent's opening statement, what it says it will do before it starts, appears briefly at the top of the window you are in. Point at it to read all of it, Stop the agent or Reply to correct it on the spot, or click it to open the chat. A working chat's hover card in the sidebar shows the same statement. Turn it off in Settings → General → Notifications.

### Changed

- The Page open beside a chat is no longer sent with every message. The Composer shows it as a dashed suggestion; click it to send a link to that Page, and the Blocks you selected, with your next message, and click again to take it back. Each new message starts without it.
- A chat without a Project now has a folder of its own from the start. Open a Terminal or Files in a new chat before sending anything, and the first message runs in that same folder. The project menu shows where the chat will work and lets you choose an existing folder instead; new folders live under `Chats` in your Nodex folder and are named after non-English prompts too. Once started, the chat's summary shows its folder, and Turn into project makes that folder a Project without moving anything. Deleting a chat removes its folder only when Nodex created it and it is still empty.
- Agents hear from the tasks they delegate while they keep working. A delegated task's question or result reaches its Agent at the next pause between tools instead of after its whole reply, and Claude Code no longer stops its running tools to take one in. Waiting on one task also returns for another task's question, and answering a task that already finished says plainly that it starts follow-up work. A question the Agent leaves unanswered is handed to you.
- The Inbox's History is now part of Activity, one timeline of everything handled in that Inbox. Each message you send to a chat, file, keep or finish is a single line beside what Nodex, your Automations and GitHub did, and All, Messages, Nodex & automations and Problems narrow it down. Expand a message's line to read it, see why it went where it did, and open its chat, return it to the Inbox, mark it done or delete it. A chat it went to shows its live state on the line while the work is under way.
- Scheduled tasks are now Automations. Keep the same schedules, runbooks, waiting Inbox runs and history, and choose Dry run, Ask first or Run; only an Automation’s Owner, or an Agent working for them, can let it run on its own. Automations can also react to GitHub events: a dry run records each judgement and its reason, Ask first proposes work in the Owner’s Inbox, and Run starts Pages under a standing grant.
- Nodex Mobile now links to each of your Spaces as one of your Devices, team Spaces included. Scan the code from Settings → Spaces → Link a device, switch between linked Spaces on the phone, and keep working in a team Space while its host runs, even with your laptop closed. Capture to your personal or team Inbox, start chats, answer your Page’s questions, accept reviewed work and follow chats live with every picture in them. Each Space is reachable at its local, Tailscale or DNS address over a connection pinned to that Space’s certificate, and on iPhone it tells you only about what is yours to answer, while you're away from your computer. Removing the phone’s Device ends its access immediately. Settings > Mobile is gone; link a phone you paired before again from Settings → Spaces.
- Nodex Mobile has a menu for where you're looking. Tap the Space's avatar, or swipe right across the Inbox, to choose the Library's Inbox or any Project's, see how many messages wait in each, and switch to another linked Space. Choosing an Inbox no longer means opening the Composer first, each Space remembers the one you chose, and the Composer says which Project a thought will go to.
- Side chats now stay with the chat they came from. Closing a side chat's tab, quitting or restarting no longer discards it: its tab comes back where you left it after a restart, a closed side chat reopens from the chat's summary, and `Delete side chat` in its tab menu removes it for good. Closing a side chat no longer asks for confirmation. Side chats of remote conversations remain temporary.
- Side chat tabs and tool tabs such as Plan, Automation, Subagents and process output can be dragged like any other tab. Reorder them, move them to another tab group or the bottom panel, or drop them on a group's edge to split it; tool tabs stay in the right panel.
- Clicking a file attached in a Page now opens it, instead of a small details popup. A file saved in the Page opens in a tab beside the Page, just like from the Page's Files list, so Markdown renders, HTML reports show as pages, and images, PDFs and media play. A linked file opens in Files. Right-click a file for Open in new tab, Save… and Copy reference, and press Enter on a selected file to open it. In Page history and other read-only previews, a file opens in a viewer that shows the version that was captured.

### Removed

- Save as chat is gone from side chats, which now keep their conversation on their own.

### Fixed

- On iOS 27, tapping a button in Nodex Mobile's top bar no longer also scrolls the list beneath it to the top. Opening Settings used to leave the Inbox at its oldest message.
- Older chats open again after upgrading Nodex.
- Dropping a tab on the edge of a tab group now splits the group instead of doing nothing.
- Page history opens again after you edit a Page and pause. The automatic revision Nodex saves when you stop editing made the Page's history show a database error instead of its revisions.
- Usage analytics that is off when Nodex starts no longer sends events an earlier launch left waiting. Setting `DO_NOT_TRACK`, or otherwise turning analytics off while Nodex was closed, now discards them as turning it off in Settings does.
- Agent settings edits through symbolic links apply reliably, including immediately after startup or after a link points to a new file.
- A heartbeat's unread dot in Automations clears once you open its chat. It used to stay forever, because only a cron run opened from its folder was marked read. Any finished run is now read as soon as its chat is on screen, however you got there.
- Heartbeats run on their schedule. An hourly heartbeat ran about every 90 minutes, and one set to every few minutes waited half an hour between runs, because Nodex postponed each one after its own previous run. A heartbeat now waits only while its chat is busy, and counts its interval from when the previous run started, so a long run no longer pushes the next one back. Heartbeats an hour or more apart start within five minutes either side of their time.
- Every Agent can now set up and change Automations, reorder Sidebar Sections and manage a chat's queued messages, not only Codex. Claude Code never saw these Nodex tools, and its heartbeats now stay quiet unless something needs you.
- Browser tools that sit over a web page show again. The annotation composer, the device toolbar's resize handles and the offer to save a password were hidden behind the page, as was the sidebar when it slid over a full-width Browser.

## [0.5.3] - 2026-11-08

Nodex Mobile beta and a Dock badge

### Added

- Nodex's Dock icon now shows how many chats are unread. It counts the same chats the sidebar marks unread across every Project, updates as soon as you read one anywhere, including on your phone, and clears when Nodex closes. Turn it off with Badges in Nodex's notification settings in System Settings.
- Get Nodex Mobile from its public TestFlight beta on iPhone, or download the Android app from nodex.jyu.app/download. Every Nodex release now ships the phone app with the same version, so the phone and the computer it pairs with stay able to talk; TestFlight keeps the iPhone app current, and a newer APK installs over the old one without losing your pairing.
- Each Nodex window is now named after what it shows, so you can tell windows apart in the Window menu, Mission Control, the Dock and window switchers. A chat window shows the chat and its Project, such as `Fix flaky E2E — nodex`; a Project, Page or Database window shows its name; and titles follow renames and Page title edits as they happen. On Windows the title ends with Nodex.

### Changed

- Nodex Mobile clears notifications for chats you've already read on your computer. As soon as the app connects, and whenever your chats change while it's open, notifications for chats that are read, archived or gone from your chat list leave Notification Center.
- Your phone now hears from Nodex only when you're away from your computer. A chat you're watching on the desktop no longer buzzes your phone. The phone is told at once when the computer's screen is locked or nobody has used it for five minutes, and otherwise only if you walk away before touching the computer again. Answering, opening the chat anywhere, or a newer notification in the same chat withdraws one that is still waiting. A chat open on your phone no longer raises a desktop notification or turns unread, and opening it there clears its desktop notifications. A locked screen counts as out of sight on the desktop too, so chats that finish while it is locked turn unread and notify as usual. Chat reminders now reach your phone as well.

### Fixed

- Folders in the Files tree collapse again when a folder inside them is open. Previously the open folder inside kept reopening its parent; now it keeps its own state and is open again when you reopen the parent. Large folders also show a loading row until their entries arrive, and scrolling long folders no longer slows the Files panel.
- Your phone no longer says a chat finished while it is about to continue with a queued message or delegated results, and no longer sends a finish and a question for the same moment. Phone notifications now follow exactly the same rules as desktop notifications.

## [0.5.2] - 2026-11-08

Mobile apps, Insights and quick setup

### Added

- A new Profile now opens on a short setup instead of a sample Project. It shows which Agents Nodex found, lets you sign in or install the ones you want, or add Nodex credits if you'd rather pay as you go, offers the projects you've already used with Codex and Claude Code, and lands on New Chat with a first task ready to send. Nothing is created until you choose it, and `Run setup again` in Settings replays it.
- Insights shows what your agents did across this device, and turns it into a card you can share. Open it from the rail to see tokens, models, cost at API list price, messages, how many agents ran at once, tasks finished and Pages written, including Claude Code and Codex history from before you installed Nodex. Reading that history takes one click to allow and keeps only counts on your device. Share makes a Skyline or Receipt image to copy, save or post, with no project names or prompts on it.
- Archiving a chat now lets you take it back. A toast appears right away: Undo restores the chat and returns you to it, and View opens your archived chats.
- Settings now shows exactly what usage analytics send. Open See what is sent in Settings → General → Privacy to read your random ID and every event waiting or sent since launch. Prompts, code, titles and file paths have no field to travel in.
- The Codex usage ring now shows your remaining credits. Hover it to see your balance below the usage windows. When a limit is used up and credits keep you working, the ring turns amber instead of red, and the card says the credits are in use.
- You choose which models Nodex can use in Settings → Models. An off model leaves every model menu, and nothing in Nodex can start it. Nodex credits are protected by default: only what you start can spend them, so an Agent on another provider can't start a Nodex subagent unless you allow it, and turning Nodex off means nothing on this computer can spend them.
- Account settings now show what each Nodex model costs. Model prices lists input, cache and output prices per million tokens in credits, always current with what the service charges, so you can see what a top-up buys before you pay.
- You can add and remove images when you edit a sent message. Its images move into the editor, where you can paste, drop or pick more and remove any of them, so a wrong screenshot no longer means starting over. An image whose file was lost shows as failed, and removing it lets the edit through.
- Every Agent can now use the built-in Browser, your Chrome, and Computer Use: Claude Code, OpenCode, and ACP agents such as Gemini CLI, as well as Codex. Ask one to open a page, test your local app, or work in a Mac app, and Nodex asks before it runs code or reaches a new site or app. Type `$` in the composer to pick one of these skills yourself, and on macOS the chat summary can show what the Agent is doing in picture in picture.
- Nodex now has an iOS and Android app. Drop a thought into the Inbox, start a chat, follow a running chat live, and answer its approvals and questions from your phone. Turn it on and pair a phone in Settings > Mobile. It connects directly to your computer over your local network or a tailnet, encrypted end to end, and captures made offline send when your computer is back.
- You can stop an Inbox suggestion that is taking too long. Hover its spinner and click stop: the work ends at once, no more usage is spent, and the message keeps any advice it had or offers Suggest.
- You choose the reasoning effort and speed Inbox suggestions run at, in the same model menu new chats use. Until you do, they stay at high on Codex and medium on Claude.
- You choose which model titles your chats in Settings → General. Until you pick one, a light model on the chat's own Agent writes the title, such as GPT-6 Luna on Codex and Haiku on Claude Code, so titles cost less on your expensive models. A model you pick receives each chat's first message, and can also title chats on Agents that can't generate text themselves.
- A Terminal's tab names the program running in it. The title a program sets replaces the folder name while it runs, unless it only repeats the working directory.

### Changed

- Agent activity now says what happened in plain language, naming the Pages and chats it touched instead of showing IDs. Rows read like `Read Launch plan` or `Updated Launch plan +2 -1`, every Nodex tool has one, and clicking a name opens that Page or chat. Opening a row shows the result for reading, such as the formatted Page or the diff, and hovering a Nodex or MCP tool row reveals an inspector with the exact input, output and record.
- OpenCode models now start off, free ones included, so a new chat never lands on a third party's model unless you chose it. Turn them on during setup or in Settings → Models.
- You can now search the conversations you import from Codex and Claude Code. Settings → Conversations lists your whole history as soon as it opens: type to find a conversation by title or folder, filter by Agent, folder or import status, and select across several searches before importing. The same field still takes a pasted link or ID, and the list and its import controls now stay on screen together however long your history is.
- New chats remember the model you last chose for one, on any Agent. Pick Claude Code, OpenCode or a Nodex model in a new chat and the next one starts there with the same effort and options, instead of going back to Codex. Switching models inside a chat you already started now stays with that chat, so it no longer changes what new chats start on.
- Notifications stack at the top of the window. Up to three show at once and fan out when you hover them, hovering pauses their timers, and you can swipe one away.
- Usage analytics and crash reports are now on by default, and first launch says so. Nothing is sent until you have had a minute to turn it off in Settings → General → Privacy, and turning usage analytics off takes effect at once and discards anything unsent. `DO_NOT_TRACK` is respected. Session replays stay off unless you enable them, and the separate web analytics setting is gone because Nodex no longer collects web analytics in the app.
- Reviewing unsaved edits now shows exactly what they would add to the Page. Word-level changes appear in place, unchanged content folds away, and one sentence says what restoring does or that nothing was lost, so you no longer compare two full copies by eye. Edits that can't be merged can still be copied back with one click, and discarding applies immediately with Undo.
- Agent chats now take far less disk space, and their history no longer grows without limit. A store of about 9 GB from a month of heavy use shrank to about 2.5 GB. Nodex keeps a day or two of internal activity instead of all of it, compresses command output, and no longer records hooks that finish with nothing to report. An older store upgrades once, which can pause the first Agent start after updating and a later one for a few minutes. History keeps the first and last 128 KiB of a command's output, and Hooks now appears on a reply only when a hook failed, blocked, stopped or reported something.
- Nodex prepaid balances are now counted in credits instead of dollars, at 25 credits to $1. Your balance keeps its value and reads as a whole number, and Top up shows how many credits each amount adds.
- The macOS installer is about 30% smaller, so first-time downloads finish sooner, and Nodex uses about 250 MB less disk space. Opening the disk image and copying Nodex to Applications take a little longer on a first install.
- The Windows installer is about a fifth smaller, and installing it takes less disk space.
- Full macOS updates are about 40% smaller, so updating downloads much less when an incremental update isn't available.
- Inbox suggestions no longer wait in line behind each other. Up to five run at once, or as many as 16 if you raise the limit in Settings → Inbox, so a message that takes a while to look into doesn't hold up the ones after it, and every message waiting for advice shows its own spinner instead of only the newest one.
- `⌘K` (`Ctrl+K` on Windows and Linux) clears a focused Terminal. It opens the command palette everywhere else.

### Fixed

- Agents now show the HTML pages they make as rendered pages beside the chat. Opening one used to show its source code. An Agent opening the page again reloads the same tab, so you see its edits, and it can still show you the source when you ask.
- A chat that continues after a restart can open tabs beside it again. With several windows open, its Agent used to stop and show you nothing; it now uses the window showing that chat.
- The marker showing that a chat moved to another Agent now stays visible. It says which Agents the chat moved between and what it carried, and it used to fold away as soon as the reply finished.
- Returning a chat to Codex keeps Codex's own conversation. A resume that had already succeeded could be thrown away because its background terminals couldn't be listed, which started a new conversation and pasted the whole history into it.
- Fast mode now works on current Codex models. The Fast toggle, `/fast`, the speed setting for new chats, a scheduled task's speed and `speed="fast"` in a prompt's agent config had no effect or failed, because these models name the tier differently. If you turned Fast on earlier, new chats now really run at Fast and use more of your usage; turn it off in the model menu or Settings.
- Claude Code chats no longer stop partway through a long tool call. A long script or file could end the reply and kill the command it was running; how much an Agent streams can no longer end a reply.
- Chats woken by finished background work no longer end silently after an error. If the Agent stopped during that reply, the chat looked finished until you typed “continue”; now it recovers and carries on like any other reply, on Claude Code, OpenCode and ACP Agents.
- Long chats no longer use more memory the longer an Agent runs. A Turn with thousands of messages or file changes now holds only its most recent work in memory, even while it runs and when you are looking elsewhere, and earlier work loads back as you scroll up.
- Settings → Data controls now lists every archived chat. Most archived chats used to be missing from it, so they couldn't be found or restored there, and restoring some of the ones it did list failed.
- Searching your chats and reading one from another Agent now shows only what you wrote. Page references, selected text and app data sent with a message used to appear there as raw links.
- Automatic choices no longer pick a prepaid Nodex model. A subagent that named only a type of Agent, Inbox suggestions, the mobile app and Refine could land on one and spend your credits without you choosing it.
- Chats on OpenCode now get a generated title instead of keeping the words of their first message. The same failure also stopped Inbox suggestions and text rewrites on Codex set up by signing in with ChatGPT, and those work now too.
- Editing a message no longer loses your conversation when one of its images can't be read. The edit now stops before anything is rewound, keeps your draft open, and says the image can't be read instead of showing a system error.
- MCP tool images and rich results now appear in Claude Code chats, both live and in saved conversations. They used to show as raw JSON.
- “Allow for this chat” in Claude Code chats now lasts for the whole chat. Claude used to ask again after you pressed Stop, changed models, or restarted Nodex.
- Windows updates install reliably while Nodex is running. An update could stop with an error when a Nodex process was exiting at the same moment, or on a busy computer. A failed update now records why.
- Quitting Nodex no longer leaves background processes running. An OpenCode server or provider check that was starting as you quit could keep running until the next launch, and windows could log `Runtime Scope closed` errors while closing.
- Terminals that Agents start work again in the macOS app. They could fail immediately with `posix_spawnp failed`, because the packaged Agent Runtime looked for its terminal helper in the wrong place.
- Inbox suggestions now save when the Agent keeps a message’s existing title. This could previously fail with an internal document error; advice that cannot be saved now explains the problem in plain language.
- A busy computer no longer breaks your chats. When CPU and memory were nearly exhausted, opening a chat or the Subagents panel could fail with "Operation timed out after '30s'" and stay failed until you clicked Retry. Nodex now waits for Agent execution to answer and catches up on its own; if that takes too long, a notice says so and offers Restart.
- A suggestion that fails on Claude now says why. Claude's own reason, such as a usage limit or an unavailable model, shows beside the message instead of "Claude CLI returned unexpected output format."
- Terminal programs keep their colors however Nodex was started. Launching Nodex from an Agent or another terminal could pass along settings such as `NO_COLOR`, which left full-screen programs like lazygit without any color.
- Full-screen terminal programs come back intact when you reopen their tab. They return to their own screen and redraw, instead of leaving stale output or receiving stray replies as keyboard input.
- Terminal output is no longer lost under heavy load, and programs that move the cursor with bare line feeds draw in the right place.
- Pasting into a Terminal on Windows and Linux uses bracketed paste, so a multi-line paste no longer runs line by line in shells that support it.

## [0.5.1] - 2026-11-04

Nodex for Windows

### Added

- Nodex runs on Windows 11, on both x64 and Arm PCs. Download the installer from nodex.jyu.app: it installs for your account without administrator rights, and Nodex keeps itself up to date from Stable or Nightly as it does on macOS. Choose PowerShell, Command Prompt or Git Bash for new terminals in General settings.
- Nodex stays available in the Windows notification area when you close its last window, so chats and scheduled tasks keep running. Open Nodex, start a new chat or return to a recent chat from the tray. Nodex starts quietly at login; manage this in Windows Startup Apps from General settings.
- Codex sets up its Windows sandbox once before working in Ask for approval or Approve for me. The notice beside the composer offers Set up, which asks for administrator approval, and setup without it if that doesn't work; Full access needs no setup.
- Sites in the built-in Browser can ask for your camera, microphone, location, notifications and other permissions. The request appears under the address bar, where you allow it while visiting, allow it this time or never allow it; Site information lists what each site may do and resets it, and a permission your system blocks offers to open System Settings.
- Sort chats by Last updated or Manual order from the options menu in the sidebar's Projects header. Manual order keeps the chats you arrange where you put them, with new and never-arranged chats above them by activity, and switching between the two keeps your arrangement.
- A Page's Files read as a file tree, and each File opens in a tab beside its Page. Folders, kinds and sizes sit across the Page's full width, with which chat or person attached each File and when. HTML reports render as the pages they are, with their images and data from the same Page, in an offline preview that cannot reach the network or your files; images, PDFs, Markdown and code open in their own viewers. A report an Agent attaches again updates the open tab.
- Agents that Nodex runs are named on the Files they attach through the `nodex` CLI, so each File records the chat it came from. Files attached from your own terminal are recorded as added from the command line, and `nodex page file list` reports who attached each File and when.
- Choose what each chat's Agent may do on your computer: Ask for approval, Approve for me, or Full access. Ask for approval keeps the Agent in its workspace and asks before it reaches the network or changes other files. New chats start with Full access; change the default in Settings → Agents and any chat's mode from the composer, with Full access confirmed whenever you turn it on. When the Agent needs permission, the request appears where it stopped with the exact command or change, and you approve it, decline it, or just send a message to redirect the Agent. Delegated tasks never exceed their parent's mode, Agents cannot approve each other, and every Agent keeps full access to your Pages and chats in every mode.
- Agents can answer the questions other chats ask. `session_question` reads and answers a pending question in another chat, and the Agent that delegated a task answers its questions with `task_question`, woken by the question or returned from its wait. Each answer shows which conversation gave it, and approvals still come to you.
- Agents can stop another chat, mark chats read or unread, and manage the messages queued behind a chat's current turn, within the same permissions as that chat.
- Ask a chat to remind you later when something pulls you away. Remind me, in a chat's menu or the command palette, makes it unread again in an hour, in three hours, in the morning or next week, with a notification; replying or archiving cancels it, and Agents can set one with `set_session_reminder`. A clock marks a chat with a pending reminder, and a pencil marks one where you left a reply unsent. `⇧⌘U` marks the current chat unread to come back to it.
- New page in the command palette creates a page where you are and opens it beside you: in your Project's database in a Project or one of its chats, and in Space otherwise.
- Choose which Claude, Codex and Nodex credit meters appear in the rail from General settings. Hidden meters stop checking usage while account and model access stay available.
- Sign in with your Nodex Account to choose GPT-6.1 Sol, GPT-6 Luna, Claude Opus 5.5 or Claude Sonnet 5.5 using prepaid credit. Buy credit in Account settings through Stripe Checkout; the rail's credit meter shows what is left, and models follow live availability.
- Pages can hold Prompts: write a prompt with `/prompt`, then press `⌘↵` or its send button to send it to the chat beside the Page, or to a new chat in the Page's Project. The Prompt stays in the Page and follows its own turn in that chat, from Queued to Answered; open it to read the reply, jump to the message in the chat, or insert the reply into the Page under the Prompt. A Page can keep a series of prompts or one you reuse.
- Ask for change rewrites a Page selection with AI and shows you the result before anything changes. Pick it from the selection menu, say what you want or tap Improve writing, Make shorter or Fix spelling & grammar, then Accept, Try again, or ask for another change to the proposal.
- Chats can reference Pages beside the Composer, including highlighted Blocks, or mention any Library Page with `@`. Sent references reopen their Page without creating a Linked chat relationship.
- An empty Inbox shows how it will plan your next messages: the model that writes suggestions, Nodex's model guide beside what is left of each Agent's weekly budget, and your routing preferences. Change the suggestion model or write your routing preferences right there.
- Inbox suggestions know which OpenCode models are free, so routine work such as docs and notes can go to them without spending a plan's budget.
- Agent replies recover on their own when the Agent gives up for a transient reason. After a dropped connection, a busy or overloaded model, a request rate limit or an Agent process that stopped mid-reply, the reply shows what happened and when it will retry, then continues where it left off in the same conversation without resending your request. Lost connections keep retrying for as long as you are offline, so work resumes when you reconnect, and a model at capacity keeps retrying for about an hour. Stop, a new message or another model takes over at once, and delegated tasks show Retrying instead of failing their Agent.

### Changed

- Desktop packages take less disk space by sharing one Claude Code runtime and omitting redundant terminal binaries and debug files.
- Agent problems no longer appear as red text inside the composer. When the Agent a chat uses is signed out, turned off, missing or not ready, a quiet notice attached to the composer says so and offers the fix, such as Sign in, Check again or Settings, and leaves once it is fixed; a chat that has no usable Agent yet stays quiet while the model picker shows what each Agent needs. A message that does not go out and other failed actions say what failed in a toast, and your draft stays where it was.
- Show more and Show less in the sidebar now move five rows at a time. Show less hides only the rows the last Show more revealed, so you can step a list back instead of collapsing it to its first page, and a last remaining row appears with the rest instead of waiting behind its own Show more. This applies to Projects, each Project's chats, Chats, custom Sections and Space Content.
- Links now open where you choose. Web links open in your default browser and local development sites in Nodex's Browser unless you change either in Settings → Browser, and local HTML files always open in the Browser. ⌘-click sends a web link to your default browser (change or unassign it in Settings → Keyboard shortcuts), ⌘⇧-click opens it in a new Browser tab, a middle-click opens it in a background tab, and ⌥-click saves it. The same rules apply to links in chats, Pages, terminals, MCP apps and interactive replies, and to files you click in chats.
- The built-in Browser opens what a desktop browser opens. Type a file path to view a local file, follow `file:` and `data:` links, and open pages whose links carry a sign-in; a page that opens a new window gets a tab right beside it, and its links offer Open in new tab, Open in new window and Open in external browser.
- Files an Agent makes for you now appear as cards under its reply and in the chat summary's Outputs, in Project chats too. Each card names the file with its kind and folder; HTML reports open in Nodex's Browser as the pages they are, other files open in a preview, and Open in lists every app that can open the file, with Show in Finder and Download a copy. Code the Agent edits in your repository stays in Review instead of showing up as an output, while a report it writes to an ignored folder such as `notes.local/` counts.
- Backups no longer wait for your Agents. Creating a snapshot from Settings → Backups or with `nodex backup create` works while chats are replying, and never pauses Codex, Claude Code or another Agent, including ones you run outside Nodex. A snapshot holds your Pages, Databases, Library Files and Projects and how your chats are organized; chat transcripts and each Agent's own history are no longer copied into every snapshot, which keeps snapshots small and quick.
- Restoring a snapshot rewinds your content, not your chats. Pages, Databases, Files and Projects return to the snapshot, while chats keep their latest messages and continue with their Agents; chats started after the snapshot stay, and chats you deleted stay deleted. Replies that are still running stop before Nodex restarts.
- Page stages are now Triage, Plan, Doing, Review and Done, words that fit any kind of work. Build is now Doing and Ship is now Done; your Pages keep their stage, and a stage you renamed keeps your name. Command-line and API callers use `doing` and `done`. Review now means waiting on someone else's verdict; checking an Agent's work round after round stays in Doing, where the Page's chat activity shows whose turn it is.
- Handing a Page to a chat moves it to Doing. Open in new chat, Send to chat and sending a Prompt start a Page that is still in Triage or Plan, so you no longer move its card yourself. A Page in Review or Done keeps its stage, and an Agent finishing its work never changes it.
- New chats now start at the top of Chats and of their Project, and chats are ordered by when you last wrote in them or a reminder brought them back. Agent replies no longer move a chat, so the list holds still while Agents work, and a chat's hover card shows that same time. Before, a new chat could land at the very bottom of a long list.
- Expanding the composer that floats over full-width content now shows the whole chat, not just the latest reply. It opens at the newest message and scrolls on its own without moving your place in the chat, with the same collapsed work, Find and message navigation as the chat itself.
- You can now tell at a glance which Agent does another chat's work. A subagent's details, its row in Subagents and its own header mark its Agent beside the model, such as Codex GPT-6.1 Sol under a Claude chat, and its header adds the effort it was given. A message another chat sent, an answer another Agent gave and a fork's origin name that chat with its Agent's mark instead of "another agent", and open it. Subagents that report back read like the row that started them, by name, and each name opens its subagent.
- Agents can retry Nodex tool calls safely with any `idempotencyKey` they choose, across turns and restarts. A rejected call now names each invalid argument and why.
- Send to chat sends a Page selection to the chat beside the Page in one click or with `⌘⇧↵`, without choosing a chat or a mode; its chevron still opens the chat picker, which lists the Page's linked chats first. Add to composer (`⌥⌘↵`) puts the selection into that chat's draft so you can add a few words before sending. Both shortcuts can be changed in Settings → Keyboard shortcuts.
- Waiting on another chat also returns once that chat starts waiting on you for an answer, a secret or an approval, and Agents see a chat's waiting state the same way whichever Agent runs it.
- Chats waiting for your answer or approval show an orange question bubble instead of the blue unread dot, so waiting and unread can be told apart at a glance. The same glyph marks waiting chats in collapsed Projects and Sections, chat and side chat tabs, the Project chat picker and a Page's chat activity.
- `C` now captures a thought to the Inbox where you are instead of opening the new-page form. You just write; Nodex names the message, or you can name it yourself with Add title. It lands in your Project's Inbox when you are in a Project or one of its chats, and in your main Inbox otherwise, without taking you anywhere. The full-window `V` form is gone; a board's own New page still opens the page form.
- `⌘⇧D` in a Project's chat now opens that Project's Inbox, the same Inbox its Agents send to, instead of your main Inbox.
- A chat in the sidebar keeps showing the status of the page it started from when more pages are linked to it, instead of showing none. The first linked page that still exists is the one it follows.
- New page in a New tab now creates the page in its Project's database instead of Space, where it gets a key and a status and sits with the Project's other pages. A page made from a chat is also linked to that chat, so the page keeps a way back to the chat after its tab closes. Chats without a Project still put new pages in Space.
- Images in a chat message now reach the Agent as images, not as text that names them. A Page image you copy and paste into a chat or the Inbox joins the attachment row as the image itself, whether it was copied with its Library reference or as a local path. An image written into the message, or into an edit of it, travels as an image marked where it sits and numbered after the attached ones, and a file on disk keeps its path so the Agent can work with it. A web image stays a link the Agent can open.
- A sent message shows the images its text refers to right there, as small images that open in the message's image viewer alongside its attachments. Right-clicking one of a message's images offers the same actions as an image in the Agent's reply, including Add to chat, Copy image and Reveal.
- Editing an Inbox message no longer asks for a new suggestion every time you pause. The suggestion stays beside the message, marked as written before it changed, and you can still confirm it or choose Suggest again. Opening, moving or renaming a message's Page leaves its suggestion as it was.
- Inbox suggestions take a short look around before proposing where a message goes, instead of judging from its few words alone. The suggestion Agent reads the Project's files, searches the web, and points the chat it suggests at what it found, so that chat starts from the right place on a model that fits the work. Notes and reminders are left as they are, and your routing preferences can tell it when not to look. Suggestions see only what Nodex gives them, never your personal Agent instructions, skills or MCP servers, and their prompts no longer restate your project's agent rules.
- Inbox suggestions no longer plan delegated parts of a new chat. A chat suggestion now keeps what you asked for in its prompt and lists what it added on its own beneath it, such as a hint to hand part of the work to another model or a file it found worth reading, each with a checkbox. Uncheck any you don't want sent; the chat's Agent decides how to delegate.
- Inbox suggestions read each message whole: its formatting, links and lists as you wrote them, and its images as images. A screenshot with a single line of text is understood for what it shows, and a chat started from the Inbox receives the message the same way.
- Images in a message you send to the Inbox now come first on its Page, matching how the stream shows them above the text.
- You choose when Inbox suggestions run: automatically for each message you send, only when you ask, or never, from the Inbox's settings gear or Settings → Inbox. Automatic suggestions pause when the suggestion Agent's usage is about to run out and say so above the composer; Suggest still works on any message.
- An inline equation in Pages, messages and the Inbox is now written only as `$$…$$`. `\(…\)`, and `\[…\]` within a line, mean the parentheses and brackets themselves, as GitHub reads them. `\[` and `\]` on lines of their own still make an equation Block, and Agent replies in chat still show both spellings as equations.
- An Agent woken by a finished delegated task now continues from the task's result right away instead of first asking Nodex for it. Results up to 16 KB in total arrive with the wake; a longer one is still read with `task_status`.

### Removed

- Send & wrap is gone from Send to chat. Sending leaves the Page as it is; use a Prompt when you want the Page to keep what you asked and where it went.

### Fixed

- Nodex opens existing Profiles after an upgrade even when they contain older chat cleanup records or Pages written by an earlier Markdown serializer.
- Codex chats running side by side no longer all stop at once. When one chat's output arrived faster than Nodex could keep up, or Nodex failed to record one of its events, Nodex closed the Codex process the chats share, and every reply ended with "The provider event stream closed unexpectedly". Now only that chat catches up with Codex while the others keep going, and replies whose Codex process does stop resume on their own.
- An Agent that delegates tasks now always learns how they ended. A brief local read failure as a task finished could leave it shown as working to the delegating chat until Nodex restarted, so the Agent was never woken; Nodex now retries that handoff and rechecks unsettled tasks every minute.
- Changes that finish saving during a brief slowdown are no longer reported as failed. Nodex used to show a timeout or cancellation for a save that had already completed.
- Cancelling worktree setup now waits for its commands to stop before removing the worktree. If a command cannot be stopped, Nodex keeps its files and reports the failure.
- Agents can use the in-app Browser when you start Nodex from inside another desktop app, such as from its terminal, or when that app shares your Codex settings. Browser actions used to fail with "native pipe path unavailable" because they tried to reach the other app's private services; Nodex now ignores what that app leaves behind and keeps its Browser on its own.
- Hovering an Agent's reply now shows when it arrived. Claude Code, Codex, OpenCode and ACP chats keep each reply's time, and it stays the same after you reopen a chat or restart Nodex.
- Automatic snapshots now keep their schedule when you restart Nodex often. The next one is due one interval after your newest snapshot, Nodex takes an overdue one shortly after it starts, and a failed attempt is retried sooner instead of waiting a full interval.
- A Claude Code chat whose transcript was removed from Claude's history now continues instead of failing. Like Codex chats, its next message starts a fresh Claude session that receives the chat's earlier messages.
- The Changed files list in Files and Review no longer blinks while Git status refreshes. It keeps showing the current list until the refreshed one is ready, including in repositories with untracked files.
- A stage you rename in a Database now shows its new name everywhere: Board columns, List groups, filters, Page search, mentions and Move to no longer fall back to the default name.
- Agent replies are no longer marked failed when Nodex, not the Agent, has a hiccup. A local read failure could fail several running replies at once with "Provider turn failed." while their Agents kept working and even finished; Nodex now reconnects to the Agent and keeps the real outcome, and failures that start in Nodex say what happened.
- A delegated task can no longer stay "working" forever after a failure. Every running reply is checked against its Agent, so a follow-up sent into a task that was still finishing its previous turn completes with that turn instead of hanging, and its delegating Agent is woken when it ends.
- Returning to a chat whose side panel shows a large file no longer freezes the window. Files appear at once as plain text and gain syntax colors in the background, a large file becomes editable as soon as its colors arrive, and switching back to it later shows it highlighted and editable right away. Source views of Page Files open the same way.
- Large diffs in Review and in chat no longer freeze the window. They appear at once and gain syntax colors in the background, and returning to a chat shows them highlighted right away.
- Show changes on a very large or heavily edited file no longer freezes the window. The file stays open and editable with a note that the comparison is too large to show, instead of a retry that could never succeed. Comparing your unsaved edits with a version changed on disk works the same way.
- Searching chats from the command palette now finds every chat by its title, including chats beyond your most recent hundred, Claude, OpenCode and Agent Runtime chats, and any part of a Chinese or Japanese title. A typo or a branch, Project or pull request name finds a chat too. The same search powers chat mentions, Send to chat and adding a chat to the composer. Message history is searched once you pause typing; a slow or unavailable history no longer hides title matches, and the palette says when some history couldn't be searched.
- Editing a sent message in an Agent chat now replaces only that message and what came after it, never earlier messages. Messages that can't be edited that way no longer show Edit.
- Long chats can recover from context exhaustion with Compact and retry while keeping their history and original request. Delegated results already received by the Agent are no longer sent again after a failed reply.
- Opening a side chat's notification now returns to the chat you opened it from, with the side chat selected in its panel, instead of showing the side chat alone. Replying from the notification goes to the side chat.
- Replying to an Agent chat from its notification now sends your reply. Before, it opened the chat and dropped what you wrote.
- Starting a side chat with `/side` and a message no longer leaves that message in the side chat's message box, where pressing Enter would send it a second time.
- A chat no longer stays marked as waiting after one of its delegated tasks asked a question and finished. A chat now waits only on what needs you: its own questions once the Agent stops working, approvals, and its side chats' questions. A question left at the end of a turn sends one question notification rather than a completion too, and a finished task's unanswered question no longer keeps Nodex's Agent process running.
- Collapsed Projects and Sections now show when any of their chats is waiting or working, including Agent chats the sidebar has not loaded, and a chat asking for approval or input shows as waiting instead of working.
- Sending from a Page to a chat that the sidebar has not loaded yet no longer fails with "This chat is no longer available".
- Add to chat in the Files tree now puts the file into the chat's composer every time, instead of sometimes appearing to do nothing until the chat redrew.
- Opening a Page with images no longer saves an unintended edit when its images load.
- Backspace while composing text with an input method, such as Chinese Pinyin, no longer cuts off what you're typing in a Page. The input method keeps your text, so its letters no longer end up in the Page.
- Images in chat messages that point to a file or to a Page's image now show instead of appearing broken. A file path, such as a Page image copied as a local path, shows that file, read from the chat's host when the chat runs on another machine, and an image copied with its Library reference shows too. Pages show images written as file paths the same way.
- Sending a Page that shows web images, such as status badges, to a chat no longer fails.
- Relative image paths in chat messages and Agent replies now show, read from the chat's working folder.
- An image written as `![caption](path)` in a chat message is no longer mistaken for a file mention.
- A `file://` link that names a network share opens that share instead of a local path with the same name.
- A queued message in a chat on another machine no longer reads its image paths from this computer.
- Copying from a Page no longer puts a backslash before periods, commas, question marks and `&`. A parenthesis or bracket in a paragraph used to leave most punctuation after it escaped, both in what you pasted into a chat or another app and in the text Agents read and edit. Now a backslash appears only where the character would otherwise become formatting, existing Pages are rewritten when Nodex updates, and web addresses copy without one, so they still open wherever you paste them.
- Web and mail addresses in plain text pasted into a Page now become links, while each line keeps exactly its text.
- Notes Nodex sends to wake an Agent no longer show up among your queued messages. When a delegated task finished while Claude was mid-reply, its "Delegated task … reached a terminal state" note sat in your queue, where Steer failed and Delete quietly cancelled the wake-ups for the rest of that turn's tasks. The queue now holds only what you and other chats sent; the Agent still continues on its own, and the chat shows which task finished.
- Clicking a tab's close button right after the tab opens now always closes it. The tabs used to shift under the pointer as the press began, so the release could land beside the button and the click did nothing.
- A subagent you already loaded in the Subagents overview no longer disappears when its status changes. A row that sorted past the loaded part of the list after an update used to vanish until you loaded more.

### Security

- While an Agent controls a Browser tab, it can take that tab only to web pages: redirects, embedded frames and pop-ups are checked the whole time it is in control, and the tab is yours again as soon as the Agent lets go.

## [0.5.0] - 2026-10-29

Plugins, ACP Registry and a smarter Inbox

### Added

- Scheduled tasks can ask in the Inbox before each run. The run waits as a message you can run, edit for that run, give another model, or skip. Tasks can also follow a Page as a runbook that every run reads and keeps current.
- Scheduled templates can propose dependency updates for approval or send security findings to your Inbox.
- Desktop context menus offer image and text actions, file and link destinations, diff commands, and editor clipboard actions. Save as uses a native destination dialog, including for remote files.
- Every panel's `+` opens a New tab in one click, listing the tools it can become, local servers and your recent pages; whatever you pick opens right where the New tab was. Typing in its address bar suggests tools, open tabs and pages before searching the web. Right-click `+` for the full panel menu.
- New page, in the New tab and panel menus, creates a page in Space and opens it beside your chat with its title ready to type, for quick drafts and notes.
- The Files viewer previews videos and audio, with seeking, volume, playback speed, picture in picture and fullscreen, and explains when a file such as an archive or office document has no preview. Its header copies the file's path in the form you need, opens it on GitHub, and opens media and documents in the app made for them.
- Files shows a text file's changes in place: pick Uncommitted, Unstaged, Staged, a commit or the branch to compare against, step between changes, switch between unified and split layouts, and keep editing while you compare. The file tree lists changed files above all files, with All changes opening Review, and the breadcrumb opens any folder's contents. Enable Git blame from the command palette to see who last changed the line you're on.
- Agent questions keep unfinished answers across reopening and restart, support partial replies after work stops, and show readable answer history. Private responses stay hidden in copied and exported text.
- macOS Appearance settings offer app-wide Font smoothing, enabled by default and synchronized across windows.
- `/fast` and `/ultracode` toggle Fast and Ultracode from a Claude chat's composer, and Claude chats highlight the words Claude Code reacts to in a message, `ultrathink` and `ultracode`, with what each does for that turn.
- Agents can find conversations by content, recover complete messages and activity through bounded continuations, continue chats with existing attachments, and follow exact Runs across restarts. Discovery stays in the calling Project unless Profile scope is explicit, permission limits apply to every send, and single-Run waits default to ten minutes with a one-hour maximum.
- Plugins in the navigation rail opens Customize, where you can browse plugin marketplaces and installed skills, see what a plugin does and includes before installing it, install, enable, try or uninstall it, preview a skill's instructions, and start a chat from a starter prompt. Settings › Plugins switches installed plugins, connected apps and personal skills on or off, shows the tools each app gives Agents, adds, edits and signs in to MCP servers, and upgrades or removes the marketplaces you added.
- Selected reply text can be added to a chat with optional numbered comments, or attached to an idle side chat without replacing its draft. Side chats inherit the current conversation and Agent settings across providers, use their first message as the title, keep their replies separate, and disappear when closed. Save as chat keeps a side conversation and its draft as an ordinary chat for later. References remain available in sent messages.
- ACP Agents can be added from the ACP Registry or as a local command, each with its own launch settings and environment, and an optional separate account folder. Settings shows each Agent's live state and next step, installs and updates the exact build you reviewed, signs in through the Agent's own method (including an interactive terminal), and imports conversations the Agent saved. The model menu offers setup for Agents that aren't ready yet.
- Codex and Claude Code conversations can be imported individually or in batches through one workflow, including by pasting a conversation ID or Codex thread link. Each copy retains its visible history and continues as a Nodex chat independently of the original, with a replacement working directory when needed. Setup migration stays separate.
- Codex chats suggest a next message after a reply, even when you switch away. Accept a suggestion with Tab, Right Arrow or Enter, then edit or send it normally. Show predictions in General settings controls the feature across windows and restart.
- Chats offer Fork in the sidebar context menu and Chat actions, with the current directory or a new Git worktree as the destination.
- Clear a chat's context from Chat actions or with `/clear` to start fresh on any Agent without leaving the chat. Its panels, working directory, linked Pages and earlier messages stay; Agents just stop receiving what came before.
- Claude subscription usage appears beside Codex at the foot of the navigation rail. Each account gets one ring for the limit that runs out first, and a card lists every window with its reset time and when Claude Code reported it. Readings refresh every five minutes while Agents are running and whenever a card opens, match across windows, and are labeled honestly when old, failed or missing. The card can also sign Claude Code out.
- Sign in to an optional Nodex Account from Settings through your browser, while Nodex and your existing Codex and Claude sign-ins keep working without one.
- A new chat suggested in the Inbox shows the Agent, model and effort it will start on when you hover its decision, apart from the Agent that wrote the suggestion. Its menu half, and Handle manually, can start that one chat on another model, effort or speed, or make the choice the default. The Inbox's settings gear changes the suggestion model and the model, effort and speed of every chat the Inbox starts, right in the Inbox.
- Inbox suggestions choose the model for each new chat from what every model does well and how much of each Agent's weekly budget is left, and can plan the work: the chat's Agent hands separable parts, such as a backend behind a carefully designed UI, to economical models through Nodex. The plan shows beneath the suggestion before you confirm, and you can change any of its models or drop a part. Nodex's model guide ships with the app and your routing preferences take precedence over it.
- A chat started from the Inbox opens with its message's Page beside it, so what it was started from stays in view while you follow the work. Settings → Inbox can turn this off.
- A chat linked to a single Page shows that Page's status at the end of its sidebar row whenever the chat is idle and read, so you can see where each task stands without opening the board. Its hover card names the Page and opens it beside the chat.
- An Inbox message whose work has already started elsewhere says so at the start of its text: its Page's Board status once it has left Triage, and the chats it is linked to with their live state, one click from opening them.
- A chat can sit on either side of its tabs: Move to right pane or Move to left pane in Chat actions swaps them, and new chats follow your latest choice. In full view the chat becomes the first tab, with its own Chat actions, so you can switch between it and your tabs without leaving full view. `⇧⌘F` enters and exits full view.
- Pages and messages are written in Nodex Markdown: GitHub Flavored Markdown, read the way GitHub reads a comment, with directives for toggles, Page references, mentions and the other Blocks Markdown has no word for. Agents fetch, patch and replace a Page in this one exact text without losing its Blocks' identities, and copying or exporting gives portable Markdown other apps read as written.
- Images can sit within a line of text, as badges and icons do on GitHub, and open full size when clicked; an image on a line of its own stays an image Block.
- Code blocks in chats and previews can wrap long lines, with the choice remembered across windows and restart.

### Changed

- Dark mode uses darker surfaces and brighter text for clearer contrast. Code blocks and tool output use the same dark palette when the rest of the app is in light mode.
- Model menus set effort on one slider and offer Fast and Ultracode controls when the selected Agent supports them. Tooltips explain each mode, the model button shows active modes, and scheduled tasks choose their Agent and model separately.
- New Pages, Databases, Canvases and copies appear at the top of Space Content instead of after everything else, so they stay visible without Show more.
- Finished Claude Code, OpenCode and other Agent replies read like Codex ones: each Turn's work folds under `Worked for <time>`, leaving your prompt and the complete reply in view.
- Command K brings chats, Pages, files, and full-text file search into one glass window, with host-aware folder and file-type filters, recent searches, exact match navigation, expandable results, and searchable Settings and themes.
- Settings is easier to find your way around. Agents, Conversations and Hooks sit together under AI, and Agents lists Codex, Claude Code, OpenCode and other agents as short cards, each opening to its own setup. General is split into App, Chats, Writing, Files & links, Notifications, Privacy and Troubleshooting, with each update and sharing preference on its own row. Searching for a setting, in Settings or Command K, lands on its group or opens the right Agent's card, as does choosing Manage on a chat.
- Messages are read with the same Markdown rules as Agent replies, the way GitHub reads a comment, so a message looks the same in its bubble, its Page and the chat that receives it.
- Copying from a Page puts Markdown on the clipboard as plain text, so nested lists, images and formatting paste as written into Markdown editors, chat apps and Composers.
- Plain text pasted into a Page gives each line its own Block. Text written in Markdown, such as an Agent's reply copied from a terminal, still becomes its headings, lists and formatting.
- Codex reuses the user's native home, including configuration and hooks, without selecting a separate directory from Profile history. Changing the Codex home takes effect after restart; native conversations enter the sidebar only when explicitly imported.
- Chats automatically load earlier messages as you scroll up, preserve your reading position, and offer retries beside any history that could not load. Imported conversations can be browsed beyond the previous history-window limit.
- A message sent from the Inbox to a chat stays tied to that chat. Its Page shows the chat and its live status on its Board, List and Page, and its status moves from Triage to Build, Plan or Ship as the message is handled, without overriding a status you set yourself. History leads with work still in progress until you mark it done, and a decided message shows where it went before it folds away.
- An Inbox opens a message's Page beside itself, so you can read or edit it without losing the stream. Opening the next message's Page replaces it until you start working in it.
- The Library Inbox's Database appears in Space with the rest of your content. Like a Project's Database, it can't be archived while the Inbox depends on it, so earlier messages never end up in an archived copy.
- Every Agent's thinking reads the same way in a chat and stays where it happened. While an Agent thinks, a one-line status shows a few lines of its latest thinking beneath it. Afterwards each thought folds into the work around it, or reads Thought for its duration on its own, and opens in full.

### Removed

- Removed runnable prompt sections from Pages. Their content and linked chats stay intact; use Send to chat for selected content or the whole Page.
- Ultrathink is no longer offered as an effort level. Writing "ultrathink" in a Claude message still asks for deeper reasoning on that turn, and messages now reach Claude exactly as you wrote them.

### Fixed

- Workbench windows on Windows group under the Nodex taskbar icon.
- Windows can download updates when GitHub redirects the installer download.
- Stop now ends the background shells and monitors a Claude Code chat leaves running, instead of doing nothing, and Codex chats can stop a single background terminal. Every chat's summary lists its background work by name, with how long each task has run and its latest output, and stops one or all of them, in place of the composer's "Waiting for background tasks" line and terminal card. Stopping a delegated task also works when it is between replies, and restarting Nodex no longer adds an empty "Background activity updated" turn to chats whose background work it ended.
- Finishing or cancelling a CLI command no longer closes Nodex and interrupts active chats. Desktop recovers interrupted Core connections without repeating chat dispatches, and fatal errors retain private diagnostic records with a readable incident reference.
- Claude Code chats can keep their working directory while switching between a Project's Sources. Source changes and moves to another Project apply before the next message without interrupting background work.
- Choosing Ultracode for a Claude chat now actually turns it on, at whatever effort you pick instead of forcing Extra High. When dynamic workflows are off for your Claude account, the toggle says so instead of silently doing nothing.
- Changing a Claude chat's model, effort, Fast or Ultracode no longer restarts Claude Code, so it applies right away even while background agents, shells or workflows are running. If a change cannot be confirmed, retrying restores the complete choice before sending the next message.
- The Composer context ring reports Claude Code, OpenCode and other Agents’ current usage, restores it when reopening a chat, and distinguishes unavailable readings from an empty context.
- Space Content keeps its order when you open a Page, Database or Canvas, and every sidebar list remembers how far you expanded it with Show more after switching between Home and Space, reopening the window or relaunching.
- Claude's thinking no longer turns into replies the moment a tool call starts, and long thinking no longer stretches past the edge of the chat.
- Pasting into the chat or Inbox Composer keeps every line, and rich text from browsers, Notes, mail and documents pastes as its Markdown, keeping headings, emphasis, lists, links, code and tables.
- Unread dots clear when you view a chat or its reply finishes in the foreground, without switching away and back. Manually marked unread chats stay unread until new activity or interaction.
- Chat completion notifications include the Agent’s reply after execution ends and preserve readable content from Markdown, including code blocks.
- Existing Profiles upgrade without rejecting saved paragraphs that begin with Markdown punctuation, while preserving their content and edit history.
- Completed undo history no longer stalls background cleanup after a Profile upgrade.
- Archiving or deleting an Inbox message withdraws its outdated suggestions so other messages keep receiving advice, including after restart.
- Editing an earlier message across Agents removes the withdrawn context when continuing or switching Agents, including after restart. Forks retain the history they inherited without restoring messages withdrawn before the fork.
- Chats distinguish automatic retries, recovery and terminal failures, retain error details for inspection, and let you continue a failed reply without replaying the original request.
- Scrolling up in a chat keeps your reading position instead of reattaching to the bottom during layout updates.
- Scrolling up right after sending a message moves the chat by the full mouse-wheel or trackpad distance, instead of a few pixels per notch while the space below your message shrinks.
- Offline Profile backups work with Claude Code and OpenCode chats, preserve required Claude history, and ignore unrelated active Claude sessions.
- Sidebar chats can be dragged into empty or collapsed Sections, including chats that have not started yet, with consistent destination feedback and reliable moves back to Projects, Chats and Pinned.
- Images sent while steering a running chat remain visible with their message, including after activity is collapsed or the chat is reopened.
- Codex tool calls retain their action titles, source icons and rich results, including JavaScript calls and image outputs.
- Codex usage no longer disappears after a single failed refresh or a partial usage update; the last reading stays visible and says how old it is.
- Long Claude Code, OpenCode and ACP chats show the message navigator beside the conversation, listing every message you sent with its reply preview, and jump to messages whose history has not loaded yet.
- Claude Code and OpenCode slash menus retain supported chat actions, including Fork, Side, Merge back and Compact.
- Forking a chat can continue from its latest eligible history without requiring a Git checkpoint, and Claude Code forks retain the selected Agent instance’s native history.
- OpenCode chats offer editing of earlier messages, rewinding the conversation before continuing from the edit.
- Image attachments follow the selected Agent model's capabilities, with a clear explanation when support is unavailable or not yet known.
- Starting a chat from a Page or Scheduled uses its selected Agent and model, including when Codex is unavailable.
- Codex subagent details load and retry their conversation history without a "Thread is not registered" error.
- Code blocks in chat replies use dark-theme syntax colors in the dark theme, instead of near-invisible light-theme colors.
- Context compaction in chats appears as a quiet activity row instead of a divider, says whether the compaction was manual or automatic, reassures you when a long compaction is still working, and no longer reports a stopped compaction as finished.
- Inbox History shows the live status of chats run by Agent Runtime instead of leaving them at Starting.
- File edits in Agent chats show each file's real line counts and diff instead of `+0 -0` and an empty preview. This covers edits that touch several files, created and deleted files, and edits from Codex, Claude Code, OpenCode and ACP Agents.

### Security

- Agent shells stay connected to their owning Profile when Nodex is launched from another Nodex Agent shell.
- Updated the desktop runtime and content-processing dependencies to address certificate, sanitization, parsing and request-handling vulnerabilities.

## [0.4.0] - 2026-10-22

An Inbox, and Agents that work together

### Added

- Home and Space separate chats and Projects from content browsing while remembering each destination. The navigation rail remains available with the sidebar hidden, and each split panel has an Open tabs chooser with live titles and counts.
- An Inbox above New chat captures thoughts, todos and questions as Pages without first choosing a Project, and opens them as tabs beside itself. A suggestion Agent names messages and always proposes a concrete next step for confirmation, with exact targets and grouped scope visible. Drafts and confirmed inputs survive interrupted replies, edits preserve concurrent changes, and grouped filing has one atomic Undo. Busy chats receive confirmed messages into their own queue. Settings reuse available models while refreshing. Handled messages leave for History, and a message sent by mistake can be deleted for good. Agents and `nodex inbox send` can leave messages in the Inbox of the Project they work in. Messages are written in Markdown and can carry pasted, dropped or picked images, and the stream shows each message with its formatting and images. A message marked important stays within reach: while it is out of view, the Inbox points back to it with how long it has waited.
- Appearance settings can choose UI, content and code fonts separately for light and dark themes, with independent UI, code and Page text sizes that stay consistent across windows and restart.
- A started chat can continue on another Agent: choose another Agent's model and the next message carries the conversation so far to it, including in finished chats. Returning to an earlier Agent resumes its own conversation with only what it missed, and the transcript marks each handoff. Agents can do the same for another chat, and each model keeps the options last chosen for it.
- A fork can merge its finished work back into the chat it came from with `/merge`; that chat's next message carries what the fork found, on whichever Agent it uses. Agents can merge forks they manage.
- Codex and Claude chats can delegate work to each other, open each child's conversation, and receive results after the parent Turn ends. Delegated work, result delivery and cancellation survive runtime restart, while Profile snapshots preserve the complete execution history and native conversation identities.
- Chats can use configured OpenCode models, including Kimi and OpenRouter providers, through the shared searchable model menu, with native options and questions. OpenCode is enabled by default, initially showing its `-free` models with other models available through Show all models. If OpenCode is missing, its official installer is available directly from the model menu and Settings. Independent profiles preserve model choices, and conversation history restores each prompt with its replies across restart and pagination.
- Local tasks can use Claude Code with its existing login, configuration, skills and tools in the shared conversation UI, including images, native model and effort choices, questions, task details, steering, compaction, forks and session recovery. Chats can start in the Project folder or a managed worktree with the selected starting state and setup environment, then move between them while retaining the same native conversation and uncommitted changes. Existing CLI conversations can be connected to a Project or projectless chat and inspected through their native history. Separate profiles support environment variables, encrypted tokens and custom models. Application tools and scheduled tasks use the selected native profile.
- Dictation streams into your draft by default, preserves edits when the cursor moves, and offers captured speech for recovery after an interruption. Streaming uses authenticated desktop connections with workspace and system-proxy routing, and performance details identify handshake rejections and timeouts.
- Admitted Codex chats can start realtime voice with microphone and output mute controls. Calls stay active while switching chats within the same window and release their microphone when ended or cancelled.
- Voice settings can manage an account dictionary when available.
- Voice settings can transcribe a selected WebM file and retain its audio and text with recent recordings for copying or retrying.
- Chats render interactive HTML responses with calendars, tooltips, tabs, carousels and icons in isolated widgets. Fullscreen viewing and switching chats within one window preserve the live document; saved selections recover when it is rebuilt, follow-ups can use saved model state, and authorized downloads and image copying are available. Authored adjustments can preview changes and send them with the next request.
- Chats show created conversations as navigable results with reply previews. Opening them preserves the execution host and pending worktree identity; child conversations open in their parent context.
- Assistant responses support expandable details and formulas written with slash delimiters or math code fences.
- Suggested tasks prepare a focused draft in the source Project, ready for review and sending.
- Message images can open in a separate read-only tab, copy their contents or web address, add an attachment to the chat, and download a copy.
- MCP Apps in chat messages can add context to the draft and voice call while preserving updates that arrive during submission.
- Files can preview remote text, Markdown, images and PDFs while preserving the source host when pinned or reopened.
- Any earlier message in a chat can be edited, not only the latest. Sending the edit continues the conversation from the rewritten message with its images and attached context, replacing every later Turn while leaving files untouched. Local Codex and Claude chats now offer editing too, and an open edit keeps its draft while you scroll.

### Changed

- Database Pages show only the properties that have something to say. Empty properties wait behind one `N more properties` row and keep their place while you fill them in; **Always show** in a Database's Page layout pins a property that should always prompt for a value.
- Pages open in one steady layout: properties appear as soon as the Page is selected, the title keeps its weight and line breaks, and the body fills in without a placeholder flash.
- Markdown written with `*` or `+` bullets, `1)` numbers, lists nested with spaces, or tables with short `| - |` rules keeps its lists, nesting and tables in Pages, and a paragraph that merely starts like a list or heading stays a paragraph.
- The messages you write in a chat show in the same message style as the Inbox: lines you wrote together stay together, bare links are clickable, and long messages collapse the same way.
- An unsent chat draft keeps its images across a reload or restart, not only its text.
- Scheduled has its own sidebar of upcoming tasks with search, status filters and task actions. Cron tasks open as folders of their runs, runs and Heartbeat chats open without leaving Scheduled, and tasks are created and edited in a focused dialog. A selected task reads as the conversation that set it up, with a reply box for follow-up questions.
- The composer that floats over full-width content can be dragged to any corner or the bottom centre, resized from either edge, and minimized to a bubble that keeps its own corner. Its header with chat and location controls unfolds while you type, clicking it expands the latest reply above the prompt, and an unread reply appears as a card you can open or dismiss. Size and position are remembered.
- A Project now opens on its own Inbox. Thoughts about the Project land there as Pages on its Board, suggestions stay inside the Project, and the sidebar counts what is waiting. The Board opens beside the Inbox as an ordinary tab, and `⌘⇧D` captures into the Inbox of the Project you are in.
- Nodex starts faster by loading optional panels when opened, with a restart action if a view cannot load.
- Agents can read and write all Projects, Pages and Library resources in the current Profile, including across Sessions and from background tasks. Native execution uses full access and automatically approves permission requests while retaining questions that need your input.
- Long chats display bounded history while restoring execution, update streamed items independently, and give foreground history requests dedicated capacity. Persisted and live voice segments keep their native order alongside text; missing promoted content and failed item-history pages can be restored in place. Completed responses show their available outputs, and active voice work keeps its live status. Sending, expanding tools, and resizing the composer preserve the reading position; Find includes all assistant messages and retained voice text, with highlights restored as visible rows change.
- Queued follow-ups show native and captured local messages together, with editing, ordering and delivery routed to each message's owner. Widget requests wait for the native queue to drain before submitting their confirmed context.
- New Profiles reuse native Codex login, settings and skills by default, with safe directory switching, a shared native conversation chooser, and desktop tools scoped to each Nodex Profile. An independent account directory can change the active login after restart while retaining the same conversation history.
- Nodex is now distributed under the Apache License 2.0.

### Removed

- Intel Mac builds. macOS releases and automatic updates now support Apple Silicon only.

### Fixed

- Terminal output failures no longer trigger runaway error reporting and memory exhaustion.
- Existing Profiles open reliably after an upgrade and resume background cleanup while preserving saved document content.
- macOS notifications wait for system authorization before sending, and Settings shows the current permission with an action to allow notifications or open System Settings.
- Terminals retain startup events and release processes that exit before attachment completes.
- Deleted Pages are cleared from local storage once their retention period ends instead of being kept indefinitely.
- Retained edits that cannot be received can now be removed from this device after confirmation, clearing their warning without changing current documents.
- Dictation recovers incomplete streams without duplicating completed segments, respects account availability and language settings, and preserves newer clipboard contents during global paste recovery.
- Global dictation no longer disappears with service rollout changes. Voice retains global shortcut and dictionary settings, and its sound preference applies to both capture surfaces.

### Security

- Hardened rich-text paste, equations, diagrams, and configuration parsing against malicious input.

## [0.3.0] - 2026-09-20

ACP Agents and Sidebar Sections

### Added

- Command Palette can now search local workspace files and open previews, with directory completion shared across file-search surfaces.
- Local agent tasks can discover Projects, create, fork, and move Sessions, send follow-ups, manage scheduled tasks, wait for tasks to complete or need attention, read and edit authorized content, open files at a line and targeted Review sources, navigate Sessions, use bundled document dependencies, arrange tabs, and organize the Sidebar through native application tools that respect the Turn's permissions, including verified Full access for tasks without a Project. Workbench context follows each accepted message or steer, reports missing context without blocking submission, and preserves exact long-path file targets through preview and pinning.
- Local Full access Agent tasks can now work with Nodex through the bundled CLI, with automatic task context, command help organized by task, complete write examples, direct text streams, bare resource IDs, SQL reads across Page bodies, properties, saved Views and Files, ranked Page search, atomic schema/View configuration with saved filters, Property batches that preserve the original read versions, atomic Page creation batches, and file-based drafts that preserve Block identities and reject conflicting edits without replacing the whole Page.
- Page and Canvas unsaved edits can now be reviewed, restored or saved as a separate copy, with reversible discard, automatic confirmation of already saved drafts, and recovery across restarts and windows. Retained packages remain individually visible after closing a document or losing the Core connection, with complete local export even when reception or preview is unavailable.
- New tasks can run through enabled local ACP Agents with durable session recovery, negotiated controls, bounded transcripts, cancellation, and explicit local-code trust settings, while Codex remains the full-fidelity default backend.
- Added custom Sidebar Sections for organizing Projects and chats in one durable mixed order, with drag-and-drop, context menus, bulk archive, Undoable deletion, agent tools, and multi-host Codex synchronization.
- Database Views now have independent Board or List identities, direct tab actions and durable drag ordering, inline typed Filter and Sort rules with personal publishing, plus a settings rail for View presentation, typed Source Properties, recoverable Property removal, conditional colors, and Page Property layouts. Property edits, manual ordering and ordinary Block promotions share whole-gesture Undo and Redo with Page body and title edits in interaction order: undoing a Block drop immediately removes the promoted Pages and restores the source Blocks, while Redo preserves their identities. History survives refresh, uncertain saves never undo an older action, and transfer prompts target only their own move.
- Library Files now exist independently of Pages, can be browsed, shared, versioned, granted, copied, and cleaned up from one Library surface, while each Page keeps only optional paths and body references. Block move/copy and keyboard cut/paste preserve shared File identity, Page and Canvas history read exact captured versions, and opt-in local-path copy exports captured versions for other desktop apps without delaying Cut. File details preserve selected identities and versions, show navigable usage locations and deletion constraints, and distinguish Page paths from shared content updates.
- Equations now support first-class block and inline TeX authoring, while Mermaid Code Blocks add secure local code, preview, and split views with fullscreen, copy, and image export.
- Code Blocks now offer a compact hover Action Bar, an exact searchable language catalog, plain-code copy, local line wrapping, and on-demand formatting, with matching read-only previews and no document changes from presentation state.
- Pages can now keep durable relationships to one or more chats, show working and unread activity directly in Board and List, and manage those chats from Page Stage across restarts. Sending Page text and images from selection or Block menus uses the same chat picker and preserves the submitted image content.
- Added reliable Composer and macOS global dictation with microphone selection, streaming-to-buffered recovery, recoverable recent recordings, inline Voice shortcuts for hold, double-tap hands-free, or single-tap activation with validated global chords, dictionary-aware cleanup, app-level recovery notifications, clipboard-safe cross-application paste, and per-recording performance details showing the actual transcription route, cleanup latency, and connection failures.
- Added atomic mixed selection editing for Page, Canvas, and Database owners, including complete selection- and caret-targeted copy/cut/paste across consecutive commands, nested editors, and multiple windows; portable HTML/text fallback outside Nodex; preserved nesting when copying File references as local paths; race-safe native clipboard handoff; identity-preserving first cut paste; structural Duplicate/Move/drag; semantic Backspace merges across atomic Blocks; and chronological Undo/Redo that keeps later text edits ahead of earlier structural actions, including while commands are pending, and preserves earlier local edits through structural restoration. Cut and Database View drops show immediate progress while content is being saved, with source and destination indicators clearing independently.
- Subpages can now be turned into text, headings, toggles, lists, quotes, callouts, or code without losing their title or body; Undo restores the original Page and its identity.
- Page mentions now support `+` and `[[`, can create a child Page from the current query or under another Page, and keep Page creation, inline mention, and Undo/Redo atomic.

### Changed

- Chat unread indicators now stay separate across accounts and execution hosts, with read-state changes synchronized independently between windows.
- Nodex now requires macOS 15 Sequoia or later so the desktop app and its native Agent toolchain share one supported system baseline.
- Long chats now open from a bounded recent tail, load older turns and persisted search results on demand, preserve large tool output while loading older history reliably, and fork, edit, create Side chats, or export without first loading the complete transcript.
- Subagents now share consistent activity, status and navigation across the transcript and overview. Read-only details load without resuming execution; collaborative children open independent tabs and support @ mentions. The duplicate composer list is removed, and parent stop, archive and deletion follow native descendant lifecycle behavior.
- Nodex now upgrades supported Profiles with a verified backup, current-only Block Document schemas and projections, independent Library File identities and exact history with preserved image and attachment bytes, bounded operational history, Core-owned Sidebar organization, coherent single-layout Database Views with typed query rules, Source-owned Page Property layouts, and safe retention for interactive editor history.
- Permission selection now keeps custom config details out of the Composer menu and confirms the capabilities granted before enabling Full access.

### Removed

- Removed the legacy Agent runtime, provider and harness settings, application-owned provider credentials, and its import source; Codex now uses the pinned native app-server supply chain and runtime-owned authentication.

### Fixed

- Fixed Shell output repeating completed command results during streaming; repeated lines emitted by the command remain intact.
- Fixed reordered or replaced Blocks retaining another Block's toggle hints or control actions.
- Fixed local images failing to decode or export in the installed app, and code blocks failing to highlight when their language uses a display label or alias.
- Fixed retained Documents without an owner blocking automatic Page history checkpoints.
- Fixed Page, Canvas, and manual version saves failing in Profiles used for more than a week.
- Fixed Page and Canvas sync getting stuck after a lost subscription; structural edits now have cancellable save waits, and rejected or uncertain edits remain available as explicit recovery exports with accurate local-save status.
- Fixed copying or cutting nested Blocks losing their hierarchy when pasted, including consecutive Images and copies that export File references as local paths.
- Fixed delayed editor pastes inserting at a moved cursor; paste now retains its original position and cancels if that position disappears.
- Fixed Page Stage returning to the top or drifting after tab switches when images, equations, diagrams, or other Blocks changed height; Page tabs now restore a semantic content anchor, continuously absorb delayed layout, and keep image geometry stable throughout loading and failure states.
- Fixed Page and Canvas content links opening in an unrelated split group; source-relative navigation now stays in the invoking tab group across Project, Session, and Pages scenes.
- Fixed automatic editor formatting and typing links collapsing into the preceding input history; Undo now restores literal syntax first, Redo follows the same intent order, and remote collaborative edits remain outside local history.
- Fixed creating a snapshot blocking Settings and Store writes for tens of seconds on large Profiles; snapshots now run as cancellable background jobs with live progress, preserve full restore-grade validation, and keep automatic backups inside both count and storage budgets.
- Fixed idle automation, reminder, and maintenance polling growing Profiles indefinitely; Core now plans due work without writes and trims replay and idempotency evidence within explicit safe windows while preserving semantic history.
- Fixed special Blocks displaying or retaining children inconsistently: callouts and quotes now enclose their complete subtree, leaf/resource Blocks reject nesting at every write boundary, and existing invalid parent edges are migrated without losing IDs or reading order.
- Fixed Page Status and other Database Property edits reverting after some Profile upgrades; Store migration now rebuilds the complete Document and scheduled-Page projection bundle, validates it before readiness, and keeps pre-upgrade clipboard and Undo capabilities usable.
- Fixed macOS launches appearing blank or unresponsive while a Profile opens or upgrades; the restored Nodex window now shows its branded, native-material startup state immediately and remains the same window through Workbench readiness or recoverable failure.
- Fixed queued follow-ups disappearing or running after interruption: queues now survive restarts, pause atomically when a turn is stopped, preserve in-flight and failed rows for retry, resume in strict order, retain captured permission and service-tier choices when another window delivers them, and keep fresh steers independent from the existing queue.
- Fixed follow-up messages losing retained model or collaboration instructions, ignoring personality changes, or replacing explicit setting resets when another window executes them.
- Fixed chats and Side chats sometimes remaining on a loading screen after restoration completed or failed; renderer attachment now updates atomically, failures are explicit and retryable, and cached transcript content remains visible during recovery.
- Fixed packaged macOS dictation failing before capture by aligning signed microphone capability, awaited TCC permission, and trusted audio-only Electron Session access.
- Fixed retained Page editors crashing the renderer when table handles or another floating editor control survived a tab switch; mounted DOM capabilities and transient UI state now follow each EditorView attachment while document and undo state remain retained.
- Fixed backup history and retention failing after an upgrade when a Profile contains cleanup receipts written by an earlier durable outcome format.
- Fixed large, clean Profiles reopening slowly by reusing one single-use validation receipt after a graceful Core shutdown; interrupted, migrated, restored, or otherwise changed Stores still receive complete integrity validation before opening.
- Fixed digit-leading Block titles without a shorthand separator being reported as malformed shorthand during Database promotion; authoring preview and Core promotion now use the same explicit boundary rules.
- Fixed moving the final Block from Page Stage into Board or List failing or destabilizing the source editor; the move now completes atomically, leaves a blank editable Page, and can restore the exact original content with Undo.
- PDF files now render natively inside Files with selectable text, safe links, page navigation, fit-width and percentage zoom, and bounded offscreen work instead of depending on Chromium's embedded PDF frame.
- Fixed Core-backed views intermittently timing out during larger searches or maintenance; interactive work keeps reserved capacity, Full Page search avoids pathological SQLite query plans and preserves multi-term evidence, stale searches cancel silently end to end, and slow requests return typed Core outcomes instead of arbitrary transport failures.
- Fixed background retention and automation work making the sidebar or Pages fail with Core deadlines on slower Macs; maintenance now yields in bounded slices, background work cannot starve interactive requests, the sidebar preserves its last known state during transient failures, and Page opens retry brief Core contention before asking the user to retry.
- Hardened imported and pasted rich documents against resource exhaustion by bounding table dimensions and replacing backtracking Markdown block parsing with linear scans.

## [0.2.2] - 2026-08-18

Linked Pages, MCP Apps and Nightly

### Added

- Added an opt-in Nightly update channel with signed, notarized mainline builds, isolated Sparkle feeds, and an in-app Stable/Nightly selector.
- Added coherent Page connections: inline `@Page` mentions, live `/Embed page` references, internal Page links and contextual deeplink paste, typed `/Subpage` creation, and authorized `Referenced by` navigation in Page Stage.
- Added shared image preview and restorable right-panel editing for uploaded and generated images, including direct Composer entry, New Chat and queued edit submission, zoom and pan, positional comments, removal masks, aspect-ratio edits, and Focused/Canvas generated-image workflows.
- Added interactive MCP Apps with thread-scoped tools and resources, stable inline/right-panel/fullscreen presentation, and a Main-owned isolated Electron sandbox that denies guest permissions, popups, navigation, downloads, and unauthorized network access.
- Added a dense, virtualized task List with Core-backed grouping, nested sub-pages, automatic windows, shared Board selection, inline Property editing, keyboard and bulk actions, atomic drag-and-drop, conflict recovery, and Undo.
- Added native NFM Block promotion into List views, with exact gap and group targets, truthful derived-sort feedback, task shorthand, Move/Copy, and atomic Undo shared with Board.
- Added short, searchable IDs for Database Pages, with Core-confirmed prefix setup, default-on List and optional Board display controls, consistent copy actions, authorized historical lookup after moves or prefix changes, explicit ambiguity handling, and CLI/Agent resolution alongside canonical UUID identity.
- Added Relation Properties for linking Database Pages, with secure previews, paged editing, and contains/empty filters.
- Added Kanban Page actions to open a Page in a new focused Chat Session or send its canonical content to an existing or new chat.
- Added an app-level Kanban Page composer with rich descriptions, schema-aware properties, exact multi-panel targeting, recoverable drafts, compact and expanded writing modes, a create-more workflow, and a configurable contextual shortcut.
- Added a searchable keyboard shortcut reference plus Board-first navigation, Peek, selection, property editing, reordering, expanded Page creation, and sequence shortcuts for opening and navigating Pages, chats, and Settings.

### Changed

- Database Views now keep one durable identity and Filter while switching between Board and List; personal display changes persist per View and can be reset or published as the View default.
- Board and List now share effective View authority and layout-independent manual order, and every Board grouping uses the same compact Column/Card UI, whole-card drag, column controls, Page menus, and keyboard behavior.
- Replaced the Library workspace and ownership tree with a compact Pages section for standalone top-level resources; every Page, Database, and Canvas in a window now shares one restorable tablist with searchable open/new actions, breadcrumbs, and app-wide Back/Forward navigation without switching Projects.

### Removed

- Removed the former Table, top-level expandable List, and Database Calendar presentations; scheduling, recurrence, reminders, and occurrence data remain available as independent domain capabilities.
- Removed the `P4 - Later` priority tier; existing P4 assignments, saved View filters, and local UI filters migrate to `P3 - Low`.

### Fixed

- Fixed NFM Block promotion so task shorthand such as `1XL(ui, unclear)` atomically becomes Page Priority, Estimate, and Tags; unsafe interpretations preserve the complete title, and the whole promotion can be safely undone.
- Fixed Project New Chat Terminals failing before the first message; they now open in the Project workspace and remain the same Terminal when the Chat gains its Thread.
- Fixed the NFM `Move to` picker so Page and Database-status destinations commit real atomic Block moves, stay inside the source Project's write authority, and show specific retryable errors instead of a generic failure.
- Fixed sustained Page editing causing repeated Board/List projection reads and excessive renderer CPU and memory growth; editing updates, recovery deltas, and canonical repairs now converge through bounded single-flight work.
- Fixed native NFM indent, outdent, reorder, and local undo being rejected after durable synchronization; collaborative Block placement now follows the canonical Document tree without weakening cross-Document move safety.
- Fixed moving chats between Projects so missing folder access can be granted from an explicit confirmation, the grant and move commit together, and Project chats can be moved back to Chats without losing their workspace context.
- Fixed Page editors and cached Page or Database View tabs re-entering loading during typing, unrelated edits, reset retries, or tab switches; Relation previews and restored Database details now refresh only from their exact matching changes.
- Fixed parent-linked subagent tasks so they remain in parent-conversation activity without appearing as standalone Project or projectless sidebar chats; any leaked Session is retired when late parent metadata arrives.
- Fixed Page Detail losing its entire Property surface after an optional Source Property was deleted; remaining and custom Properties now stay editable, schema changes refresh open Pages, and destructive deletion is confirmed with exact View blockers.
- Fixed Project-scoped Pages, Documents, and Database Views remaining visible from stale client caches after ownership or access was revoked.

## [0.2.1] - 2026-08-02

Picture-in-Picture for background work

### Added

- Added Window Session-owned Project and Session Scenes with one fixed owner-root primary and shared right/bottom panel surfaces. Projects can open with zero chats, while Database, Page, Canvas, Files, Browser, Review, and Terminal surfaces no longer need a chat as their panel host.
- Added native macOS Picture-in-Picture for background Browser work and Apple Silicon Computer Use, including live desktop-app presentation, native per-task visibility, and turn-scoped cleanup.

### Changed

- Library is now a permanent, compact workspace whose Home, Pages, Databases, Views, and Canvases share app-window Back/Forward navigation, App Header chrome, and Project-aligned Sidebar rows.
- Replaced the automatically seeded `Database View` chat with Project Home: the Project's current Database is the protected root surface, its footer Agent Dock can work with a new or existing task without navigating away, and Browser Use opens controlled pages in the task that owns them.
- Window restore and new-window cloning now persist one owner-scoped Scene layout for both Projects and Sessions instead of parallel Project Session panel-view models.

### Fixed

- Fixed task notifications so child-agent completion no longer produces desktop alerts, while top-level interrupted turns, approvals, permissions, and input requests now follow exact visibility settings, resolve cleanly, and navigate to the correct task or Side chat before acting.
- Fixed Project folder controls so the label opens Project Home and the leading chevron changes chat disclosure without either action triggering the other.
- New Session Scenes now start with the right panel collapsed, while Project Home and the explicit first-Project Welcome presentation retain their intended full-width layouts.
- Fixed background Browser tabs so agent requests with hidden presentation remain available without opening the right panel or changing the active tab, split, focus history, or maximized surface.

## [0.2.0] - 2026-08-01

Library, nodex CLI and more Agents

### Added

- Added automatic fresh-Profile setup with one source-backed `My Project`, an editable source-aware `Welcome to Nodex` Page opened in the normal Workbench, atomic single-winner creation, and exact-payload crash recovery.
- Added recoverable Project removal with active-work protection, a lazy `Removed projects` restore manager, preserved chats/files/Library content, and an explicit projectless Workbench state after the final Project is removed.
- Projectless chats with an attached thread can now open temporary Side chats and cwd-bound Terminals alongside Browser; exact Output files remain pinnable without enabling the generic Project Files tree.
- Added an explicit Settings import workflow for Claude Code, Codex, and Open Interpreter history and setup, with selectable previews, independent ThreadStore copies, idempotent session hashes, no-overwrite skills/instructions, sanitized configuration translation, and no runtime fallback to external agent homes.
- Added provider-aware agent execution through a pinned Open Interpreter runtime, with Anthropic Claude, Kimi K3, Moonshot, OpenRouter, and existing OpenAI model catalogs; per-task provider/model/harness/reasoning persistence across threads, forks, background work, and scheduled tasks; encrypted main-process API-key storage; and deterministic Responses, Chat, Messages, Kimi, and Claude runtime conformance gates.
- Added a headless native `nodex` CLI and official cross-Agent Nodex Skill with desktop-compatible Profile configuration, deterministic Project and Page/Database/View scope selection, exact Page body/metadata reads, bounded history/tree inspection, saved View queries with stable group keys and signed pagination, guarded atomic View/group Page placement with narrow move validators and final placement receipts, authorized canonical Page/View opening, real ripgrep over immutable authorized Page snapshots, explicit one-Page editor drafts with atomic title/body apply and replay, semantic Page create/move/duplicate/delete, guarded title and whole-body replacement, anchored body insertion, exact body patches, stable Block insert/update/move/delete, and optional macOS background prewarming through the same collaborative Core authority used by the desktop app.
- Added a first-class Library workspace and sidebar ownership tree for browsing, searching, creating, moving, archiving, restoring, and editing Pages and Databases independently of Project lifecycle, with explicit recursive Project grants for cross-Project use.
- Added first-class Canvas Blocks that can live at Library root or inside a Page, edit the same independent whiteboard inline or in a durable Canvas tab, and move, duplicate, rename, or delete through one atomic ownership lifecycle while each Project keeps its default Canvas.
- Added first-class projectless chats with prompt-named workspaces under `~/Documents/Nodex`, dedicated scratch/output folders, durable resume and fork behavior, and safe migration of previously generated task directories.
- Added semantic Page revision history with exact read-only title/body previews, meaningful automatic edit checkpoints, named and operation-linked revisions, forward restore, and bounded long-term retention.
- Added the Project-bound `nodex_app@5` catalog: agents can `search → fetch`, query saved Views or run advanced Database queries, create complete Page batches from Nested Markdown, update Pages through text or stable-Block intents, and move or duplicate Pages with sparse Code Mode-friendly results and fully inspectable transcript calls. Ordinary Turns directly use their primary Database and read-write grants, with resource-scoped one-call, task, or persistent Project consent for other known same-Library targets; Turns launched with the built-in Full access preset can use the same catalog across the entire current Library without approval prompts.
- Added a Hooks settings page with source/project/plugin deep links from hook feedback, app-server-backed discovery, hook review and trust controls, enable toggles, and cross-window refresh after config changes.
- Added an optional Auto-review prompt after repeated manual approvals, with a permanent keep-manual choice and one-click switching to `Approve for me`.
- Added one trusted command boundary for creating, transforming, and safely deleting Synced Blocks, Reusable Templates, and Canvas documents, available through Electron, browser HTTP/SSE, the renderer API, and `nodex block command` with exact-retry receipts.
- Added stable-ID Page Document mutation APIs and `nodex block` CLI commands for title, NFM import/export, and Block insert/update/delete/move operations, with exact-head receipts, equivalent Electron/browser behavior, and short editor flush/freeze fences for identity-destructive changes.
- Added stable Block property mutation APIs for field-level scalar conflict detection and set add/remove intent, with equivalent Electron and browser behavior and exact retry receipts.
- Added a packaged macOS startup prompt that offers to move Nodex into Applications before launching from another location.
- Added an app-menu `Install Command Line Tool…` action that safely links the bundled native CLI into `~/.local/bin` without copying binaries or editing shell profiles.
- Added offline `nodex setup` and `nodex skills` commands plus cancellable desktop onboarding and a reusable app-menu action for explicit, global-only Codex and Claude Code setup through verified, no-clobber links to the Skill bundled with Nodex.app; the same versioned Skill is also published at `NodexApp/skills` for externally owned global or project installs.
- Added opt-in Sentry crash diagnostics with a General settings toggle, local-content scrubber, and release source-map upload for readable production stacks.
- Added a separate opt-in Sentry Session Replay toggle for masked renderer replays on diagnostic sessions.
- Added opt-in Statsig product telemetry with anonymous identity, filtered web analytics, and General settings toggles.
- Added source-backed local projects with ordered source folders, UUID-only project identity, and server-side project creation.
- Added direct sidebar project creation through the shared marker, name, and optional source-folder dialog, including automatic Documents workspace provisioning when no folder is selected.
- Added draggable project folders in the Workbench sidebar, including pointer and keyboard reordering, stationary source ghosts, compact drag previews, precise insertion indicators, pinned project groups, a Pinned section, and drag-to-pin behavior.
- Added a first-class project Files tab with a virtualized, searchable workspace tree; durable and preview file-tab navigation; highlighted and wrapped source; extensionless text support; editable Markdown/source files; recoverable autosave; external-change conflict resolution; image/PDF previews; and external-open actions.
- Added a slash-command menu above the Thread composer, including inline grouped filtering, keyboard selection, nested command panels, app-server-backed Compact/Goal/Memory/Feedback actions, MCP status, model/reasoning/service-tier controls, contextual hidden commands, and Storybook coverage.
- Added a full built-in Browser platform with Window Session-isolated tabs over one shared Profile, durable navigation/history and downloads, retained and restorable pages, responsive device emulation, site information and failures, find/print/image screenshots, Profile data controls and import, encrypted password/autofill support, element/text/region annotations with composer evidence, and a verified first-party Browser Use runtime with multi-tab agent control and deterministic handoff.
- Added Codex-style project session shell behavior for session pinning and native sidebar session context menus, including direct filled row pin buttons, archive/unread state, copy/reveal/fork/open actions, and `nodex://sessions/<session-id>` deeplinks.
- Added app-window Back/Forward titlebar controls with matching keyboard, mouse, command-palette, and macOS menu entry points.
- Added the global bottom-panel toggle beside the side-panel toggle, with active/ghost toolbar states.
- Added a floating text action menu for NFM rich-text selections, with tokenized chrome, supported text/link/block actions, development-only mock controls, and Nodex send-block actions where Page Stage callbacks are available.
- Added Settings -> Keyboard shortcuts with searchable editable command shortcuts, capture, conflict checks, per-command reset, reset-all, shared runtime/menu labels, and user-level config persistence.
- Added Window Session-owned right and bottom Session panels with shared tab chrome, panel-scoped ordering, cross-panel tab moves, a bottom-panel Terminal default, and eligible bottom actions for Files, Side chat, Browser, Review, and Terminal.
- Added splitable tab groups for right and bottom session panels, including nested horizontal/vertical groups, sash resizing, tab split actions, leaf-scoped previews and side chats, live tab-row insertion previews, and body-edge drag splitting within a panel.
- Added temporary Side chat conversations in right or bottom panels, including empty-panel, header-menu, `/side`, and selected-text `Ask in side chat` overlay entry points, loading/expired states, background discard on close, and migration cleanup for older saved durable launcher rows.
- Added a right-panel Plan tab for completed proposed-plan cards, with an in-thread preview card that opens full markdown in the side panel and collapses while that tab is active.
- Added ephemeral panel previews for selected Files and Browser tabs in either right or bottom panel; they replace the prior preview in the same Window Session panel and persist locally only after the user interacts with or pins the preview. The empty Files launcher itself opens durably.
- Added a native floating-summary `Commit or push` workflow for local Git threads, including managed-worktree branch setup from detached or default-branch checkouts, commit, app-server-generated blank-message commit messages, commit-and-push, push, create-PR setup, blocker titles, and cancellable workflow-state actions backed by main-process Git operations.
- Added a public changelog page at `nodex.jyu.app/changelog`, generated from the project changelog file.
- Added chat rename entry points for active project sessions, including title double-click, thread/header actions, command palette, macOS menu, and `Cmd/Ctrl+Alt+R`.
- Added sidebar-wide chat search to the command palette, including projectless, sessionless, and server-only chats; fuzzy local metadata and branch matches; app-server history snippets; inline character highlights; and direct navigation through chat session materialization.
- Added a floating `Cmd/Ctrl+F` content search input for chat, review diff, and active Browser page search, while keeping DB task search and settings search scoped to their existing surfaces.
- Added line-level Review diff comments with hover `+`, range selection, local request-change annotation cards, pending composer attachment chips, and inline GitHub PR review-comment API support.
- Added a left-side Thread user-message navigation rail for longer conversations, with hover previews, output pills, paged and background-filled long-transcript history, restored scroll position, stable latest-turn follow, smooth click/find jumps, and drag scrubbing.
- Added a Project Session shell with expandable Project folders, a sidebar `New chat` entry, Project-row new-chat actions, durable Sessions, a Session Thread page, Window Session-owned panel views, Browsers, and separate optional Session-Thread attachments.
- Added SQLite-backed Project Session domain and Session-Thread link storage, Window Session-backed local panel views, and ordinary pinned `Database View` starter Sessions seeded for every Project.
- Added a project selector in the empty session new-chat status row so a first prompt can target another project before the thread starts.
- Added a `Start in` selector to empty session new-chat composers, including `Work locally` and managed `New worktree` starts with environment setup progress.
- Added NFM thread mentions so Page descriptions can reference and open Codex threads with `<mention-thread uuid="..." />`, with the `@` picker using command-palette chat/Page search for sidebar-wide chat mentions, content snippets, fuzzy Page metadata, Page description hits, current-project-first grouping, cleaner mention rows, and compact hover context.
- Added NFM date mentions with `<mention-date ... />`, `@today`/`@now` insertion, a text-level inline chip, tokenized date-picker popover editing, date ranges, time, format, and inline reminder payloads.
- Added a real `Send to chat` picker to the NFM text-selection menu, including sidebar-wide chat search with content snippets, project-labeled chat rows, current-session/current-section priority, current-session `New chat` targeting for empty sessions, project-level new-chat sending, and an app-level persisted `Send & wrap` mode with inline explanation.
- Added simple table support to NFM descriptions, including GFM pipe-table parsing, lossless table serialization for header columns and widths, editable BlockNote tables, simple-table paste, read-only previews, and tokenized table chrome.
- Added a Page Stage heading rail navigator for rich NFM descriptions, with automatic left-gutter markers for heading-heavy Pages.

### Changed

- Workbench keyboard navigation now follows Projects, Sessions, routes, and panel tabs exclusively: obsolete stage/sliding-window shortcuts no longer intercept `Ctrl+Tab`, `Cmd/Ctrl+H`, or `Cmd/Ctrl+1`–`4`, and `Cmd/Ctrl+F` consistently opens the mounted Workbench content-search surface.
- macOS distribution now treats the notarized app bundle as the single app/CLI/Core runtime closure: Homebrew exposes the bundled CLI while preserving Profile data on zap, app updates require an Applications install, and local source deployment uses a verified rollback-safe command instead of a destructive source installer.
- Repeated local restarts can reuse a content-verified production bundle and release-lock-verified agent runtime, while Core startup is substantially faster, historical Store upgrades report truthful progress without duplicate retry backups, active long migrations no longer look dead, failed or cancelled candidates release the Profile lock, and the blocking launch surface distinguishes data migration from workspace opening.
- Nodex now starts every production Profile through the native Rust Core; the former TypeScript/Rust authority selector and JavaScript storage engine are retired, exact published v26, v57, v68, v82, v83, and final v84 Profiles plus native v85-v89 stores are safely backed up and migrated one way to the Rust-owned v90 store before readiness, shared Session tab/panel authority is removed during that migration, and task-history search delegates exclusively to Codex app-server.
- Nodex Profile storage is now configured exclusively through `NODEX_HOME` or `[server].home`; the previous environment variable and TOML key are no longer accepted.
- Page workflows now use the action-oriented Triage, Plan, Build, Review, and Ship stages; CLI and API callers must use the corresponding `triage`, `plan`, `build`, `review`, and `ship` identifiers.
- Page mentions now persist only stable Page identity and refresh from membership-independent, identity-keyed events, so renamed or cleared titles cannot fall back to stale insertion-time text and nested Pages update without a Database row.
- NFM now exposes nested Page ownership as `<page uuid="..." />` and non-owning references as `<page-ref url="nodex://pages/..." />`; persisted editor references use `pageRef`, and whole-NFM replacement can preserve existing shells exactly without allowing text import to create or move Pages.
- New user/content Blocks and Database/Data Source/View roots now receive independent time-ordered UUID-v7 identities. Source-scoped custom Properties and options use compact rename-stable IDs instead of exposing Project or parent paths; existing global identities remain opaque, and occurrence commands carry the identity of any Page they may create.
- Pages now belong to one Library and have one exclusive Library, Page, or Data Source parent. Dragging between a Database View and a Page editor uses those logical coordinates while the storage layer privately resolves its Document and Database records; moves commit atomically, Option/Alt copies, and promoting a text-like Block preserves its rich title while lifting only its children into the Page body.
- Thread tool activity now uses one mixed activity timeline: adjacent commands, edits, web searches, ordinary MCP calls, dynamic tools, and live Auto-review share stable collapsible groups, while standalone tools and requests keep their own surfaces and live, resumed, and recovered threads use the same canonical projection.
- Active thread progress now keeps live patch activity visible while todo and aggregate diff share one request-aware fixed surface above the composer, and the latest activity group owns `Thinking` without a duplicate transcript row.
- Projects now bind to one active Database without owning its content. Archiving or deactivating a Project leaves its Database, Data Sources, Views, and Pages in the owning Library, while recursive Page and Database grants authorize deliberate cross-Project reuse.
- Synced Blocks, Reusable Templates, and Page-owned Canvas Blocks now open their independently synchronized content inline on demand, while collapsed/offscreen shells create no editor or provider. Canvas tabs and inline surfaces share scene authority without putting scene JSON in a Page Document.
- Database Views now use Board, List, or Calendar presentation; the retired Database Canvas presentation migrates to List, while whiteboards are represented only by first-class Canvas Blocks.
- Database management now adds, transfers, and removes a Page's single owning Data Source membership without relying on filtered View visibility, targets a chosen durable View and logical position anchor, and authors each View's layout, filters, sorts, grouping, displayed properties, and order without silently overwriting a concurrent window.
- Database tabs now stay bound to their durable View identity, so multiple Views from one Project can remain open independently. Secondary and filtered Views render and edit their own list, board, calendar, or canvas query results instead of borrowing the primary board's rows or write actions.
- Canvas scenes now use a scene-native per-Project Document: concurrent windows merge versioned Excalidraw elements through normalized SQLite authority, exact offline mutation retries, and full-scene gap repair without unbounded Yjs history; image files remain verified managed assets, Page shapes remain stable references, and existing aggregate hashes/checkpoints are republished atomically under the Page-reference projection before startup validation. Retained deleted elements are reclaimed invisibly after the last fully committed Canvas closes and internal count or byte pressure warrants it; offline or pending work, another active surface, and fence failures defer maintenance without blocking close or resetting active undo. Canvas also restores each Document's last locally saved viewport and zoom without broadcasting that presentation preference to collaborators.
- Multi-Page Kanban drags now commit status, property, and manual View position changes as one atomic Database operation, with exact retry and all-or-nothing conflict recovery.
- Moving Blocks between collaborative Pages now uses one atomic cross-Document transaction: active editors briefly flush and freeze, application Block IDs stay stable, and a failed move leaves both Pages unchanged instead of saving competing body snapshots.
- Full Page detail, Board, reference, and notification-summary reads now assemble current collaborative content and relational properties from their authoritative records, so stale legacy Page columns cannot reappear after a remote edit or restart.
- Page search now indexes committed collaborative Document title/body units and resolves current relational status, so remote edits become searchable immediately and stale legacy content cannot reappear after restart.
- Calendar and reminder reads now use the typed schedule index plus current collaborative Page content and relational metadata, with stale projections rejected instead of falling back to legacy Page rows.
- Page references, inline Database views, and the top-level Toggle List are now reference-only surfaces: idle collapsed rows use summaries, while disclosure or explicit title editing opens the Page's own collaborative Document, and legacy foreign snapshots migrate durably without copying or rewriting another Page body. Nested Pages and Page references resolve Page content independently of Database membership and share one stable flat outliner row; users can edit the authoritative title while collapsed and Arrow through host, title, and disclosed body content as one visible sequence. One active target runtime supplies that live title and constructs the body only when disclosed, without duplicate editor chrome or visibility churn. Opening either in Page Stage keeps that same Page/Document identity and shows Database controls only when an active membership supplies them.
- `Cmd/Ctrl+Enter` in NFM editors now modifies the current actionable block before falling back to Page Stage thread-section send, including checkbox toggles, toggle rows, image previews, occurrence-local nested Page/Page-reference disclosure, and linked thread-section opens. Page disclosure also works while its live title is being edited without capturing commands from the nested body editor.
- Renamed the main local-store server environment variables from `KANBAN_*` to `NODEX_*` and the SQLite database file from `kanban.db` to `nodex.db`; startup moves an existing legacy database file when no `nodex.db` exists.
- Updated command palette root mode to use current chat, panel, tab, and settings actions instead of legacy stage and view-switch commands.
- Split the command palette into command, chat, Page, and file-shell modes: `Cmd/Ctrl+K` and `Cmd/Ctrl+Shift+P` search commands, `Cmd/Ctrl+G` searches chats, `Cmd/Ctrl+P` searches Pages with filters, and unsupported placeholder rows are now development-only mock entries instead of production command results.
- Production Page and NFM editor action menus now hide reference-only mock rows; development and Storybook still show them as disabled `Mock` entries for future surface work.
- Page Stage and `nodex history <page-id>` now read the same collaborative Document checkpoint and durable Block evidence timeline. Checkpoint restore appends a forward collaborative update; typing undo stays local to the focused editor, and the old Project-wide history/undo/redo APIs and CLI commands are removed.
- Codex thread previews now prefer the first user message from available transcript history, so thread mention fallback labels and thread pickers reflect the original request instead of the latest assistant response.
- Project names are now display-only: renaming a project no longer changes its stable server-generated UUID.
- Project row actions now use a compact menu — pin, reveal (single-folder projects), permanent worktree, `Edit project`, `Mark all as read`, `Archive chats`, and `Remove` — with one `Edit project` dialog owning the project name and its ordered source folders, including a `Primary` badge, `Make primary` reordering, multi-select folder picking, and folder drag-and-drop; creating a project from scratch uses the same dialog.
- Matched the Workbench Projects header and project folder fold animations to the shipped Codex sidebar motion.
- Sidebar chats now always use the Projects organization without an All chats/Projects/Connections selector, and newly created blank chats appear at the top of their project folder below pinned rows such as `Database View`.
- Replaced the special Overview session with an ordinary pinned `Database View` starter session that can be renamed, unpinned, archived, deleted, and opened from the normal session menu.
- Blank project session thread pages now open on a centered new-chat home with a project-aware hero prompt, attached composer/footer strip, ProseMirror prompt editor, and local/worktree-only start controls.
- Replaced the old primary stage-rail workbench model with Project Sessions that each Window Session opens as a Thread page with a collapsible and full-width-expandable right panel plus an independent bottom panel for local tabs.
- Settings now opens as a full-window route shell with the same native vibrant sidebar feel as the normal workbench sidebar instead of a modal overlay.
- Page Stage title and body now edit exclusively through collaborative Y.Doc surfaces. Titles preserve supported formatting, links, and inline mentions with concurrent merge and local undo; migration failures stop before the editor instead of falling back to snapshot autosave.
- Window restore, per-Session panel/tab views, and one-time new-window layout cloning are now owned only by revisioned Window Sessions instead of named workspaces or shared Project Sessions.
- macOS window titles now use `Nodex` instead of a workspace name.
- Terminal tabs are now Window Session-local descriptors over Main-owned PTYs that start from the attached Thread cwd before falling back to the Project primary source; one Window Session holds the interactive lease at a time, closing a local tab releases only that lease, and Pages no longer own terminal tabs or PTY identity.
- Page Stage local run-folder selection now uses the shared workspace directory picker instead of the legacy PTY picker channel.
- Refined the project/session sidebar chrome, moved project folder selection into each project row actions menu, and added Search, Plugins, and Scheduled rows for a denser shell layout.
- Refined project session panel groups so empty non-final groups close automatically, each group's new-tab button sits directly after its tabs, and right-panel expand/restore plus bottom-panel close controls sit at the far-right edge of the whole panel.
- Refined the project session shell side-panel control placement, adjacent header-slot spacing, remembered full-width mode, and button styling: the global header now owns `Toggle side panel`, tab creation lives in each panel group header, right-panel expand/restore lives in the panel-global header rail, and the unused attach/detach thread toolbar button is removed.
- Refined project session thread headers to use the thread title as the session header and hide the redundant header separator while the right panel is closed.
- Existing thread composers no longer show the lower run-target/status row under the prompt; that row remains available on new-chat composers.
- Added a top-right thread summary surface for attached local conversation sessions, with a pinned-summary toggle/icon, a right-panel-open `Toggle summary` popover, toolbar-safe under-header pinned placement, and hover-revealed section chevrons.
- Added a Workbench Scheduled route that opens from the sidebar, command palette, and scheduled summary rows with task/template tabs, a searchable system template catalog, searchable Current/Paused task rows, row status/actions, project-folder and local-environment pickers, app-server-backed model/reasoning selection, run-now notifications, chat/template personalization entry points, split create controls, in-app delete/discard confirmations, previous-run history actions, run-state sync across Scheduled, Inbox, and sidebar rows, conversation `automation_update` cards for suggested and direct scheduled-task mutations, and a right-side detail rail for creating and editing local scheduled tasks.
- Added a Workbench Process Manager dialog that opens from the command palette, `Ctrl+Alt+M`, and summary Tasks rows to inspect and stop running thread background terminals.
- Centralized workbench top-right header controls through a header action registry so panel toggles and adjacent panel-header actions keep consistent spacing and reserved width.
- Collapsed sidebar titlebar chrome now uses a measured left header rail, compact `New chat` button, and thread title alignment after the macOS traffic-light safe area.
- Moved authenticated Codex quota visibility from the floating thread summary panel into a double-ring indicator in the sidebar footer, with the existing account details available on hover.
- Project session thread pages without an attached thread now show the session new-chat composer and start a session-owned Codex thread from the first prompt instead of showing an attach-thread empty state.
- Codex threads are now session-owned locally; legacy card-linked threads are migrated into project sessions instead of retaining card ownership.
- Thread collapsed tool activity groups now has synthesized summaries and flat expanded row hierarchy instead of showing generic completed-action labels or nested exploration subgroups.
- Command execution output now streams through the active thread renderer with smoother batched updates, canonical 20k truncation, reversed output scrolling, and explicit `Stopped` / `Success` / `Exit code` footer states.
- NFM side-menu `Move to` now opens one grouped Database/Page destination popover with shared prefix/fuzzy search instead of separate Database and Page submenu actions.
- NFM side-menu `Turn into -> Page in` now opens the same destination popover scoped to Database results instead of the older send-blocks dialog.
- Right-panel Database View and Page Stage actions now use the same dense searchable picker chrome as NFM move-to, scoped to Database or Page destinations.

### Removed

- Removed the legacy unauthenticated local HTTP API and fixed desktop port; desktop workflows now use trusted Electron IPC, while the CLI continues through the private Profile-scoped Core transport.
- Removed the legacy Card snapshot tables and whole-Page write APIs during the shipped-store import; Page commands and read models now operate only on Block, Document, and Database authority.
- Removed the old `KANBAN_*` server environment variable aliases.
- Removed the floating Manage Projects popover entry points.
- Removed legacy project slugs, project-level workspace paths, and runtime alias compatibility from the project model.
- Removed the legacy Full rail stage layout mode, its General settings controls, and the adjacent-panel peek setting.
- Removed profile-local named workspaces, the workspace switcher/footer dots, and workspace create/rename/delete controls.
- Removed the old workspace terminal drawer state and right-pane mirror columns; Terminal tabs and panel state now live only in project sessions.
- Removed the deprecated `pty:*` IPC compatibility shim; integrated terminals now use only the `terminal-*` protocol.
- Removed the legacy full-board read API so renderer board views now use lightweight summaries plus on-demand Page detail hydration.
- Removed snapshot-based Kanban/editor body drops and whole-Page conflict overwrite recovery; Block movement now requires the stable-ID Document mutation boundary.

### Fixed

- Fixed edited Pages intermittently failing to reopen during idle history finalization, restart, or compaction when equivalent Yjs state produced different full-state bytes; Store v98 now validates stable replay and materialization evidence and retires non-canonical reconstruction fingerprints.
- Fixed Codex Thread ownership so cwd is used only for first materialization; later sidebar and app-server reconciliation preserves the durable Project or projectless owner unless an explicit move is requested.
- Fixed large Profiles failing to open once sidebar, Thread, or Database JSON crossed a client-only 512 KiB ceiling: Core transport budgets now agree, growing read models load through compact resumable windows, and Page bodies stay on explicit detail/Document paths. Board columns load and page independently with true per-column totals and an in-column `Show more`, and paging keeps working while edits or background sync change the data instead of failing with a collection-changed error.
- Fixed local macOS source deployment silently reinstalling an older same-version app from `dist`; the install command now creates a fresh source-bound package and verifies its sealed Electron/Core/Agent provenance through the installed copy.
- Fixed startup failures from older timestamp encodings by migrating every stored text timestamp to canonical millisecond UTC before strict reads, and stopped signed-out, API-key, and Bedrock accounts from issuing ChatGPT-only rate-limit requests.
- Fixed the Workbench opening to a blank window when repeated Session descriptor refreshes republished the same selected Route header until React hit its nested-update limit.
- Closing an app window now retains its independent tabs and layout as bounded history; the next New Window restores that exact workbench in reverse close order before cloning another open window.
- Fixed packaged native CLI first launch against legacy Profiles by letting Core discover and verify the app-bundled migrator itself; release verification now exercises an external CLI symlink and a real early-v57 migration with retained backup.
- Fixed macOS installation/update conflicts so a running installed copy is never replaced and packaged copies outside Applications cannot start the self-updater.
- Profiles using the earlier frozen v57 storage inventory now upgrade through the same isolated, backed-up Core migration path, including preservation of Thread fields, conversion of legacy Page tabs, and recovery of embedded Page and Database View references.
- Fixed Thread Composer drafts so prompt text restores across task switches, restarts, and open windows; completed context survives retained Composer scopes; and failed send, queue, side-chat, or goal actions no longer erase user-authored drafts.
- Fixed long thread transcripts so they virtualize immediately and restore native scroll, latest-turn follow geometry, measured windows, and activity-collapse choices from complete per-thread state instead of delayed placeholders or a 50-thread cache.
- Fixed submitted Thread prompts briefly appearing twice during streaming by keeping the pending user row and the app-server echo in one params-owned turn lifecycle.
- Fixed edited long Pages alternating between successful and failed opens by suppressing already-durable Yjs delete-set checkpoint replays and accepting causally redundant updates as idempotent no-ops.
- Fixed title-only Pages failing to open collaborative content by giving every active block editor an authority-owned empty paragraph and repairing older zero-block Documents before mount.
- Fixed task switching so only the selected task page is mounted, the global titlebar shows exactly one selected-route header, returning pages recreate collaborative editor views safely, and explicitly owned Composer/transcript/route state restores without hidden React task trees.
- Whole-store backup and restore now freeze collaborative and managed-asset writes at one consistent boundary, recover interrupted database/assets swaps without mixing snapshots, and automatically reload open Pages without replaying pre-restore edits.
- Page title and body edits now synchronize through the Page's collaborative document, so two windows can edit the same Page without delayed whole-Page overwrites; reconnect and restart preserve the merged result.
- Fixed Scheduled edit navigation so valid pending detail edits save before switching tabs, opening another scheduled task, running toolbar actions, or opening a previous run chat.
- Fixed Workbench panel lifecycle so only the selected tab view is mounted, Browser and Terminal runtimes survive view replacement through their stable managers, and full-width right panels unmount only transcript children while the selected thread route and composer remain active.
- Fixed Review so it remains responsive while agents stream and edit large worktrees: Git-backed diffs now use generation-consistent live metadata, batched partial bodies, real diff virtualization, viewport-gated full context without recomputing whole-file diffs, and stable package-owned layout reconciliation when all rows are collapsed; binary, oversized, generated, and otherwise non-renderable bodies stay out of rendering and search.
- Fixed Thread pages opening slowly after sidebar reconciliation by keeping thread metadata updates out of project-session change fanout and refreshing sidebar session rows with lightweight summaries instead of full panel/tab payloads.
- Fixed reopened Thread pages getting stuck loading by resuming renderer-owned streams from the live renderer cursor, replaying resume buffers consistently, and promoting background subagent threads to full streaming only after their right-panel detail tab opens.
- Fixed editing the last Thread user message in multi-window live streams so local edits first resume renderer ownership when needed, materialize rollback in the renderer owner, tombstone late old-turn notifications, start the replacement as an owner-local optimistic turn, and no longer let main-generated post-start snapshots reintroduce the removed turn.
- Fixed forking from a Thread turn in owner/follower streams so no-role local forks first resume renderer ownership and active forks use the owner app-server facade instead of the removed renderer fork fallback IPC.
- Fixed multi-window active Thread actions so normal turn starts, settings/goals, queued follow-ups, steer pending state, plan-dismissal rows, and owner-routed app-server requests publish through the live owner stream, wait for the owner revision when needed, and no longer rely on stale main-process fallback patches.
- Fixed multi-window Thread request responses so approval, permission, user-input, MCP, and notification actions route by the owning thread before falling back to local request lookup, and mark the thread for resume instead of direct-answering when the previous owner is unavailable.
- Fixed live assistant, plan, and reasoning streaming so out-of-order delta notifications no longer create fake transcript rows before the matching item starts.
- Fixed active Thread recovery paths so owner helper failures and reconnect refreshes no longer overwrite live partial transcript text with stale fallback snapshots.
- Fixed new Codex session rows so generated and manually renamed thread titles replace the initial `New thread` label in the sidebar.
- Fixed fast NFM `@now` mention entry so pressing Enter before async picker results finish no longer inserts a stale `@no` item.
- Fixed search-backed pickers so quick typing followed by Enter or click no longer submits stale command, chat, Page, destination, file, or content-search results from the previous query.
- Fixed the NFM text-selection toolbar so collapsing a rich-text selection to a cursor no longer reopens the legacy formatting toolbar.
- Fixed the NFM side-menu `Page in` flyout so hovering the row opens the Database picker reliably.
- Fixed packaged production builds so backend logs are not written by default; diagnostics remain opt-in through `NODEX_LOG_FILE` or `NODEX_LOG_CONSOLE`.
- Fixed Browser tabs so Electron page navigation is owned by the main-process webview lifecycle instead of competing renderer and main navigations, while the address bar, page actions, local-server cards, loaded page stage, and app tab strip now use the shipped compact panel contract, including a clickable no-drag address bar inside the draggable toolbar.
- Fixed full-width right-panel mode so the panel header hides the thread header while keeping the persistent top-right panel toggles visible.
- Fixed app-window Back/Forward controls so titlebar clicks, shortcuts, mouse buttons, and menu commands restore the active project/session and panel context in the current shell.
- Removed the redundant `Session Terminal` body row from terminal tabs so the terminal content starts directly below the tab chrome.
- Fixed collapsed sidebar titlebar buttons so they match the top-right toolbar controls for size, color, icon scale, and hover highlight instead of using project-row hover styling.
- Fixed the right-panel-open thread summary trigger so it sits at the thread/right-panel boundary, keeps the active icon unclipped, and opens the summary popover when clicked.
- Fixed open right-panel sessions so the thread page no longer leaves an empty toolbar-height row above the thread title.
- Fixed sidebar session rows so titles keep the grouped project indent.
- Fixed active project folder toggles so clicking the project title while focused on one of its sessions no longer re-selects the project and flickers back open.
- Fixed the sidebar `Projects` header so clicking it collapses and expands the project/session rows.
- Restored the native vibrant workbench sidebar background after the sidebar chrome update.
- Fixed long Thread composer prompts so the prompt field shows only the textarea scrollbar instead of a second wrapper scrollbar.
- Fixed full-width right-panel tabs so they start at the panel edge instead of leaving an empty leading gap.
- Fixed newly created chat sessions so they start with the right panel collapsed, while project starter `Database View` sessions open their DB tab full-width by default.
- Fixed project-session DB tabs so the restored View toolbar includes the original view selector, search, filter, sort, display, and calendar controls.
- Fixed cross-Project Page Stage tabs so they keep their authorizing Project context when hosted inside another Project session, including recovery for previously saved blank tabs.
- Fixed archived session threads so opening them shows a restore state instead of attempting to resume and surfacing an app-server archive error.
- Fixed Codex runtime compatibility after the pinned `@openai/codex` bump by updating app-server handshake and thread request payloads to the new protocol shape.
- Fixed stopped Thread turn ordering so a final collapsed tool/activity group renders above the assistant action toolbar.
- Fixed completed Thread file-edit rows so expanding a file shows the rendered inline diff body again instead of only the patch-frame header.
- Removed the redundant extra colored gutter line from inline Thread diffs so the diff body relies on the native add/delete indicators.
- Fixed Threads composer file attachment handling so renderer code can no longer request arbitrary local file bytes; image previews are now read only from files selected through the native picker.
- Fixed active-turn steering so steers now render as optimistic steering user messages, accept against the matching backend user message, show the separate `Steered conversation` divider, and restore unaccepted steers as queued follow-ups.

## [0.1.10] - 2026-05-03

Calendar views and agent config chips

### Added

- Added Show more/Show less controls for long Thread user-message bubbles.
- Added a packaged macOS notification sound for Nodex desktop notifications.
- Added editable NFM `<agent-config />` chips with readable model labels and a slash-menu insertion command so prompts can apply one-send Codex mode, model, and reasoning overrides without exposing config markup to the agent.
- Added a right-click Cut/Copy/Paste menu to the NFM editor.
- Added Calendar controls to the View-stage toolbar, with Day, Week, custom Multi-Day, custom Multi-Week, inline range steppers, navigation, a create action, and no unrelated search/filter/sort chrome.

### Changed

- Thread composer controls now have stable no-focus-elevation chrome, permissions and context usage inside the footer, a compact Intelligence selector for model/reasoning/speed, and one editor-owned suggestion controller shared by `+`, `@`, `$`, and slash commands. The full-width add-context surface combines actions, plugins, apps, Sites, ChatGPT conversations, skills, chats, and workspace files with live global ranking; `$` provides the dedicated Skills-and-Apps picker, selections persist as inline structured mentions, and macOS can attach a foreground-app Appshot with screenshot plus accessible application context. Request cards still replace only the composer controls, and the lower status row remains limited to run target plus branch.
- NFM slash commands and card mentions now use a compact Nodex-native suggestion menu with right-aligned syntax hints and item descriptions shown on hover instead of inline secondary text.
- Card Stage now uses a top tab bar for card sessions, with card history rendered as a second state of the active card tab instead of a separate tab and rich hover tooltips for card/project context.
- macOS window titles now follow the active workspace name for each restored window session.

### Fixed

- Fixed sent image attachments in Threads so user-submitted images now appear above the user message bubble as previewable thumbnails instead of disappearing from the transcript body.
- Fixed NFM image blocks in thread-section prompts so their image pixels are sent to Codex as image inputs instead of only contributing serialized text.
- Fixed Card Stage rich-editor typing latency under CPU pressure by deferring full NFM serialization and Kanban preview updates until draft flush points instead of doing them on every editor transaction.
- Fixed the Calendar toolbar month label so it sits beside the active Calendar selector, uses primary text contrast, and leaves the action cluster consistently sized with the selector.
- Fixed Calendar `Shift+Wheel` navigation so wheel input shows a horizontal visual roll immediately, settles after a 500ms idle pause, and accumulated gestures can move across multiple days without the old one-day cap.

## [0.1.9] - 2026-04-24

Dictation, workspaces and Auto-review

### Added

- Added VS Code-style window session reopening, with profile-local per-window layout snapshots, saved window bounds, and a Settings -> General restore policy for reopening all windows, the last window, or a fresh window.
- Added profile-local workspaces for restoring named workbench layouts across app restarts, with a default workspace, optional workspace icons, footer workspace dots plus a `+` editor trigger, and workspace create/rename/delete controls.
- Added thread-composer dictation in Electron for ChatGPT-authenticated sessions, including the `Dictate` mic button, `Ctrl+M` hold-to-dictate shortcut, buffered `/transcribe` upload path, and the recording footer with `Stop dictation` plus `Transcribe and send`.
- Added a global `Service tier` preference with `Standard` and `Fast` controls in Settings and the thread composer, plus a lightning indicator before the composer model selector while Fast is active, so new thread and turn requests can inherit and send the persisted fast tier without per-thread configuration.
- Added Auto-review for local threads: permissions now resolve from Codex config/requirements, reviewer allow-lists are honored, the Thread stage and new `Agent` settings page expose `Default permissions`, `Auto-review`, `Full access`, and config-backed `Custom (config.toml)` states, Auto-review falls back to the normal reviewer when `guardian_approval` is unavailable, and approval requests stay attached to the matching exec/file-change transcript rows.
- Added per-snapshot delete actions in Settings -> Backups, with inline confirmation on each backup row so old local snapshots can be removed without leaving the settings page.
- Added a compact Nodex-native link UI across the NFM editor, including a slimmer formatting-toolbar `Create link` popover plus the hover toolbar with the stored URL as the primary pill action, above-link reveal, a dedicated copy affordance that now uses the shared copied-checkmark feedback pattern, and a single anchored edit dialog that replaces the pill when editing or unlinking, pushing URL/title edits into the current card draft on every keystroke without kicking focus back to the editor.
- Added native desktop `Copy image` handling for NFM image blocks, so the toolbar now writes real image content to the clipboard and shows a global in-app success/error toast instead of downgrading to a copied URL.
- Added a global Nodex toast system with a single top-centered renderer overlay, deduping/custom-toast support, and immediate migration of undo/history, editor, and review transient feedback onto the shared toaster.

### Changed

- Cards sidebar status groups now list completed work first, from `Done` back to `Draft`, while board and filter ordering stay unchanged.

### Fixed

- Fixed nested NFM editor Backspace for bullet, numbered, checklist, and toggle-list child items at block start so they now exit list formatting in place like root-level lists instead of merging into the previous sibling text.
- Fixed desktop notifications for local Codex threads so turn-complete, approval, and question notifications now follow settings, focus suppression, reply/action handling, and interrupted-turn filtering.
- Fixed NFM ordered-list round-tripping so numbered list markers now persist exactly through editor save/reload, plain-text copy, and raw NFM rendering instead of collapsing every item to `1.`.
- Fixed thread-composer dictation transcription in ChatGPT-authenticated Electron sessions by using the authenticated `/transcribe` request envelope and retry behavior.
- Fixed MCP tool-call transcript rendering so MCP rows now render from a canonical normalized result model, use stable `Calling`/`Called` summaries and expanded branch order, keep `structuredContent` append-only, and hide same-server in-progress MCP rows while an incomplete elicitation for that server is already visible.
- Fixed local-thread turn ordering so later tool-like rows now keep the latest assistant inline, while thread search still follows the raw latest assistant message even without a dedicated final-assistant slot.
- Fixed local-thread request-card ordering after turn-only updates so approval, user-input, and implement-plan selection now invalidates when turn order changes even if the raw request array is unchanged.
- Fixed local-thread renderer churn so the active thread route now reads narrow conversation slices instead of a whole conversation snapshot, and the mounted transcript body now renders from stable visible-turn entries with parent-turn de-duplication and memoized row measurement.
- Fixed resumed helper-thread ownership so child threads now carry a canonical `parentThreadId` in their thread summary/snapshot source metadata, letting the mounted body de-duplicate against the parent thread without scanning every renderer-side conversation manager.
- Fixed local-thread streaming update cost again so hot assistant-text and command-output flushes now patch the materialized conversation state directly instead of rebuilding a full serialized conversation snapshot on every flush.
- Fixed remaining local-thread patch churn so queued follow-ups, pending steers, request ingress/resolution, and patch-capable turn/item updates now mutate the broadcast conversation cache directly instead of falling back to full conversation reconciliation.
- Fixed active local-thread streaming gaps so turn text and command output now stay on patch-based updates, request ownership follows newest-turn scan, thread search highlighting is DOM-driven instead of prop-driven, and programmatic find scrolling now settles without forcing full-thread rerenders.
- Fixed Codex plan-mode follow-ups so clicking `Yes, implement this plan` now immediately switches the active thread back to `Default` mode before sending the follow-up, preventing plan-mode threads from getting stuck read-only.
- Fixed proposed-plan request cards so `Yes, implement this plan` now reappears reliably after plan generation, reopen, resume, and reconnect by making plan-implementation requests main-owned conversation state instead of renderer-local hidden state.
- Fixed NFM editor link editing so absolute local paths like `/Users/...` no longer get rewritten to malformed `https:///Users/...` URLs.
- Fixed preserved NFM links opening with browser-relative navigation by classifying stored hrefs at click time instead, so bare domains open as web URLs, absolute/file paths still open as local files, and relative file-like links resolve against the active project workspace or fail closed when they cannot be resolved safely.
- Fixed command-execution lifecycle ownership so exec rows, background terminals, approvals, and exit-code rendering now consume one canonical protocol-first exec item instead of mixing `toolCall`, `rawItem`, and output-text fallbacks.
- Fixed the Thread-stage auth chip so authenticated sessions now show concise remaining quota windows in the header instead of a generic `Connected` label.
- Fixed authenticated Codex quota badges going stale by adding a main-process 60-second quota refresh loop while the app-server connection is live, so thread headers stay current even without opening the tooltip.
- Fixed background terminal detection so long-running command executions from older completed turns now stay in the `Running terminals` lane until the command itself finishes or is interrupted.
- Fixed `Stop background terminals` so manually interrupted commands now disappear from the background-terminal lane immediately via turn-level interrupted-command tracking.
- Fixed running-thread composer follow-ups so `Cmd+Enter` now keeps messages in the queued-follow-up lane instead of immediately collapsing them into `Steer`, queued follow-ups auto-send in FIFO order after the current turn finishes, and the send-button tooltip now shows the `Steer`/`Queue` shortcut rows.
- Fixed `Context automatically compacted` transcript markers so live and replayed compaction rows now stay in the canonical turn item order instead of drifting to the bottom of the thread.
- Fixed installed-build thread auto-naming with a main-owned structured title helper, direct `thread/name/set` persistence, and explicit thread-title sync instead of a repo-relative prompt-file dependency.
- Fixed multi-file thread patch previews so each expanded file row no longer repeats the diff library's inner file header under the thread-owned filename and line-count header.
- Fixed thread file-change rendering so patch rows now use a semantic file-change model, synthesizing structured inline diffs and semantic add/delete fallbacks instead of showing raw patch text.
- Fixed the thread `Restoring thread` state so reopen/resume now uses a centered Nodex logo shimmer loader instead of a bordered spinner card.
- Fixed the Threads composer staying visible at the bottom of the stage even when the transcript is long instead of letting the body push the composer out of view.
- Fixed Codex thread sidebar and card-stage thread lists so they hydrate as soon as a project subscribes to thread summaries instead of staying empty until some later thread mutation happens.
- Fixed heavy streaming thread updates so live thread sync now follows a per-thread patch stream and provider-backed conversation manager instead of rebroadcasting full live snapshots through a shell-owned renderer reducer.
- Fixed heavy streaming thread sessions repainting the whole Electron shell by moving active thread state to a per-thread external store instead of a WorkbenchShell-owned reducer.
- Fixed remaining Codex thread control-plane invalidation so permission modes, thread-start progress, model bootstrap, thread summaries, and active conversations now share one manager/registry substrate instead of flowing through a second renderer reducer.
- Fixed Kanban board horizontal overflow so the board keeps a visible thin scrollbar instead of hiding the only obvious horizontal scroll affordance.
- Fixed active thread exploration rows so live read/search/list-file sequences now stay in `Exploring` preview mode instead of immediately falling back to `Explored`.
- Fixed release validation for Codex approval and permission unit tests so they no longer require a staged local Codex runtime on CI.
- Fixed thread-body and tool-call accordion motion timing so transcript reveals now use the shared easing and duration instead of a slower transition.
- Fixed streaming proposed-plan cards so active plans now render as `Writing plan` in the collapsed preview state instead of expanding immediately under an extra `Proposed plan` label.
- Fixed thread tool-call expand/collapse scroll anchoring so opening a visible tool body no longer drags the surrounding turn header and transcript position.
- Fixed thread transcript scroll behavior so tool-call and body remeasurements now follow the shared scroll-controller lifecycle, preserving visible turn headers while keeping follow-latest and search jumps stable.
- Fixed the mounted thread footer/body geometry so the transcript now keeps natural spacing above the composer, the scroll-to-latest control lives with the footer instead of inside the body, and bottom-follow no longer fights an extra resize-observer snap path.

## [0.1.8] - 2026-03-30

Full Codex threads and Diff review

### Added

- Added full-feature Codex thread.
- Added command-palette card filters with persistent status, priority, tag, assignee, and project rules.
- Added a `Local environments` settings page for browsing and editing workspace `.codex/environments/*.toml` files in-app.
- Added a full Diff stage review workspace with source switching, file tree navigation, unified/split diffs, search, word wrap, word diffs, rich previews, and file-level Git actions.

### Changed

- Threads settings now include detail modes for `Steps`, `Steps with code commands`, and `Steps with code output`.
- Settings and shared form controls now use a cleaner shell, thinner inputs, shared validation, and matching theme tokens.
- Shared sort controls can now place empty `priority` and `estimate` values first or last.
- In sliding-window stage mode, `Cmd/Ctrl+H` and `Cmd/Ctrl+L` now move the visible stage window instead of always moving focus.
- Rebuilt the active Threads experience around a canonical main-process conversation manager, a virtualized turn list, and a unified composer shell for approvals, queued follow-ups, steers, background terminals, and child-agent activity.
- Active and mounted thread transcripts now use improved live-state rendering, request cards, transcript item types, expand/collapse behavior, and above-composer todo/diff surfaces.
- Running-thread follow-ups now use a true `queue`/`steer` split instead of starting queued messages immediately.

### Fixed

- Fixed Diff stage review polish, including file-tree statuses, directory expansion, virtualization, word wrap, review search, and actions-menu behavior.
- Fixed the NFM editor side-menu `+` button hit target.
- Fixed running-thread background terminal rows, follow-up keyboard shortcuts, and above-composer diff/task portal behavior.
- Fixed mounted and reopened thread reliability issues around resume, replay, duplication, compaction markers, streaming updates, and canonical turn ordering.
- Fixed thread transcript polish issues across command cards, patch rows, diff banners, message actions, reasoning/todo rows, collapse behavior, and inline message editing.
- Fixed Kanban drag-and-drop edge cases for sorted columns and auto-collapsed empty lanes.
- Fixed active thread gaps so implement-plan cards now follow the `planImplementation` ownership rule, request-priority selection uses stable composer ordering, command-output streams stay bounded with truncation markers, and header/footer surfaces stop re-rendering on plain turn-text streaming.

## [0.1.7] - 2026-03-19

Codex bundled with Nodex for Mac

### Changed

- Packaged macOS builds now bundle a pinned Codex CLI runtime and its bundled `rg`, keeping the shipped app-server binary version aligned with the committed generated `codex_schemas` instead of depending on a separately installed `codex` binary.
- Changed the first-party Homebrew tap namespace to `junyudev/tap`, so the canonical macOS install command is now `brew install --cask junyudev/tap/nodex`.

### Fixed

- Fixed packaged macOS builds re-signing the bundled Codex binary, so `Contents/Resources/bin/codex` now keeps OpenAI's original code signature and can reuse existing `Codex MCP Credentials` Keychain access without extra prompts.
- Fixed Thread-stage transcript message actions so user bubbles keep their copy/edit controls, while assistant copy now waits for the round to settle and only attaches to the round's final assistant message instead of appearing on streaming output.
- Fixed Thread-stage streaming transcript text so empty assistant/plan/thinking item shells no longer flash internal fallback labels like `Agent Message` before real content arrives.
- Fixed the Cards sidebar `Recents` section so clicking a recent card now keeps the newly opened card active instead of briefly reselecting the card you just left, and the active highlight now follows the actual open card even while the history overlay is shown.

## [0.1.6] - 2026-03-18

Automatic updates on macOS

### Added

- Added derived-view Kanban block-drop import support for structured filter/sort views, including exact-slot placement when the board can infer safe workflow properties and column-level fallback when the active sort owns visible order.
- Added richer sorted Kanban drag modes: `board-order` now keeps same-column ranking even with secondary sorts, `priority` / `estimate` sorts can infer bucket-changing drops, and `title` / `created` sorts now explain blocked same-column ranking while still allowing cross-column moves.
- Added packaged-macOS app auto-update support via GitHub Releases, including background update checks/downloads, a new Settings -> General -> `App updates` control, a `Check for Updates…` macOS app-menu action, and in-app restart prompts when a downloaded update is ready.

### Changed

- Matched NFM editor heading typography to the reference scale, including heading weights and drag-handle alignment for heading rows.
- Changed linked Codex thread recovery to prefer persisted Codex session history over Nodex-owned full transcript snapshots, reducing duplicate local state while preserving restart recovery for thread logs and notifications.
- Changed generated card ids to use the published `uuid` package's UUID-v7 implementation, preserving DB-friendly ordering without the old visually repetitive `7000-8000` middle pattern.

### Fixed

- Fixed Kanban drag performance and interaction stability on dense boards by replacing the old sortable runtime with Atlassian Pragmatic Drag and Drop while preserving multi-card moves and gap insertion.
- Fixed the NFM editor side menu so the add-block `+` now uses the same icon color as the drag handle.
- Fixed sorted Kanban cross-column drag feedback so the destination column now shows a clear in-column target state instead of only subtle outer edge lines.
- Fixed sorted Kanban drag-and-drop so non-default sorts still allow cross-column card moves; only same-column manual ranking stays disabled.
- Fixed Kanban so card drag-and-drop no longer locks completely under active search, filter, or sort rules: filtered boards keep subset-aware reordering, and non-default sorts still allow drag-to-move across columns without pretending to manually rank a sorted column.
- Fixed the unreleased Kanban insert-position indicator so it matches the final persisted drop position for same-column reorders.
- Fixed Card Stage code blocks in light mode after the Streamdown migration by restoring BlockNote's shared dual-theme Shiki parser instead of falling back to a dark-only parser.
- Fixed the recurring NFM side-menu text-selection clipping regression by disabling hit-testing on BlockNote's floating side-menu overlay during mouse drag-selection instead of relying on brittle subtree-only CSS rules.
- Fixed local dev browser-origin HTTP requests so trusted localhost origins now receive the expected CORS headers and untrusted origins are rejected consistently even on unknown API routes.
- Fixed the Projects sidebar active-row workspace control so it no longer renders an invalid nested-button DOM tree that could trigger hydration failures.

## [0.1.5] - 2026-03-16

Smaller macOS packages

### Fixed

- Fixed oversized macOS release packages by keeping renderer-only libraries out of shipped runtime dependencies and pruning dead test/source-map/source-tree files from packaged Node modules.

## [0.1.4] - 2026-03-16

Steadier macOS release builds

### Fixed

- Fixed release automation so macOS packaging now gets a larger CI-only Node heap budget, and the version commit/tag are pushed only after both release builds succeed.

## [0.1.3] - 2026-03-16

Full-text card search and Homebrew

### Added

- Added a `Show raw` toggle in the Card Stage toolbar that swaps the rich description editor for a read-only raw NFM view of the current card draft, so debugging serialized content is one click away.
- Added fuzzy full-text card matching to the global command palette, with a cached MiniSearch index so card results now tolerate small typos and rank matches from descriptions, tags, assignees, statuses, column names, project names, and card ids instead of title-only token containment.
- Added Omnisearch-style contextual preview snippets to command-palette card results, with matching title and metadata indicators plus matching description text highlighted and clamped to three lines.
- Added a top-level `Projects` sidebar section for switching the DB view datasource, with inline workspace-folder context and project-management shortcuts so project selection no longer depends on a separate current-project header.
- Added per-column kanban header popovers for collapsing non-empty columns and adjusting each column's persisted width, while keeping counts and the `more actions` trigger visible on collapsed columns.
- Added notarized dual-architecture macOS release automation plus first-party Homebrew tap publishing, so tagged releases now produce signed `arm64` and `x64` installers and can be installed through Homebrew alongside the direct GitHub Release downloads.
- Added Streamdown 2.4.0-based markdown rendering across Codex threads and raw NFM code blocks, replacing the app-owned transcript Shiki/Mermaid stack with the official Streamdown code, Mermaid, math, and CJK plugins.

### Changed

- Changed the global command palette to match VS Code-style command mode: card search is now the default, and command results only appear when the query starts with `>`.
- Changed `Cmd/Ctrl+Shift+P` to open the global command palette directly in command mode with `>` prefilled, instead of opening the project picker.
- Changed the command palette to open faster, keep the workbench visible behind it instead of dimming the background, and use a heavier floating shadow for separation.

### Fixed

- Fixed NFM editor drag-handle menu actions like `Delete`, `Send blocks`, and `Colors` so BlockNote side-menu dropdown items now complete their pointer interaction reliably in Electron, and follow-up actions no longer leave the side menu frozen in place.
- Fixed the Card Stage history button so it opens reliably again after the navigation-history refactor; the cards overlay no longer clears itself by coupling the selected recent session to the active cards tab.
- Fixed DB view toolbar filter, sort, and display settings resetting after a full window close; they now persist durably per project and per supported view across reopen.

## [0.1.2] - 2026-03-14

Command palette and back/forward

### Added

- Added notebook-style `threadSection` blocks in the Card Stage editor so `Cmd/Ctrl+Enter` can send an explicit structure-preserving plain-text section payload, including marker-child content and nested child sections scoped to their sibling blocks, to a sticky Codex thread without leaving the editor; typing `---`, using the slash menu, or sending from unsectioned content can create a section marker, and sends now open a confirmation preview by default.
- Added a global command palette on `Cmd/Ctrl+K` and `Cmd/Ctrl+P` for jumping to cards across projects and running common shell commands like project picker, task search, settings, view switches, and terminal toggling.
- Added browser-style workbench back/forward navigation on `Cmd/Ctrl+[` and `Cmd/Ctrl+]`, with matching `Go back` and `Go forward` actions in the command palette.
- Added filtered kanban drag-and-drop support so search results can still be moved between columns or reordered without disturbing hidden non-matching cards.
- Added shared view-local filter and sort controls to the DB toolbar for Kanban, Table, and Toggle List, including compact active-rule pills in the toolbar’s bottom band with a condensed sort chip plus filter separators.
- Added an explicit empty-priority (`-`) option to toggle-list and shared DB-view filter rules, including raw-rule serialization that preserves empty-priority intent instead of relying on legacy “all priorities” matching.

### Changed

- Refined Kanban drag feedback on dense boards so board drags keep a static source ghost plus a non-layout-shifting insertion indicator, same-column reordering no longer live-shifts the whole list, drag overlays now portal to the document root with source-locked geometry so they start under the cursor instead of appearing offset, and dropping onto the visible gap between cards inserts at that gap instead of snapping to column end.
- Replaced plain status dots with semantic status icons across shared status chips and sidebar status groups, so Kanban, table, editor, thread metadata, and the Cards sidebar all use the same clearer workflow language.
- Simplified the card workflow to five canonical statuses (`draft`, `backlog`, `in_progress`, `in_review`, `done`) plus an internal `archived` flag, and updated recurring completion snapshots to archive `done` cards instead of using a hidden archive column.
- Switched persisted card ids to canonical lowercase UUID-v7 values, simplified Codex thread-link storage so `thread_id` is the sole primary key, and dropped the historical in-app upgrade chain for pre-migrated local databases.
- Changed card deeplinks to the canonical `nodex://cards/<card-id>` schema and removed the startup rewrite pass for older deeplink variants.
- Moved DB view switching out of the sidebar and into a sticky View-stage toolbar with tabs and inline search chrome that now stays pinned above every board, table, canvas, and calendar surface.
- Updated the View-stage Table tab to use a table-specific icon instead of the generic list glyph.
- Normalized the inner view padding for table, calendar, and canvas so they line up with the existing kanban and toggle-list gutters.
- Moved top-level Toggle List rules plus both Toggle List and Kanban display controls into the View-stage toolbar, and made table-header sorting write through to the same persisted per-view sort state.
- Replaced the standalone "Show empty estimate" checkbox in Display settings with inline toggle icons on the Estimate and Priority property rows, so both fields can show `[-]` placeholders when empty.
- Extended those empty `priority` / `estimate` placeholder toggles to kanban cards as well as toggle-list rows.
- Changed the toggle-list Rules panel so a top-right `Raw` toggle swaps the visual rules editor with the raw JSON editor directly.
- Priority is now empty by default and can be cleared back to empty across the card editor, inline creator, and compact card surfaces.

### Fixed

- Matched Kanban’s empty `priority` / `estimate` placeholder chips to Toggle List exactly, including the rendered `-` label, shared chip styling/token logic, and the same click-to-edit dropdown behavior as filled Kanban property chips.

## [0.1.1] - 2026-03-12

Paste large text and files as chips

### Added

- Added pasted attachment chips for oversized text, pasted files, and pasted folders, with save-in-Nodex support for text/files and local-path linking for files/folders.

### Changed

- Expanded local asset handling beyond images so pasted attachments can resolve previews and metadata through the shared `nodex://assets/...` pipeline.
- Refined the titlebar sliding-window pane controls so they flank the minimap, `+` grows to the right before falling back left, and `-` always removes the right-most visible pane.
- Reworked card-description history storage so repeated large description edits now write compact revision deltas and checkpoints instead of duplicating full description blobs in every history row.
- Reworked the card history overlay so description edits now render as block-level revision deltas and snapshots by default, with an optional collapsed full diff viewer when you need the entire document context.
- Added a Backups settings control for per-project history retention so you can configure how many history rows are kept before pruning.

### Fixed

- Fixed BlockNote drag-handle delete getting the side menu stuck at a stale position after removing a block.
- Fixed the Cards sidebar so status groups start collapsed by default instead of opening every group on first render.
- Fixed sidebar status-group collapse and `Show more` state resetting after reload; both now persist per project.
- Fixed default plain-text code blocks exporting as ` ```text`; they now serialize with bare triple-backtick fences unless you choose a real language.
- Fixed copying text from inside an NFM code block so plain-text clipboard output no longer adds surrounding triple backticks.
- Fixed local database growth from repeated large description edits by dropping legacy inline history during the schema v21 migration, seeding fresh description revisions from current cards, and enabling incremental SQLite auto-vacuum.

## [0.1.0] - 2026-03-10

First public release

### Added

- Initial public release.

## [0.0.9] - 2026-03-09

Card context menu and deep links

### Added

- Added a kanban card context menu, deeplink wiring for cards, and cross-project card moves.
- Persisted the last workbench window state so the shell can restore its previous layout.
- Added structured backend logging for the local-first runtime.

### Changed

- Made card properties inline by default and unified selector and chip-editor chrome across the card experience.
- Tightened the history panel layout and jump-to-latest affordance for denser navigation.
- Renamed the app from Aboard to Nodex, unified the icon set, and migrated legacy asset URIs to the `nodex://assets/...` scheme.

### Fixed

- Fixed card-move menu interactions, selector focus behavior, side-menu text selection clipping, NFM tab-boundary focus escape, and project-manager open request consumption.
- Fixed project edit form seeding, restored a missing BlockNote utility source, tightened collapsed-toggle keyboard behavior, sped up local installs, and restored editor autolinking.

## [0.0.8] - 2026-03-08

A grouped card navigator

### Added

- Added Codex sidebar section actions in the workbench shell.
- Expanded documentation for NFM clipboard and copy behavior.
- Added a grouped cards sidebar navigator with collapsible active groups and a cleaner DB view selector.

### Changed

- Removed the final legacy schema-version compatibility shim.
- Removed legacy asset compatibility paths, simplified schema bootstrap, dropped remaining old migration layers, and switched schema tracking to SQLite `user_version`.
- Flattened asset storage and rewrote legacy asset URIs automatically at startup.
- Unified inline and block clipboard serialization so plain-text copy preserves more editor structure and inline markers.
- Refined sidebar section headers, chevrons, recents behavior, and hover/resize timing so the shell feels more immediate.

### Fixed

- Fixed cut-aware clipboard payload generation, nested-copy parent lookup, and related code-block copy polish.
- Fixed the v19 asset migration cursor during the storage cleanup.
- Stabilized sidebar show-more collapse state and recents ordering.

## [0.0.7] - 2026-03-07

Plan mode and message editing

### Added

- Added collaboration Plan-mode UI, including required-input cards, multi-question navigation, answered-state rendering, and post-plan implementation flow.
- Added optimistic thread prompts, thread message copy/edit actions, copied-state feedback, and a general UI dev-story page.

### Changed

- Fixed running-thread steer prompts so accepted steers stay in the composer shell until the authoritative user-message item arrives, instead of inserting an early optimistic user bubble at the wrong transcript position.

### Fixed

- Fixed request-card keyboard flow, drag-preview cleanup, and pointer hit-testing around copied and draggable thread content.
- Fixed steered-thread active-status resets.

## [0.0.6] - 2026-03-05

Multiple windows

### Added

- Added multi-window support, revision-based card conflict handling, selective install targets, and New Window app-menu and dock actions.
- Added stage-alias and settings-toggle shortcuts.
- Added inline card-property chip editing in the card stage.
- Added a project-wide optimistic journal for card mutations.
- Added instant tooltips for Codex file links.
- Added a connected-account rate-limit tooltip and thread completion notifications.

### Changed

- Scoped the Electron single-instance lock by server profile and refined thread running and elapsed indicators.
- Kept the kanban store alive across stage switches and auto-collected converged local overlays to make optimistic updates durable across the shell.
- Restyled Codex markdown links and aligned themed link token colors.
- Refined running-thread and empty-thread status rendering so the stage communicates runtime state more clearly.

### Fixed

- Fixed false stale-write conflicts during rapid card updates.
- Fixed same-card card-stage sync when external kanban mutations land while a card is open.
- Fixed Codex worktree startup races.

## [0.0.5] - 2026-03-04

Cards that run in their own worktree

### Added

- Added card run-targets with managed worktree startup, reusable per-card worktree paths, environment setup selection, auto-generated thread titles, and title-derived branch naming.
- Streamed worktree and setup progress directly into the new-thread UI and added a card-stage dev-story harness.

### Changed

- Renamed the side peek into the card stage, merged run-target controls into the Threads row, and tightened thread-stage composition and typography.
- Defaulted managed worktree starts to detached `HEAD` and surfaced the active thread cwd more clearly in the UI.

### Fixed

- Fixed run-target sync after thread start, thread reads before materialization, managed-worktree deduping and deletion semantics, stop-button state, CLI TOML parsing, and setup buffer and symlink validation.

## [0.0.4] - 2026-03-02

Codex controls in every thread

### Added

- Added configurable collapsed card-stage properties.
- Added a hover-reveal floating sidebar, a global right-pane width, and saner default width limits for the cards stage.
- Added real Codex model, reasoning, permission-mode, branch-selector, and live context-window controls in the thread stage.
- Added Toggle List Rules v2 with JSONLogic interop, editor support for opening markdown file links, and a redesigned settings overlay.

### Changed

- Moved kanban card properties to the top of the card UI and flattened the toggle-list rules panel into a denser Linear/Arc-inspired layout.

### Fixed

- Restored stage shortcuts while editing NFM and fixed the floating-sidebar offscreen shadow.
- Fixed Codex permission hints, branch watcher refresh, thread-stage rebase cleanup, and several remaining thread-stage UI issues.
- Fixed NFM code-fence round-tripping.

## [0.0.3] - 2026-02-27

Weekly calendar and Codex threads

### Added

- Added a weekly calendar with drag-to-create, drag/resize editing, an all-day lane, recurrence support, reminders, and richer event cards.
- Added the staged workbench shell with docked panels, calendar-aware navigation, settings surfaces, project emoji icons, floating search, and dual-pane stage-rail workflows.
- Integrated Codex app-server threads into the workbench with markdown rendering, tool cards, file diffs, running indicators, follow mode, persistent logs, and better exploration summaries.
- Added smart prefix parsing for block-to-card import and inserted inline-created cards at the top of the target list.

### Changed

- Reworked the shell toward a denser niri-like rail layout with glassy macOS-inspired chrome, collapsible sidebars, and a more focused titlebar and stage model.
- Consolidated calendar scheduling into a unified popover and improved special-copy and image-preview behavior in the editor.
- Shortened kanban priority badges to `P0` through `P4`.

### Fixed

- Hardened the local API by binding to loopback, enforcing a stricter localhost origin policy, validating backup IDs and calendar payloads, and capping SQL query output.
- Fixed recurring-calendar move semantics, overlap lanes, ghost previews, active-thread stop states, replayed Codex items, and a long tail of thread-stage and shell layout issues.
- Fixed Codex binary discovery in installed builds and code-block inline-copy newline escaping.
- Fixed CSS `@property` placement and ArrowDown visual-line movement from collapsed toggles whose first child is an image block.
- Fixed card-reference delete guards, active-border scoping, projected toggle-drop overwrite races, and the BlockNote toggle auto-open behavior.

## [0.0.2] - 2026-02-17

Inline cards, terminal and canvas

### Added

- Added richer projected inline-card workflows, including drag-handle send actions, cross-project drag/drop, childless embed normalization, and persisted projected-chip edits.
- Added inline card references, a terminal with running indicators, and an Excalidraw canvas view for card-level brainstorming.
- Added bidirectional NFM/Kanban drag-and-drop with grouped undo, spellcheck controls, richer toggle-list rules controls, and clickable property chips.

### Changed

- Replaced the terminal integration with `ghostty-web`.
- Reworked projected-card synchronization around a shared kanban store and editor controller, and made the side peek global across tabs and projects.

### Fixed

- Fixed projection reconciliation timing, focus retention, duplicate row updates, optimistic patch sync, and several inline-toggle chrome issues.
- Fixed NFM color parsing edge cases and isolated side-peek undo handling so editor undo stays scoped correctly.

## [0.0.1] - 2026-02-13

A local-first board for coding agents

### Added

- Bootstrapped the product as a local-first kanban board for coding agents, then grew it into a packaged Electron app with web support, distribution tooling, and a CLI for automation.
- Added multi-project support, project rename/config flows, All Tasks list views, side-peek editing, detailed edit history with undo/redo, and agent-facing read and SQL introspection APIs.
- Added the NFM editor stack on top of BlockNote, including toggle blocks, Notion import fidelity, image asset paste/upload, dark mode, search/replace, and the first toggle-list views.
- Added whole-store backups, stricter card-write validation, keyboard shortcuts, empty-column auto-collapse, and persistent card and side-peek state.

### Changed

- Migrated persistence from TOML files to SQLite and tightened CLI behavior around config, output, and server defaults.
- Moved the app from a simple board UI toward a richer desktop shell with Electron packaging, better chrome, and more persistent project-aware navigation.

### Fixed

- Fixed SSE controller shutdown handling, optimistic card updates, toggle drag/drop stability, editor newline and empty-line persistence, inline creator dropdowns, tag and estimate edge cases, and a long run of early UI fit-and-finish issues.
