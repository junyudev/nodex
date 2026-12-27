ALTER TABLE member_session_snoozes ALTER COLUMN snoozed_until SET NOT NULL;
ALTER TABLE inbox_deferrals ALTER COLUMN until_at SET NOT NULL;
