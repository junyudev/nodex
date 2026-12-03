# Notes import readers

`detect` opens a local source and chooses a reader. `outline` describes its Pages,
Databases, Files and notices without allocating identities. `plan` reads the
same source with the person's choices. Core reopens the source with `open_source`
and streams each File's bytes through `PlanFile::open`, which also reaches files
stored inside another file, such as an Evernote resource or an image embedded in
a drawing.

The first non-File item in a plan is the root Page, parented by the chosen destination. Every
File precedes its first use, including Files shown in the root Page body.

## Notion and Evernote

- A ZIP lists its contents as a source tree. Top-level Notion Part archives
  share the outer archive's root. Entry streams check the advertised length,
  and temporary storage for expanded parts is bounded.
- Notion uses the HTML version of a Page when available. Markdown & CSV
  exports supply values and titles but may omit Property types, option colors
  and View configuration. The reader infers types from unambiguous values or
  conventional field names. It retains other values as text.
- An Evernote `.enex` file represents one notebook. The source wrapper exposes
  decoded resources at `<notebook>.enex.resources/<md5>/<file-name>`. It writes
  each resource once to a bounded anonymous temporary file and serves streams
  over that file. Reopening the source rebuilds the same virtual paths from
  the original export.

The Notion and Evernote fixtures exercise default and alternate container modes and check
that each Page body survives an exact Nodex Markdown round trip. Update the snapshots with
`UPDATE_IMPORT_FIXTURES=1 cargo test -p nodex-import`.

## Obsidian and Markdown

Run `cargo test -p nodex-import --test markdown_import` from the repository root to check the vault and Markdown fixtures. Set `UPDATE_IMPORT_FIXTURES=1` for that command to rewrite their golden JSON with `SequentialIds`. Review the snapshot diff and rerun without the variable. The tests also compare every fixture Page body against the exact Markdown codec, omitting Block IDs from that comparison because exact text leaves them out.

- A matching folder note supplies its folder Page's body. If the folder becomes a Database, its direct notes become rows. A folder with a folder note or subfolders keeps its Page. The Page shows the folder note and holds the Database first, then the subfolders. For a folder with neither, the Database takes the folder's place. Unreferenced Files go to the nearest ancestor folder Page.
- Excalidraw images can come from vault attachments or from data embedded in a drawing. Use `PlanFile::open` to reopen either kind from the source. JSON Canvas file paths are read from the vault root. Text cards can link to a Page or anchored Block, and Files shown only as text cards remain accessible in the Page Files section.
- Datetimes with offsets become Datetime values. Local date-times without an offset stay text with a notice because the source supplies no time zone.
