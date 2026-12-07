-- ============================================================================
-- Hẹn (hen) - PostgreSQL Triggers, Functions & Helper Views
-- File: backend/migrations/003_functions_and_views.sql
-- ============================================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON conversations;
CREATE TRIGGER trg_conversations_updated_at
    BEFORE UPDATE ON conversations
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_call_participants_updated_at ON call_participants;
CREATE TRIGGER trg_call_participants_updated_at
    BEFORE UPDATE ON call_participants
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION sync_conversation_last_message()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE conversations
       SET last_message_id = GREATEST(COALESCE(last_message_id, 0), NEW.id),
           last_message_at = GREATEST(COALESCE(last_message_at, NEW.created_at), NEW.created_at),
           updated_at      = NOW()
     WHERE id = NEW.conversation_id;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_sync_conversation ON messages;
CREATE TRIGGER trg_messages_sync_conversation
    AFTER INSERT ON messages
    FOR EACH ROW
    EXECUTE FUNCTION sync_conversation_last_message();

CREATE OR REPLACE VIEW v_conversation_unread_counts AS
SELECT
    cm.conversation_id,
    cm.user_id,
    cm.last_read_message_id,
    COUNT(m.id)::INTEGER AS unread_count
FROM conversation_members cm
LEFT JOIN messages m
       ON m.conversation_id = cm.conversation_id
      AND m.id > cm.last_read_message_id
      AND m.sender_id <> cm.user_id
WHERE cm.removed_at IS NULL
GROUP BY cm.conversation_id, cm.user_id, cm.last_read_message_id;

CREATE OR REPLACE VIEW v_active_sessions AS
SELECT
    s.id AS session_id,
    s.user_id,
    u.username,
    u.display_name,
    s.expires_at,
    s.last_seen_at,
    s.created_at
FROM user_sessions s
JOIN users u ON u.id = s.user_id
WHERE s.revoked_at IS NULL
  AND s.expires_at > NOW()
  AND u.is_active = TRUE;
