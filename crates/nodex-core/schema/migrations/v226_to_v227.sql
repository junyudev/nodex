CREATE TABLE library_imports (
  import_id TEXT PRIMARY KEY,
  library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('obsidian', 'markdown', 'notion', 'evernote')),
  source_path TEXT NOT NULL,
  source_name TEXT NOT NULL,
  destination_kind TEXT NOT NULL CHECK (destination_kind IN ('library', 'page')),
  destination_page_id TEXT,
  options_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('planning', 'running', 'completed', 'canceled', 'failed')),
  revision INTEGER NOT NULL DEFAULT 1,
  next_ordinal INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  pages INTEGER NOT NULL DEFAULT 0,
  databases INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0,
  notices_json TEXT NOT NULL DEFAULT '[]',
  root_page_id TEXT,
  error TEXT,
  actor_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  CHECK ((destination_kind = 'page') = (destination_page_id IS NOT NULL))
) STRICT;

CREATE INDEX library_imports_recent ON library_imports(library_id, created_at DESC, import_id DESC);
CREATE INDEX library_imports_previous ON library_imports(library_id, source_path, source_kind, created_at DESC, import_id DESC);
CREATE INDEX library_imports_work ON library_imports(library_id, created_at, import_id)
  WHERE state IN ('planning', 'running');

CREATE TABLE library_import_items (
  import_id TEXT NOT NULL REFERENCES library_imports(import_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('file', 'page', 'database', 'canvas', 'file_entry', 'relations', 'database_configuration')),
  payload_json TEXT,
  created_id TEXT,
  dependency_key TEXT,
  parent_page_id TEXT,
  attempted_revision INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
  error TEXT,
  source_path TEXT NOT NULL,
  source_id TEXT,
  source_created_at TEXT,
  source_updated_at TEXT,
  PRIMARY KEY (import_id, ordinal),
  CHECK ((state = 'done') = (payload_json IS NULL)),
  CHECK ((state = 'failed') = (error IS NOT NULL))
) WITHOUT ROWID, STRICT;

CREATE INDEX library_import_items_by_state ON library_import_items(import_id, state, ordinal);
CREATE INDEX library_import_items_by_parent ON library_import_items(import_id, parent_page_id, ordinal)
  WHERE state = 'done' AND parent_page_id IS NOT NULL;
CREATE UNIQUE INDEX library_import_items_by_dependency ON library_import_items(import_id, dependency_key)
  WHERE dependency_key IS NOT NULL;
