# Windows host behavior

Nodex uses the operating-system account's home directory for the default Profile:
`%USERPROFILE%\.nodex` on Windows. An explicit Profile setting or `NODEX_HOME`
retains precedence. Paths may contain spaces and non-ASCII characters; drive and
UNC paths retain Windows path semantics.

Desktop notifications, clipboard, `nodex://` links, single-instance routing,
menus, dictation, Terminals and local Agents use Windows host integrations.
Packaged notifications, Workbench windows and the Start menu shortcut share the
application identity `app.jyu.nodex`. Main sets it before creating any windows,
so restored and newly opened Workbench windows share one Nodex taskbar group.
Development builds use `app.jyu.nodex.dev` for their windows and notifications.

Existing file-manager commands open directories in Explorer and reveal files in
their containing directory. They require an existing absolute local path and
preserve paths with spaces and non-ASCII characters. External editor discovery
and application-specific file opening remain unavailable on Windows.

The per-user installer registers `nodex://` before first launch under
`HKCU\Software\Classes\nodex`, with a URL Protocol marker and the installed
`"Nodex.exe" "%1"` command. Packaged launches leave this installer-owned handler
unchanged. Uninstall removes application files and Start Menu/Desktop shortcuts,
and removes the protocol key only if its command still points to that installation.
The Profile is preserved.

Ordinary Desktop quit gracefully shuts down its selected Core generation within
a five-second Scope-release bound. A crash or force-termination can leave detached
Core running; the CLI and other clients can also start Core without Desktop.

## Notification area and startup

Windows keeps Nodex available in the notification area. Closing the last Workbench
window hides it and retains its renderer, Core, Agent turns and clock Automations,
whether idle or busy. Other Workbench windows close normally. Left-clicking the
icon restores and focuses the last window without changing its current chat.
Right-click opens a native menu with nonempty Running, Unread, Pinned and Recent
chat sections, New chat and Quit. Sections show three chats before a More submenu.
Titles use at most 35 Unicode codepoints. Existing chat and Workspace owners supply
the bounded catalog, activity, unread state and ordering; the tray owns no history.

The menu lists chats from the personal Space. Choosing a chat resolves its current
Workspace placement there. New chat opens the default draft for the current Project
in the personal Space. With no personal Project in focus, it opens a projectless draft
in the personal Space. Quit asks for confirmation while local chats or clock Automations would
be interrupted, then uses ordinary graceful Desktop shutdown. Cancel keeps Nodex
running. Process termination bypasses this interactive confirmation.

The application Scope owns the tray and native theme subscription. The ICO follows
the system notification-area appearance independently of Nodex's appearance.
Packaged Stable, Nightly and update-disabled builds have distinct stable GUIDs;
development has no persistent GUID. Regenerate the committed assets from
`resources/nodex-icon.svg` with `vp exec tsx scripts/sync-windows-tray-icons.ts`
or the existing `vp run sync:icons` command.

Enabling **Open at login** in General registers
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Nodex` for the installed
executable with `--startup`. Windows Startup Apps can also control enablement.
Install-over preserves registration and Windows' disabled state. Uninstall removes
the Run value and startup approval when the command still belongs to that
installation.

Startup activation starts the tray, Core and Agent Runtime without creating
Workbench windows. The first foreground open applies **Restore windows**.
An ordinary launch, `nodex://` link or tray action then opens or focuses a
Workbench window. If the last Workbench window is closed while still opening,
it stays hidden in the tray until the next foreground open. A repeated startup
activation leaves windows as they are.

Install-over and uninstall first close processes whose executable image is inside
that installation directory. Detached Core receives an authenticated shutdown
request for its exact process and has eight seconds to drain. Remaining Core,
CLI, Agent, standalone Node and search processes are forcibly stopped with a
bounded wait after their image path is checked again. Other installations,
system runtimes and the Profile are left intact. If those files cannot be
released, maintenance fails before replacing or removing them.

Background service installation, Browser control,
Computer control, Appshot, saving a window to the Inbox and Apple DeviceCheck are unavailable on Windows.
Main's host capability policy gates native acquisition. Existing typed feature
availability observations govern renderer actions; an unavailable integration
cannot load a macOS native bridge or prevent local startup.

Windows clipboard reads and writes use Electron. Claimed text/HTML enhancements
retain the observed private structural MIME descriptor and other formats. The
host checks the observed clipboard contents before enhancement and verifies the
committed text/HTML afterward. Structural authority still belongs to Core; native
clipboard data supplies only its bounded descriptor.

Settings → General → Terminal shell offers Automatic followed by the installed
PowerShell 7, Windows PowerShell, Command Prompt and Git Bash shells. Automatic
uses PowerShell 7, then Windows PowerShell, then Command Prompt; it never selects
Git Bash. The Profile preference synchronizes across windows and applies only to
new terminals. If the chosen shell is removed, its saved choice remains visible
as unavailable and new terminals use Automatic until it is available again or
the user changes the preference. WSL is not listed.

Terminals discover shells from the captured host environment. PowerShell 7 discovery also checks `%ProgramFiles%\PowerShell\7`
and the user ZIP installer's `%LOCALAPPDATA%\Microsoft\PowerShell` directory
when they are absent from PATH. Git Bash discovery checks Git launchers on PATH,
sibling Git installation paths, and machine and per-user Git install directories.
ConPTY launches Git's `bin\bash.exe` console wrapper with `--login -i`, preserving
the Windows working directory, inherited environment and task-bound `nodex` CLI
search path.
Windows executable discovery honors case-insensitive PATH and
PATHEXT without launching a login shell. Environment overlays replace names
case-insensitively, including PATH, and explicit removals remove every case variant.
Terminal, Codex and Git child environments omit inherited Electron runtime modes,
Node debugger flags and desktop crash-reporting pipes while retaining user
credentials, proxies, certificate settings and other Node options. Owned child-process cancellation ends
the complete Windows process tree. ConPTY owns Terminal process-tree release.

Git launches prefer a native `git.exe` from the selected PATH. A PATH containing
only a `.cmd` or `.bat` Git launcher uses the captured ComSpec with escaped arguments;
native Git does not acquire a command interpreter. Main and Git workers share this
launch policy. Commit messages travel over stdin, preserving multiline text without
shell evaluation. Batch launchers reject line breaks and NUL in command arguments.

Task-bound `nodex` shell commands select the current build, Profile and Project
in PowerShell, cmd and Git Bash. A child task can inherit its parent's binding;
an explicit revoked child binding always denies access. Other local Agents
receive a PowerShell command prefix with the same explicit Profile context.
Remote execution hosts do not acquire local shell bindings.

Agent execution uses the release-locked standalone Node runtime independently of
Browser tooling. Both packaged and ordinary development launches verify its
manifest, host architecture and executable bytes; they never substitute host Node.

OpenCode setup downloads the official Windows standalone executable for the host
architecture into the account's `.opencode\bin` directory. It verifies the version
before selecting it, refuses to replace an existing installation and cleans up a
cancelled or failed download.

## Codex sandbox

Codex needs Windows sandbox setup before running a chat in Ask for approval or
Approve for me. The Agent problem notice beside the composer shows when setup or
an update is needed. **Set up** lets Codex's native helper request Windows
administrator approval. If that setup is canceled, fails or times out, **Set up
without admin** uses Codex's unelevated sandbox instead. Organization policy can
limit these choices; when only the unelevated sandbox is allowed, **Set up** uses
it. Nodex never falls back to another mode on its own.

The notice shows setup progress and offers Cancel. A canceled, failed or timed-out
setup leaves the chat waiting for setup and offers Try again.
Setup waits at most twenty minutes for completion; readiness checks have a
twenty-second bound. A fresh Codex process verifies readiness after completion.
The selected Codex home retains successful setup across Nodex restarts.

Setup belongs to the Agent instance and its endpoint generation. Replacing the
Agent or closing its Runtime releases its setup endpoint and waiter. A late
completion or Cancel from an earlier generation cannot finish or cancel the new
one. Cancellation does not roll back Windows changes a helper has already made.
Only setup status and classified failures reach the UI, never native helper errors
or private paths.

Restricted turns check their own execution endpoint before starting. Changing a
Windows chat's permission mode reopens the Codex session, so the new turn uses
the current sandbox configuration. Full access remains available without sandbox
setup. Electron stays unelevated and renderer sandboxing is independent.

## Window chrome

Each Workbench window has a 36 logical pixel application row above its workspace.
The row scales with app zoom and contains one sidebar/back/forward navigation group,
File, Edit, View and Help, and a native drag surface. Measured Window Controls Overlay
geometry reserves the native minimize, maximize and close buttons only in this row.
Workspace tabs, Page and chat headers, the content panel, and content full view
remain below it, with ordinary content padding. Content full view and OS fullscreen
are distinct; OS fullscreen clears native-control exclusions.

The rail and pinned or floating sidebar begin immediately below the application row.
The workspace header spans the content column only. Full pages without workspace
header content, including Settings, use an 8 pixel page-surface gutter instead of
reserving a blank workspace header.

Main's application menu owns commands and their current enabled state. Windows
presents a window-scoped snapshot through the renderer menubar. The native menu
stays set without a bar of its own, because the title bar is hidden, and hears the
shortcuts that the focused page, editor or Terminal leaves unused, as on macOS and
Linux. Invocation from the menubar rechecks
snapshot membership, enabled and visible ancestry, and the requesting window's focused
content. A refreshed menu or snapshot revokes old item IDs. Navigate remains under
View; Settings is under Edit, Quit (`Ctrl+Q`) ends File, and Check for Updates and
About are under Help.

Alt alone reveals mnemonics and focuses the first menu on release. F10 toggles menu
focus; Alt plus a menu mnemonic opens it, and a focused bar accepts mnemonics without
Alt. Arrows navigate menus and items. Escape closes the menu and restores prior focus.
Pointer input toggles a menu or moves between open menus; window blur exits menu mode.
Keyboard opening and switching focus the first enabled item. Focused menu triggers
remain highlighted in light, dark and forced-colors appearances; popups have no
container focus outline.
Popups scroll within the viewport with a 6 pixel margin and a 220 pixel preferred
minimum width. Menu accelerators use Win, Alt, Ctrl, Shift order with `+` separators.

Native caption height is `round(36 × combined app zoom)`. Caption symbols follow
the selected Light, Dark or System appearance, including later native theme changes.
The native window title names the window's content and ends with `— Nodex`, as
[Workbench Shell](./workbench-shell.md) describes. Native double-click
maximize/restore and Snap Layouts retain operating-system ownership.

Windows keeps Mica while unfocused. Windows versions without supported Mica, or
without GPU compositing, use an opaque themed surface. Full-window image previews
clear native captions vertically for their content and top-right actions. Ordinary
dialogs do not acquire caption padding.

## Settings

Settings navigation and search omit Computer use on Windows, including direct links.
Browser keeps the built-in Browser's history, downloads, credentials, extensions,
permissions and link preferences. Profile import and control of external browsers
are absent because their host integrations are unavailable. General retains the
running Nodex version and the shared app-update status, preferences and actions.
Packaged x64 builds support updates when their distribution channel is enabled.
Local and CI packages, including arm64 installers, have updates disabled.
Unpackaged builds report that updates require a packaged build. Host capability policy determines this presentation; temporary readiness
of a supported feature remains visible within its owning page.

## App updates

Windows uses the same Main-owned update states and renderer controls as macOS.
Stable and Nightly have their own x64 feeds, and only strictly newer
Release Identity build versions are eligible. Feed and download errors are
recoverable. A staged installer becomes ready only after its byte length and
pinned Ed25519 signature are verified.

Restart to update finishes graceful Desktop and Core shutdown before handing
the verified installer to silent per-user NSIS maintenance and relaunch. A ready
update at ordinary quit installs without relaunch. OS session end never installs
an update. The selected Profile and installer-owned protocol registration survive;
the installer relaunches one installed Desktop. Because Nodex returns, Restart to
update does not ask about scheduled Automations; it still asks before ending a
chat at work. See the
[Windows packaging runbook](../release-windows.md#packaged-update-configuration).
