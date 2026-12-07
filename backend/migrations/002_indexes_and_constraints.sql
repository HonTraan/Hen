-- ============================================================================
-- Hẹn (hen) - PostgreSQL Indexes & Partial Constraints
-- File: backend/migrations/002_indexes_and_constraints.sql
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_users_username_lower
    ON users (lower(username))
    WHERE username IS NOT NULL AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_users_display_name_lower
    ON users (lower(display_name))
    WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_user_sessions_active
    ON user_sessions (user_id, expires_at)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invite_codes_available
    ON invite_codes (code, expires_at)
    WHERE used_by IS NULL;

CREATE INDEX IF NOT EXISTS idx_conversation_members_active_user
    ON conversation_members (user_id, conversation_id)
    WHERE removed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_conversation_members_active_conv
    ON conversation_members (conversation_id)
    WHERE removed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_last_message_at
    ON conversations (last_message_at DESC NULLS LAST, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_conv_id_desc
    ON messages (conversation_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_unread_lookup
    ON messages (conversation_id, id, sender_id);

CREATE INDEX IF NOT EXISTS idx_media_objects_conversation
    ON media_objects (conversation_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_calls_one_live_per_conversation
    ON calls (conversation_id)
    WHERE status IN ('ringing', 'active');

CREATE INDEX IF NOT EXISTS idx_calls_ringing_expiry
    ON calls (ring_expires_at)
    WHERE status = 'ringing';

CREATE INDEX IF NOT EXISTS idx_call_participants_joined
    ON call_participants (call_id)
    WHERE state = 'joined';

CREATE INDEX IF NOT EXISTS idx_call_participants_user_active
    ON call_participants (user_id, state)
    WHERE state IN ('invited', 'joined');
