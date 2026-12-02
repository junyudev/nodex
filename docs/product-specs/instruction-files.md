# Instruction files

Customize → Instructions lists native instruction files for the Agent instances in this Profile.
Each Agent's definition declares the files it reads in its own home and in Project folders.
Personal files appear in Agent settings order. A Project adds files from each of its local source
folders, in source order. Opening Customize without a Project shows personal files. When Agents
share a file, the list shows the file once with its readers.

- Codex uses its effective account home and the Project's source folders. A nonempty
  `AGENTS.override.md` takes precedence over `AGENTS.md` for Codex in the same location. A Codex
  API-key connection has its own home. If the selected Codex account links its instructions to a
  shared home, Nodex uses the shared file.
- Claude Code uses `CLAUDE.md` in the profile's configuration directory, plus the Project's
  `CLAUDE.md`, `.claude/CLAUDE.md`, and `CLAUDE.local.md`. A Project with none of these gives
  Claude Code its `AGENTS.md` and `.claude/AGENTS.md` instead, and the missing `CLAUDE.md` says
  which file is read in its place. Existing Markdown rules in the profile and Project rule
  directories appear too. Managed Claude Code runs with filesystem settings disabled.
- Antigravity uses `AGENTS.md` and `GEMINI.md` in its Gemini home and Project folders, including
  existing rule files in their standard Antigravity directories. A private profile can share
  personal instruction files through its launcher's links.
- Local OpenCode profiles use `AGENTS.md` in their own configuration directory and in Project
  folders. Where it is absent and Claude compatibility is on, an existing `CLAUDE.md` beside it,
  or `.claude/CLAUDE.md` in the profile's own home, is read in its place.

Agents follow links, and so does the list: a file that is a link, or lies in a linked folder,
is the file it leads to. It appears once at its real path with each reader and the link that
reader opens, such as `~/.agents/AGENTS.md` linked from `~/.codex/AGENTS.md`, and saving edits
that file while the link stays as it is. A link that leads nowhere lists its destination as a
missing file; a link that loops is reported on the link's own path.

Missing primary files are available for creation. Creating shared Codex instructions makes them
available to the selected account immediately. Saves check the revision read by the editor and
return the current disk document if another edit wins during the save. Files remain on disk in
UTF-8 Markdown. Nodex watches for external changes and limits editing to files of at most 512 KiB.
