ALTER TABLE inbox_entries ADD COLUMN suggest_on_request INTEGER NOT NULL DEFAULT 0 CHECK (suggest_on_request IN (0,1));
