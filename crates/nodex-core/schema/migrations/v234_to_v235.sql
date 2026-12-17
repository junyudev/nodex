-- A chat can hold several heartbeats, so the Session no longer identifies one.
DROP INDEX idx_automations_active_heartbeat;
CREATE INDEX idx_automations_heartbeat_session
           ON automations(target_session_id)
           WHERE kind = 'heartbeat' AND target_session_id IS NOT NULL;
