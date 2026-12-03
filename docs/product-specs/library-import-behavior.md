# Library Import Behavior

Status: Active

Last Updated: 2026-11-29

## Promise

A person who keeps notes in another app can move them into the Library in one action and keep
working on them with Agents. Nodex imports an Obsidian vault, a folder of Markdown notes, a Notion
export (HTML or Markdown & CSV) and Evernote notebooks. What arrives is ordinary Nodex content:
Pages, Databases, Library Files and links between them. Nothing is lost silently: whatever does
not come across exactly is reported with the Pages it concerns.

An import is a move, not a sync. Nodex reads the source once and never changes it, writes back to
it or watches it. Someone who wants Agents to read files that stay where they are adds their
folder to a Project instead; Settings says so beside the import sources.

## What an import creates

One import creates one root Page at the chosen destination, either at the top level of the Space
or inside another Page. Everything else descends from that root, so moving it to Trash removes the
whole import, and restoring it brings the whole import back.

A single top-level Notion page becomes the root with its title, body and properties. A single
top-level Notion database or Evernote notebook gives the root its title. The root holds either
the Database or the notes as direct child Pages, according to the choice in review.

For other imports, the root takes the source's folder or archive name. A Notion archive with a
generated export name appears as “Notion.”

The source's structure is kept:

- A folder becomes a Page whose body holds its contents as nested Pages, folders before notes,
  each in name order.
- A note becomes a nested Page titled with its name.
- A folder note (a note named like its folder, beside it or inside it) becomes that folder's Page:
  its text first, then the folder's contents.
- A Notion page becomes a Page and its subpages become nested Pages in the order they appear.
- A Notion database becomes a Database.
- An Evernote notebook becomes a Page holding its notes.
- A drawing becomes a Canvas.

A folder or notebook whose notes share properties can become a Database. Review suggests it and
the person chooses. A folder with its own note or subfolders keeps its Page. The Page shows the
folder note and holds the Database first, followed by the subfolders. For a folder with neither,
the Database takes the folder's place. A Notion database starts as a Database and can become
Pages instead.
In a Database, each note is a row and its properties are typed Properties: checkboxes, numbers,
dates, date-times, links to other rows, single and multiple choices, and text. Tags become the
built-in Tags. A Database tracks work with a Status only when the source has a workflow, such as a
Notion Status Property or a `status` field whose values all name workflow stages. Nodex uses the
source's stage labels when supplied. A Database without a workflow becomes a collection. When an
Obsidian `status` field includes a value outside the workflow vocabulary, Nodex imports it as a
Select Property. Database properties that Nodex has no type for, such as people, links, emails and
phone numbers, become text. Formulas and rollups are copied as exported.

A Page that is not a Database row keeps its source properties (Obsidian frontmatter, Evernote note
attributes, a Notion page's properties) in a table at the top of its body: names in the first
column, values beside them, dates as date mentions and links to other notes as mentions. Keys that
only configure the other app, such as display classes or publishing flags, are left out. A Page
with nothing left to show has no table.

Files come along as Library Files. An image a note shows appears in place, at its width when the
note sets one; another file a note embeds appears as an attachment. A file no note uses is kept
among its folder Page's Files under its path within that folder, so nothing in the source is
dropped. A file larger than 64 MB is not copied and is reported.

## Links

Links between notes become links between the imported Pages, so they keep working after either
side is renamed:

- A link to a note becomes a mention of its Page; a link with its own text keeps that text.
- A link to a heading or a marked paragraph opens that heading or paragraph.
- A note embedded on a line of its own becomes a reference to its Page, which shows the Page in
  place.
- A link resolves the way the source app resolves it: by name, preferring the closest match and
  any aliases the notes declare; Markdown links resolve by their relative paths, and Notion links
  by the page they name.
- A link to a note the source does not have stays as its text and is reported.

Callouts keep their kind as an icon, their title and their contents. Highlights stay highlighted,
comments are left out, footnotes become a list at the end of their Page, and live queries such as
Dataview stay as code and are reported. Code is never rewritten.

## Review

Choosing a source never changes anything. Nodex reads it and shows what an import would create:

- the source's kind and location;
- totals of the Pages, Databases and Files the import creates with the current choices;
- the tree of the source's folders, databases and notebooks with how many Pages and Files each
  holds directly, each with a checkbox to include or leave it out and, where it can become a
  Database, a choice between Pages and Database, showing the Properties a Database would have;
- what will not come across exactly, one line per kind with a count, opening onto examples;
- when the same source was imported before, a note saying so with a way to open that import;
  importing again makes a separate copy;
- the destination, which can be changed to the top level or any Page.

Folders that configure the other app, such as Obsidian's settings and Trash, are never imported.
Its templates folder is listed but left out unless the person includes it. Review opens whole
levels of the tree while it stays about a dozen rows.

## Importing

Import starts the import and turns the review into its progress: what has been created so far out
of the total. The import runs in the background; closing the dialog, leaving Settings or closing
the window does not stop it, and an import interrupted by quitting continues when Nodex starts
again. A window that started an import announces when it finishes, with a way to open the root
Page, unless its import dialog is open.

An item that cannot be imported, such as an unreadable file, is reported with the reason and does
not stop the rest; what depends on it, such as the notes inside a folder that failed, is reported
too. Stop import stops after what is being created at that moment and keeps what was created.
Continue resumes a stopped import, and Try again imports the items that failed.

When the import finishes, its report shows what was created, what could not be imported and what
did not come across exactly, with each example opening its Page. Ask an Agent to tidy up starts a
chat with a draft that names the import's root Page and its report, so an Agent can point links at
the notes they meant, turn live queries into Database views and say what needs the person's
decision.

## Where to start an import

- **Settings > Import**, under Notes & documents: one row per source, each asking for what that
  source exports, and the recent imports with where each stands. Pick an Obsidian vault or
  Markdown folder, a Notion `.zip` export, or an Evernote `.enex` notebook. On macOS the Evernote
  picker also accepts a folder of notebooks. Selecting a recent import opens its progress or report.
- The Library's new menu in the sidebar: Import.
- The command palette: Import notes.
- Dropping a folder, a `.zip` export, an `.enex` notebook or a Markdown note from the desktop onto
  the sidebar's Content, onto the Import page's sources or onto the import dialog. One item is
  imported at a time; anything else is refused with what can be dropped.
- The CLI: `nodex import` previews, starts and follows imports; see [CLI](../CLI.md).

All of them open the same review. Imports read files on this computer, so they are available only
in the personal Space, not in a remote Space.
