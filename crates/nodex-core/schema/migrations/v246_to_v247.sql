CREATE TABLE picture_texts (
  picture_id INTEGER PRIMARY KEY AUTOINCREMENT,
  content_hash TEXT NOT NULL UNIQUE REFERENCES managed_blobs(content_hash) ON DELETE CASCADE,
  queued_at TEXT NOT NULL CHECK (length(queued_at) > 0),
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'read', 'unreadable')),
  text TEXT NOT NULL DEFAULT '',
  analyzer_version INTEGER CHECK (analyzer_version > 0),
  CHECK (state = 'read' OR (text = '' AND analyzer_version IS NULL))
) STRICT;
CREATE INDEX picture_texts_waiting ON picture_texts(queued_at DESC, picture_id DESC)
  WHERE state = 'waiting';
CREATE INDEX picture_texts_analyzer ON picture_texts(analyzer_version) WHERE state = 'read';
CREATE VIRTUAL TABLE picture_words USING fts5(
  segments,
  content='',
  contentless_delete=1,
  tokenize="ascii tokenchars '#*'",
  prefix='2 3 4'
);
CREATE TABLE picture_dictionary (
  term TEXT PRIMARY KEY,
  unit_count INTEGER NOT NULL CHECK(unit_count > 0)
) WITHOUT ROWID, STRICT;
CREATE TABLE picture_dictionary_units (
  unit_rowid INTEGER PRIMARY KEY REFERENCES picture_texts(picture_id) ON DELETE CASCADE,
  terms TEXT NOT NULL CHECK(json_valid(terms))
) STRICT;
CREATE TRIGGER picture_dictionary_units_ad AFTER DELETE ON picture_dictionary_units BEGIN
  DELETE FROM picture_dictionary
    WHERE term IN (SELECT value FROM json_each(OLD.terms)) AND unit_count = 1;
  UPDATE picture_dictionary SET unit_count = unit_count - 1
    WHERE term IN (SELECT value FROM json_each(OLD.terms));
END;
CREATE TRIGGER picture_words_ad AFTER DELETE ON picture_texts BEGIN
  DELETE FROM picture_words WHERE rowid = OLD.picture_id;
END;
CREATE TRIGGER file_versions_queue_picture AFTER INSERT ON file_versions
WHEN NEW.mime_type LIKE 'image/%' BEGIN
  INSERT INTO picture_texts(content_hash, queued_at) SELECT NEW.blob_hash, NEW.occurred_at
    WHERE NOT EXISTS (SELECT 1 FROM picture_texts WHERE content_hash = NEW.blob_hash);
END;
-- Pictures the Library already keeps wait to be read, the newest first.
INSERT INTO picture_texts(content_hash, queued_at)
  SELECT blob_hash, max(occurred_at) FROM file_versions WHERE mime_type LIKE 'image/%'
  GROUP BY blob_hash ORDER BY max(occurred_at);
