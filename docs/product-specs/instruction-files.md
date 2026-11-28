# Instruction files

Customize → Instructions lists native instruction files for the Agent instances in this Profile.
Personal files appear in Agent settings order. A Project adds files from each of its local source
folders, in source order. Opening Customize without a Project shows personal files. When Agents
share a file, the list shows the file once with its readers.

- Codex uses its effective account home and the Project's source folders. A nonempty
  `AGENTS.override.md` takes precedence over `AGENTS.md` for Codex in the same location. A Codex
  API-key connection has its own home. If the selected Codex account links its instructions to a
  shared home, Nodex uses the shared file.
- Claude Code uses `CLAUDE.md` in the profile's configuration directory, plus the Project's
  `CLAUDE.md`, `.claude/CLAUDE.md`, and `CLAUDE.local.md`. Existing Markdown rules in the profile
  and Project rule directories appear too. Managed Claude Code runs with filesystem settings disabled.
- Antigravity uses `AGENTS.md` and `GEMINI.md` in its Gemini home and Project folders, including
  existing rule files in their standard Antigravity directories. A private profile can share
  personal instruction files through its launcher's links.
- Local OpenCode profiles use `AGENTS.md` in their own configuration directory and in Project
  folders. Where the primary file is absent, an existing `CLAUDE.md` can supply instructions if
  Claude compatibility is enabled.

Missing primary files are available for creation. Creating shared Codex instructions makes them
available to the selected account immediately. Saves check the revision read by the editor and
return the current disk document if another edit wins during the save. Files remain on disk in
UTF-8 Markdown. Nodex watches for external changes and limits editing to files of at most 512 KiB.
