-- An Automation can keep one Page up to date. Each run freezes that Page when it is admitted, so an
-- edited Automation never changes what an earlier run maintained or reported on.
ALTER TABLE automations ADD COLUMN maintained_page_id TEXT;
ALTER TABLE automation_execution_runs ADD COLUMN maintained_page_id TEXT REFERENCES pages(block_id) ON DELETE SET NULL;
