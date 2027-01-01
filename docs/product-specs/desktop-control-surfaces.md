# Desktop control surfaces

Nodex presents Browser Use, control of supported browser profiles, and Computer Use through one native desktop-control system. The task transcript remains the durable record; live screenshots, remote layers, native placement, and cursor state are bounded ephemeral projections owned by the Main process.

On macOS, these Agent capabilities use the Desktop Tools Component installed in the
Profile. New Agent execution can use Desktop Tools as soon as Nodex finishes
verifying the installation. If the Component is removed while in use, Nodex
releases its files the next time it starts.

## Availability

The built-in Browser is available to local Agents on macOS and Windows when the verified runtime and its transport are ready. Control of the user's own browsers additionally requires the installed native host, and a browser takes part while it has a supported family and a connected allowed extension instance. Browser Settings reports the live provider state as checking, unavailable, not registered, registered elsewhere, needs repair, waiting for extension, or ready.

Whether a chat can control the user's own browsers depends on the installation, never on which of them are open. An Agent looks up the connected browsers whenever it chooses one, so it can use a browser that connects while its chat is running.

Nodex sets up control of the user's browsers in the background, so the app opens without waiting for it. A turn that starts before the setup is done waits for it, for at most ten seconds.

A browser's host says once which browser it serves. The browser then counts as connected until that
host ends, so a host that answers late or a busy computer never looks like a disconnected browser.

On macOS, Nodex needs a reachable browser host with the trusted signature. It
does not need to own the browser's registration. The installed app registers
the host for the personal Profile in each browser that has no registration, and
repairs registrations whose host executable has disappeared. A registration
pointing to another existing host stays with that owner. When that host carries
the same signature as Nodex's host, Nodex connects through it, and Browser
Settings shows the usual waiting-for-extension and ready states. **Registered
elsewhere** appears only when no browser has a registration Nodex can use.
Nodex identifies the ChatGPT extension host by its signature. Other programs’
sockets and sockets left behind by hosts that have exited never affect the
connection status. Browser Settings shows **Needs repair** only when the trusted
host fails to answer Nodex or presents a different signature on the connection
Nodex uses.
Development instances leave the user's registration alone by default. An
explicitly opted-in development instance shares a trusted existing registration
and registers anywhere else for the duration of that launch. On clean exit it
gives back any registration it still owns. Test instances neither register with
the user's browsers nor connect to them.

Computer Use is available only when its verified helper and operating-system requirements are ready. Its service uses the Desktop Tools runtime and the owning Profile without requiring a separately installed Codex app or sharing another Profile’s configuration. A failure in one control backend does not weaken or implicitly enable another. Desktop tools are available to local Agent execution. Remote and WSL execution do not receive local desktop tools. Native picture-in-picture is available on macOS.

On Windows, Computer Use uses the verified helper for the installed architecture. A local Agent
can request app access through the chat's normal approval flow. Windows Computer Use settings show
availability, the Computer Use switch, and any app approvals saved in the user's Codex configuration.
Removing an app from **Always-allowed apps** revokes its saved approval. Turning Computer Use off
closes its connection and stops its helper, including for chats that already opened it.
The helper owns Windows capture, input, privacy indicators, Escape handling, and restrictions
on controlling elevated windows. Locked Use, click sounds, and Messages
approvals are macOS features.

### How Agents find them

Every local chat that receives desktop tools gets one JavaScript tool, `js`, and the skills that explain it. The tool's description names what that chat can control (the in-app Browser, the user's own browsers, apps through Computer Use) and gives the absolute path of each skill. One **Browser** skill, `browser:control-browsers`, covers the in-app Browser and every connected browser. It imports its client by absolute path, so an Agent never resolves a plugin location itself. A browser the user names decides the selection; “Browser” and “browser-use” name the capability, not a browser. Browser and desktop control have no `nodex` CLI command.

Nodex installs the Browser skill and its lifecycle hooks in each Codex home it manages, including the homes of API-key connections. A chat whose Codex home belongs to the user, or whose plugin setup failed, still gets `js` and reads the Browser skill from the path its description gives. `get_app_capabilities` tells an Agent whether its chat has desktop tools, which of the user's browsers are connected and, when a tool is missing, why. Right after Nodex opens, `js` can still be starting when a Codex chat's first turn begins. It then joins that turn as soon as it is ready, and the Browser skill tells the Agent to look for it again instead of giving up.

Local chats receive the desktop tools alongside the user's own MCP servers. Codex chats also receive Desktop features. When desktop tools cannot be prepared, the chat continues without them. The built-in Browser opens in the window that sent the message. A turn that no window sent, such as a queued, scheduled, or Agent-started turn, keeps the Browser window the chat already had. Archiving or deleting a chat releases its Browser pages and closes its Runtime-owned JavaScript session. A chat's JavaScript session keeps the bindings its Agent built while the chat is in use; after 30 minutes with no turn using it, the session closes, and the chat's next JavaScript call starts a fresh session.

An Agent's JavaScript session keeps what the Agent has set up in it, such as its connection to the Browser, for as long as the chat's Runtime runs it. A message sent while the Agent is working redirects the Agent at once but does not discard that session: a script already running finishes, and the Agent's next script runs after it with everything still in place. Stopping the reply is what stops a running script, and it starts the session over.

### Choosing a browser

On macOS, Nodex connects to Chrome, Edge, Brave, Opera, Vivaldi, Dia and Arc through the
ChatGPT extension. A connection uses the existing browser profile and its sign-ins. The
in-app Browser keeps its own sign-ins. Browser Use can report the current HTTPS default
browser, whether Nodex supports it, and which extension profiles are connected. On macOS,
Browser Use checks whether a supported browser is running by its application identity. Nodex
identifies Dia and Arc from their signed running applications. If it cannot verify a
Chrome-compatible browser's app, it reports the app identity as unknown. Tab focus stays
bound to the exact connected extension and tab.

Nodex verifies the native host's signing team and identifier on the live connection, then reaches it through the attested OpenAI-signed Node runtime from Desktop Tools. The host permits that runtime's client only when it runs under the signed runtime too, so the bridge connects from a child of the signed Node process. Sockets owned by other hosts are skipped without spawning that runtime. The host applies its own client policy. When a verified host closes the connection without responding, Browser Settings reports the failure and existing-browser control stays unavailable until a connection succeeds.

An explicitly selected browser or tab remains in force for the task. For account work
without a named browser, the Agent prefers a connected profile with the site open, then a
connected profile of the system default browser, then the in-app Browser. An open tab
helps the Agent choose where to start. The requested page determines whether sign-in is
required. If the expected browser is unavailable, the Agent explains which browser it
selected and what the user can do. If the user named the unavailable browser, the Agent
reports the reason and waits for it to connect or for the user to choose another browser.

### Existing browsers on Windows

Nodex connects to Chrome and Edge through the ChatGPT extension. Browser Settings shows **Waiting for extension** until an allowed extension instance connects. **Ready** means Nodex can address that instance and its tabs. Browser discovery uses the extension's exact ID and instance ID.

Windows registers the browser host for the current user. The Chrome and Edge native-messaging keys under \`HKCU\Software\Google\Chrome\NativeMessagingHosts\` and \`HKCU\Software\Microsoft\Edge\NativeMessagingHosts\` are shared by the 32-bit and 64-bit registry views. Nodex writes each key once and leaves machine-wide entries alone. The browser opens the manifest in the owning Nodex Profile, which points to the verified host executable for the installed Windows architecture.

The installed app registers for the personal Profile. Development instances can use `vp run dev --register-browser-host` to register for one launch and give back any registration they still own on clean exit. As on macOS, Nodex needs a reachable host with the trusted publisher signature, not ownership of the key. A registration from another app or Nodex Profile whose host carries that signature stays in place, and Nodex connects through it. Nodex repairs a registration whose manifest or host executable has disappeared. Only a registration whose host Nodex can't verify shows **In use by another app**, or **In use by another Nodex Profile**, with its manifest path. **Use with Nodex** replaces only those registrations. **Give back** restores the previous registrations and turns browser control off. **Turn off** also releases registrations created by Nodex. A registration changed elsewhere after Nodex took ownership stays in place. Nodex removes copies of older hosts from the Profile once nothing references them; a copy that is still running is removed at a later start.

The Profile keeps its recovery receipts at `runtime/agent/chrome-control/windows/registration-v1.json`. The Windows installer uses the current Chrome and Edge defaults to find the owning Profile, including custom Profile homes. During uninstall or install-over, it restores each default only if the receipt belongs to the affected installation and still matches the current registry value. A receipt with no prior default removes Nodex's default and removes a Nodex-created key only if it is empty. Installer maintenance stops the installed REPL and helpers before removing payload files. Profile files and copied hosts are retained. After upgrade, Nodex can register the new verified host under the usual ownership and takeover rules. Giving back control from Settings also removes the Profile's entries from the shared host resource lists.

## JavaScript sessions

Outside Codex, each chat has its own JavaScript session, which starts with the chat's first
JavaScript call; a chat that never makes one has none. On macOS those sessions normally run in
one shared process, which closes with the last of them. While its kernel is live, bindings survive
chat turns and provider restarts. A change to the effective execution policy, the working directory or
what the chat can control, such as turning off control of the user's own browsers, starts a fresh
kernel. A browser that opens, quits or reconnects does not. Stopping a running JavaScript call resets
its bindings. Host-managed kernels are released after 30 minutes without activity and when their
Runtime closes. After a reset, the next JavaScript result tells the Agent why its previous bindings
are gone. A fork has its own session.

The shared process runs one script at a time, so a chat's script can wait for another chat's to
finish. It does not wait for a person: when another chat's script has been waiting a few seconds for
someone to approve a site or an app, the chat continues in a fresh session of its own. Its Agent is
told why.

On macOS, the effective chat permission mode applies to JavaScript and its child commands:

| Mode                               | Reads                                    | Writes                                                                                                                   | Direct network             |
| ---------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| Ask for approval or Approve for me | OS-readable paths allowed by the sandbox | The execution workspace, Project Sources, attachments, and the session scratch directory, subject to sandbox protections | Blocked                    |
| Full access                        | Paths the OS account can read            | Paths the OS account can write                                                                                           | Allowed within host policy |

Codex also honors writable roots in its native workspace policy, which can include the system
temporary directory. A native Codex read-only context follows its read policy and blocks
filesystem writes and direct network by default. Windows retains its existing desktop tool
execution behavior.

`nodeRepl.cwd` reports the working directory. `nodeRepl.tmpDir` reports the temporary directory.
On macOS, temporary files go to a scratch directory of Nodex's own, not the system's. Chats that
share a process share its scratch directory; each still has its own session, working directory and
permissions. Codex chats use a process of their own, apart from other chats. A scratch directory is
removed when its process exits, with abandoned directories cleaned up on startup. Other processes
under the same OS account can read scratch files if their read policy permits it. An Agent keeps
secrets in memory and sends them directly to the intended command.

The JavaScript approval card shows the code and can allow JavaScript for the chat. The allowance
survives Stop and app restarts and ends when the chat’s permission mode changes. Site and app
consent is separate and can offer approval once or for the chat. Full access accepts these
consent requests without asking and declines a request that needs a typed answer. A request that
requires automatic review is declined in every mode.

## Pages an Agent sees and controls

An Agent sees every page open in the built-in Browser beside its chat, whoever opened it, and which one is in front. It can read what a page says without controlling it, and nothing about the page changes. Local files and pages from sites denied in Browser Settings are listed, but an Agent can neither read nor control them.

An Agent controls a page from the first thing it does in it until the Turn ends. It can click and type in the page as soon as it is there, also while parts of it, such as pictures, are still loading. Meanwhile **Annotate** is paused for the page and the chat's pages stay with the window they are in. When the Turn ends, a page the Agent opened closes unless the Agent kept it, and a page the user opened stays. A page that stays is an ordinary page again: nothing the Agent set up in it is left. One the Agent kept to continue in a later Turn closes with the Turn that works in it again, unless it is kept once more. Control ends with the Turn even if a page has stopped responding.

What an Agent does in a page stays in that page. Its clicks, keys, text and scrolling reach the page and every page embedded in it, on screen or in the background, and never take the keyboard from the person: a message being written goes on, and nothing the Agent types ends up in it. A page answers as it does to a person, including editors that handle keys themselves and whatever shows under the pointer. There are limits. Chromium marks what a device sends, so a part of a page that accepts nothing else, such as some checks against robots, ignores an Agent. Text typed into an embedded page of another origin goes in as plain text. An embedded page of another origin that is drawn turned or scaled takes an Agent's text and keys, but not its presses. And what the browser draws itself does not react to an Agent's pointer, apart from sliders: instead of using the opened list of a select box, the arrows of a number field or a scroll bar, an Agent chooses the option, fills the number or scrolls.

A page that opens from one the Agent controls, by a link or a script, is the Agent's to work in as well. It is listed with the Agent's other pages and is the active one, unless it opened in the background. It belongs to whoever has the page it came from: one from a page the Agent opened closes with the Turn unless the Agent kept it, and one from the user's page stays open. If Browser Settings deny its site, nothing opens and the Agent is told. What the user opens with a press of their own is an ordinary tab, also from a page the Agent controls.

An Agent can ask for a page size, such as a phone's. The pages it controls then have that size, on screen or in the background, until it resets the size or its control ends; after that each page has the size its user gave it again. The size shows in the page's device toolbar as `Set by Agent`, and what the user changes there takes over. Without such a size, a page in the background keeps the one it was last shown at, and one nobody has shown yet measures 1280 × 720.

If the process running the Agent stops before the Turn ends, because it crashed, was restarted or its configuration changed, control ends at that moment and every page stays open as a tab of the chat. A script that outlives its Turn cannot take a page over.

## Pictures of a page in the built-in Browser

An Agent can take a picture of what a page shows, of any area of it, or of the whole page. The page may be in front, behind another tab, in a chat nobody is looking at, or still opening. A picture shows the page as it looks at its own size, however small it is drawn on screen, and in sRGB colors, whatever the screen's are. A position in the picture is the same position on the page. The pictures of [annotations](workbench-shell.md#browser-annotations) and **Capture screenshot** follow the same rules.

Taking a picture leaves the page alone: it keeps its size, layout and scroll position, and someone looking at it sees nothing happen.

A picture that reaches beyond the view does not scroll the page there. An embedded page of another site, or an image that loads once it is scrolled to, is therefore missing from it unless it is in view, and an Agent that needs one scrolls to it first. A picture has at most 40 million pixels and 32,767 on a side. A larger one, or one too large to send, is refused with the advice to take a smaller part.

A page that is busy, or waits for an answer in a dialog, may not draw itself in time. The error then says so, and that the Agent can try again.

## Website tools

The built-in Browser advertises website tool discovery and invocation through its WebMCP capability. The registry is installed on `document.modelContext` before page scripts run. Registration requires a secure context and origin-keyed agent clustering for network documents; local file documents use their secure-file boundary. Tool definitions and results must be JSON-serializable; registrations belong to the current document, support abort-based removal, and carry identities that reject stale discovery results after replacement or removal. Unsupported user-interaction requests fail explicitly.

The page bridge exposes only this document-owned registry and callbacks. It grants no host, filesystem, or general application IPC capability. Browser Use continues to apply its existing page admission and policy boundaries. Discovery and invocation metadata accompanies the tool result so the transcript can show each website action with its definition, input, output, and explicit truncation state; see [Thread Transcript Behavior](codex-thread-transcript-behavior.md).

## Native picture in picture

An admitted local task becomes active when Browser Use has an open session or Computer Use has an active item. Main admits desktop activity from the current local Codex connection or from a live Agent Runtime lease and its authorized Run attempt. Both producers address the same task, the chat’s execution root Thread. Browser Use and Computer Use can be active in the same task and retire independently. Browser presentations retain only the bounded latest accepted raster for each open presentation. Computer Use remains a native remote layer and is not copied into renderer history.

The native stack attaches to the focused eligible Nodex window, then the most recently eligible window, or the only eligible window. It follows native window movement without renderer animation frames and disables both stack-placement and companion-window motion when the system requests reduced motion. Use **Send to Mini** on a live preview to move the stack beside Mini. Choose **Return Picture-in-Picture to Nodex** or hide Mini to move it back to a Nodex window. See [Mini live previews](mini-behavior.md#live-previews). When the same Browser surface is already visible in the selected Nodex window, its duplicate native presentation is temporarily suppressed without changing the user's visibility choice.

Clicking a built-in Browser presentation focuses its exact task tab. Clicking an existing-browser presentation focuses the exact connected extension instance and tab. A stale, disconnected, or mismatched instance is ignored rather than falling back to another profile.
Presentations produced by the policy-gated CDP backend are display-only and do not borrow the built-in Browser focus route.

## Visibility and lifecycle

**Hide for this task** hides the selected task’s preview. **Hide for all active tasks** hides the previews of the tasks active when the menu item is chosen. Neither stops a task or changes the global picture-in-picture setting. Each preview can be shown again from its chat summary or Mini card.

Main persists the global setting, maximum display size, and per-task visibility in the local Profile, keyed by the execution root Thread. Reloading, closing, or archiving a task preserves its choice. Permanently deleting the task removes it.

Renderer windows read a bounded revisioned snapshot and submit intents. They do not own active-task truth, the complete visibility map, native callbacks, Browser images, or window attachment. Ending a Turn or Run attempt, archiving or deleting its Thread, losing or replacing its execution generation, and quitting Nodex release its presentations. A new connection or Runtime lease starts empty.

## Failure and privacy behavior

Malformed or oversized Browser images are rejected before native decoding. Main bounds presentation count and estimated decoded bytes per session, task, and process. A built-in Browser page event too large for the Browser Use connection still reaches the Agent with each long text value shortened and marked as truncated, keeping its identifiers; an event that still does not fit is skipped and logged by its method name. Neither ends the Browser session. Diagnostics contain only bounded operation/result fields, coarse timing, backend/family, revision, and a salted task hash; they never contain screenshots, URLs, page titles, prompts, or raw extension payloads.

If the native host, Computer Use service, or browser extension disconnects, Nodex keeps task and preference truth in Main, releases identities that can no longer be addressed, and reconciles only against a newly verified service or extension instance. Auxiliary UI failure cannot fail the Agent protocol generation.
