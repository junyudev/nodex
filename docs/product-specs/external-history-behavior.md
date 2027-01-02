# Claude Code Chats Outside Nodex

## Intent

A person also talks to Claude Code in a terminal, an editor or another app. Nodex finds those
conversations where it finds its own chats: in the [command palette](command-palette-behavior.md#chat-search-model)
and through the Agent [`search`](agent-interface-behavior.md) tool. Nobody imports anything first, and
an import stays what it is: the way to go on with one in Nodex.

## Access

Searching these chats needs its own grant, one per Profile. **Agent history access** never implies it:
that grant reads the same files for their [counts](usage-history-behavior.md#agent-history-access) and
promises to keep no content.

- Before the grant, Nodex reads no conversation. It looks only at the names of the session files, to
  know whether there is anything to offer.
- Only the person grants it, in a Nodex dialog that says what is kept, that their agents can read it,
  that what an agent reads goes to its model provider, and how it ends. Agents and Mods cannot ask
  for it or change it.
- The dialog opens from two places:
  - a row in search, once a Claude Code home holds a conversation Nodex does not show. Chats has it
    below any typed query's results, and All only when no chat matches. **Not now** removes the row for good; closing the dialog keeps it.
  - **Settings › General › Privacy › Search Claude Code chats**, which also shows how far the first
    reading is and withdraws the grant.
- Granting from the palette returns to the same query, and its results fill in once the chats are read.
- Withdrawing stops a reading in progress, then deletes the whole store before it returns. Chats
  continued in Nodex are ordinary chats and stay. Granting again starts over.

## What is read

Nodex reads `projects/<folder>/<session>.jsonl` in every local Claude Code home a Profile uses
outside Nodex: `~/.claude`, or the directory its Claude profiles set. Homes only Nodex writes to
hold no such chats. Several Claude profiles on one home read it once, and a home no profile uses any
longer takes its conversations with it.

From a file it keeps what Nodex keeps of its own chats for search: what the person typed, the
replies, command lines up to 4,096 characters, and the paths of changed files. It also keeps the title,
folder, branch and times. It does not keep tool output, thinking, pictures, notices or compaction
summaries. A message longer than 200,000 characters keeps its opening. Messages from before a
compaction are kept, and messages a rewind left behind are not.

**Each conversation appears once.** A session that Nodex ran, or that someone imported, is that Nodex
chat and is never listed beside it. The same session in two homes is one conversation, read from the
file that changed last. A fork is a conversation of its own, as it is in Claude Code.

**Subagents are not listed.** Their transcripts belong to the conversation that started them, whose
own reply says what they found.

**A conversation outlives its original.** Claude Code deletes old sessions by itself, after 30 days
unless told otherwise, and an old conversation is the one a person is least able to find another way.
What Nodex read therefore stays searchable and readable, and says that the original is gone.
Withdrawing the grant deletes it.

## Keeping up

Nodex looks for changes when someone searches, at most every 15 seconds, and every five minutes while
Agent execution runs. It never starts execution to do so. An unchanged file costs one look at its size
and time, and a longer one is read from where the last reading stopped. A rewritten file is read again
from its start.

The first reading takes the newest conversations first and makes each searchable as it goes. Until it
ends, search says `Still reading your Claude Code chats, newest first`, and Agents see partial
coverage for the `external` source. Reading uses at most half of one processor core and has a
[store of its own](../adr/0102-chats-outside-nodex-are-searched-in-their-own-store.md), so it never holds up an Agent that is writing. A file that
cannot be read is tried again on the next pass, and Settings shows how many there are.

## Search results

These chats follow the [Chat Search Model](command-palette-behavior.md#chat-search-model): the same
matching, ranking and evidence. They appear only for a typed query, never among recent chats or in
pickers that attach or message a chat. A row says `Claude Code` beside its title. Its location is the
Project that owns its folder, by the rule [import](native-conversation-connection-behavior.md) uses,
or else the folder's name, and choosing a Project in the palette narrows them like any chat.

`search` gives such a hit an id that starts with `claude-code:`, and `external` names the Agent and
says whether the original is gone. `read_session` reads that id with the same views, paging and item
addresses as a Nodex chat. It cannot be messaged, waited on or changed. A search or read that another
Member makes through a Space never reaches these chats.

## Opening one

A result, a link or an Agent's reference opens the conversation in a dialog. It starts at the matched
message with the words marked, loads earlier and later messages on request, and folds commands and
changed files into one line. It says where and when the conversation took place. Nothing in it can
be edited, and opening it imports nothing.

**Continue in Nodex** makes the copy Settings › Import would make, in the Project that owns the
folder, and opens it at the same message. The original stays as it is. From then on search finds the
copy instead. The footer says when something is in the way:

- The folder is gone: choose another one to continue in.
- The chat already has a copy in Nodex: open it.
- No Claude Code profile that is on in Nodex uses the original's home: open Agent settings to turn
  one on. Reading needs no profile, so this also holds before Claude Code is set up in Nodex.
- Claude Code deleted the original: the chat can be read but not continued. Opening it looks for the
  file again, so this is true at that moment.
