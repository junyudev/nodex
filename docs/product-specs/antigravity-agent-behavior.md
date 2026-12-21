# Antigravity Agent behavior

Antigravity is Google's coding Agent. Nodex runs it as a built-in Agent beside Codex, Claude
Code and OpenCode: it has its own section in Settings > Agents, its own mark in chats, and its
limits among the usage meters. Configuration and storage are in
[Configuration](../CONFIGURATION.md).

## Profiles

A profile is one account. The section starts with one profile that uses agy's sign-in on this
computer; **Add profile** creates another, and each saved profile is a row with its own switch.
Opening a profile shows, in order, its name, account, sign-in method, the credentials that method
reads, and its executable. A link to a profile from a chat opens that profile.

| Sign-in method             | The profile needs                                  |
| -------------------------- | -------------------------------------------------- |
| agy on this computer       | agy's own Google sign-in, shared with its terminal |
| Google account             | A Google sign-in in the browser                    |
| Gemini Enterprise          | A Google sign-in, a Google Cloud project, location |
| Gemini API key             | An API key                                         |
| Agent Platform (Vertex AI) | An API key; project and location are optional      |

**agy on this computer** runs as agy does in a terminal: the same account, and the skills, rules,
plugins and MCP servers in `~/.gemini`. Signing in or out on either side does the same for the
other, and a sign-in or sign-out in a terminal reaches the profile at its next check. Only one
profile can use it, since agy keeps one sign-in for the computer; a new profile starts with it
while no other profile uses it, and other profiles name the one that does. Nodex's own chats stay
out of agy's terminal history.

Every other method gives the profile an account of its own, kept apart from agy in a terminal or
IDE and from other profiles, so several accounts run side by side. A Google account uses the plan
it belongs to; API keys and Agent Platform bill for use. An API key is stored encrypted on the
computer and never shown again. A profile whose method reads no key keeps none. Credentials in the
environment never reach a profile, so it only ever runs as the account its method gives it.

Turning a profile off stops its chats and keeps its sign-in. Removing a profile keeps its chats'
history.

## Account

An enabled, saved Antigravity profile has an Account row in Settings. Profiles that use agy on
this computer, a Google account or Gemini Enterprise use **Sign in**. For agy on this computer, agy
opens Google in the browser as it does in a terminal. For the others, open the sign-in page in a
browser or copy its link, then paste the code from the final Antigravity page or that page's full
URL. Gemini API key and Agent Platform profiles use **Connect** to verify their saved configuration
directly.

A profile that uses agy on this computer is ready as soon as agy is signed in: its models load by
themselves, and while agy is signed out its chats ask for a sign-in without starting agy. Models
load once for each sign-in found this way; after a failed load, starting a chat, refreshing models
or signing in again tries again.

Only **Sign in** opens Google in the browser. agy otherwise opens Google's sign-in page by itself
whenever it can't renew its sign-in, even when only the connection dropped, with nothing saying
the page comes from Nodex. So every other time Nodex runs agy, for a chat, a model load, a title or
usage limits, it tells agy there is no browser to open: a sign-in agy can't use then fails that
work, and Nodex asks for a sign-in in the Account row and the chat.

Nodex shows the active sign-in or verification step and puts any failure in the Account row.
The window that starts sign-in owns the response and can cancel it. Closing the last surface
showing that flow also cancels it. Opening Account can show the last known state while execution is
idle. Completing sign-in refreshes the account and its models. When the Agent supplies an account
email, the row shows **Signed in as** with that email.

**Sign out** asks for confirmation. Confirming stops running chats on the profile and clears its
account and model availability; for agy on this computer, agy in a terminal signs out too. Chat
history and workspace files stay available.

## Runtime

Antigravity profiles share one downloaded runtime in the current Nodex Profile.
With an empty executable path, a profile uses the downloaded runtime when present,
then looks for a compatible `agy` on the desktop PATH, the login-shell PATH and in
common install directories. Nodex skips executables that identify themselves as
the Antigravity IDE and prefers the first compatible CLI in search order. When all
recognized versions are too old, it shows the newest one and the minimum required
version in Settings and setup. An explicit path selects that executable. Settings
shows which executable a profile will use and any issue that prevents it from
starting chats.

Opening the runtime row reads local files and the last observed versions when
Agent execution is running. When execution is stopped, Settings shows the last
inspection if available. Opening the Antigravity section with a profile, choosing
**Check runtime**, or opening or returning to Nodex setup can start execution and
read `agy --version`. These checks
leave downloads and sign-in alone.

**Install** downloads and verifies the runtime. **Check for updates** looks for
a release and installs a newer compatible version when available. When Nodex
knows an update is available, the action reads **Update**. Settings shows the
download and installation phase, with **Cancel** while cancellation is possible.
All personal windows show the same progress, and closing Settings or its window
leaves the operation running. A version below the minimum blocks new chats.
A version below the recommendation shows the recommendation.

**Remove** asks for confirmation and removes the downloaded executable.
Sign-ins and chats are kept. Antigravity must be out of use, any installation
must finish, and any explicit executable paths into the download must be cleared
before removal. On a computer without automatic installation support, set an
executable path.

The managed runtime publishes installation facts for [Agent readiness](agent-runtime-behavior.md#agent-readiness-and-failures-around-the-composer).
Setup and the composer combine those facts with the selected profile's account and model state.
Where the runtime can be downloaded, both offer **Install** in place and show its progress there, and
a failed download offers **Try again**; only a computer without automatic installation support is
sent to Settings to set an executable path. Setup signs a profile in with the same account controls
Settings shows, opened beneath its row.

## Chats

Antigravity chats use the models offered to their configured account, including Gemini
and any Claude or GPT models the account offers. The picker uses the Antigravity mark
and the model name. Antigravity has no custom models. While signed in, Nodex reloads the
account's models at least hourly, so a model Google enables later appears without an update
or a new sign-in. A model's Thinking level appears
once Antigravity has reported the levels that model supports. The session default appears
as the actual available model or as **Choose model**. An existing chat keeps its exact
profile and model when either becomes unavailable. Scheduled chats can select a configured
Antigravity profile, model and thinking level.

Use Antigravity's native `/plan` command for planning. The Composer lists the slash commands
the Agent advertises. Permission choices follow the same catalog. Nodex applies its approval
policy while Antigravity stays in its native default mode, and offers native Auto only when
the Agent advertises it. **Edit from here** starts a fresh provider session and replays
the conversation up to the edited message.

Project skills resolve in this order when names overlap: `.gemini/skills`, `.agents/skills`,
then `.agent/skills`. Account-wide skills come from `~/.gemini/config/skills`. Available
skills appear in the Composer for the current workspace.

Nodex's tools reach Antigravity as a short list it loads directly: the delegation and task
tools, `get_context`, `search`, `fetch`, `open_in_nodex`, `send_to_inbox`, and `tool_search`
with `tool_call`, which find and run every other Nodex tool. Antigravity sets tools aside once a
session's tools grow past its budget, its own MCP servers included, so the short list keeps every
Nodex tool within reach. A tool run through `tool_call` appears in the transcript as that tool.
Browser and Computer Use tools are always listed.

Images use the model's image input. Supported audio, PDFs and text documents are included
when the session accepts their content type. Other files, folders and line ranges are
referenced by path in local chats. In live and copied chats, an image file read keeps its path and
an owned image or unavailable-image record. MCP screenshots stay on the tool step that returned
them.

Conversations from the Antigravity app and its command line can be copied into Nodex chats from Settings >
Conversations; see [Antigravity history](native-conversation-connection-behavior.md#antigravity-history).

A native Antigravity subagent call appears in the transcript and the Subagents tab. Its
read-only detail opens beside the chat and shows the children Antigravity can identify,
with their roles, prompts and recent steps. Individual children have no composer or Stop
action. A batch going idle leaves each child's outcome to its own transcript.

Shell commands Antigravity leaves running appear in the Chat Summary's Background
section once Antigravity hands them off. Select a command to follow its output.
If Antigravity sends no foreground progress for 15 minutes, Nodex resolves the reply.
An approval or question awaiting the person pauses that deadline, and so does a tool,
command or subagent Antigravity reports as unfinished while it is still answering. Once
Antigravity has answered, that leftover state no longer holds the reply open: commands that
survive the reply report back through their own continuation.

Use the Chat's Stop action to stop the whole execution, including its background
commands. A command leaves Background when it exits or its Agent stops.
