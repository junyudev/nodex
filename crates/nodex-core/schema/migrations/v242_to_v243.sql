-- A chat that is unread only to lead to a side chat has nothing new in its own conversation.
ALTER TABLE member_session_unread ADD COLUMN from_side_chat INTEGER NOT NULL DEFAULT 0 CHECK(from_side_chat IN (0,1));
