ALTER TABLE inbox_entries ADD COLUMN require_confirmation INTEGER NOT NULL DEFAULT 0 CHECK (require_confirmation IN (0,1));
