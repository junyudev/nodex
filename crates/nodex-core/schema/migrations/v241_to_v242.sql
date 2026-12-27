-- A snooze without a return time lasts until someone wakes it.
ALTER TABLE member_session_snoozes ALTER COLUMN snoozed_until DROP NOT NULL;
ALTER TABLE inbox_deferrals ALTER COLUMN until_at DROP NOT NULL;
