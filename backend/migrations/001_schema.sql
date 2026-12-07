-- ============================================================================
-- Hẹn (hen) - PostgreSQL Schema Definition
-- File: backend/migrations/001_schema.sql
-- Dialect: PostgreSQL 13+ / 16+ (sử dụng gen_random_uuid() tích hợp sẵn)
-- ============================================================================

-- 1. Bảng theo dõi các file SQL migration đã chạy
CREATE TABLE IF NOT EXISTS schema_migrations (
    version      TEXT PRIMARY KEY,
    description  TEXT NOT NULL,
    applied_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Hồ sơ người dùng (ánh xạ theo Firebase UID)
CREATE TABLE IF NOT EXISTS users (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    firebase_uid   TEXT NOT NULL UNIQUE,
    auth_provider  TEXT NOT NULL CHECK (auth_provider IN ('google', 'facebook', 'dev')),
    username       TEXT UNIQUE,
    display_name   TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 80),
    avatar_url     TEXT,
    email          TEXT,
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT users_username_format_chk CHECK (
        username IS NULL OR username ~ '^[a-z0-9_]{3,30}$'
    )
);

-- 3. Mã mời dùng một lần cho tài khoản đăng ký mới
CREATE TABLE IF NOT EXISTS invite_codes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code        TEXT NOT NULL UNIQUE CHECK (char_length(trim(code)) BETWEEN 6 AND 64),
    note        TEXT,
    created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    used_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    used_at     TIMESTAMPTZ,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT invite_codes_single_use_chk CHECK (
        (used_by IS NULL AND used_at IS NULL)
        OR
        (used_by IS NOT NULL AND used_at IS NOT NULL)
    )
);

-- 4. Phiên đăng nhập web có thể thu hồi (cookie HttpOnly chứa token thô, DB lưu HMAC-SHA256)
CREATE TABLE IF NOT EXISTS user_sessions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE,
    user_agent    TEXT,
    ip_address    INET,
    expires_at    TIMESTAMPTZ NOT NULL,
    revoked_at    TIMESTAMPTZ,
    last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Hội thoại (1-1 hoặc nhóm)
CREATE TABLE IF NOT EXISTS conversations (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind             TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
    title            TEXT,
    direct_key       TEXT UNIQUE,
    owner_id         UUID REFERENCES users(id) ON DELETE SET NULL,
    last_message_id  BIGINT,
    last_message_at  TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT conversations_kind_rules_chk CHECK (
        (kind = 'direct' AND direct_key IS NOT NULL AND owner_id IS NULL)
        OR
        (kind = 'group' AND direct_key IS NULL AND owner_id IS NOT NULL AND title IS NOT NULL AND char_length(trim(title)) BETWEEN 1 AND 100)
    )
);

-- 6. Thành viên hội thoại và mốc đọc (last_read_message_id)
CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id       UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role                  TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
    last_read_message_id  BIGINT NOT NULL DEFAULT 0,
    joined_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    removed_at            TIMESTAMPTZ,
    removed_by            UUID REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (conversation_id, user_id)
);

-- 7. Kho metadata ảnh (tệp nhị phân lưu ở kho riêng ngoài webroot)
CREATE TABLE IF NOT EXISTS media_objects (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    uploader_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    storage_key      TEXT NOT NULL UNIQUE,
    mime_type        TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size        INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 5242880),
    sha256           TEXT NOT NULL,
    width            INTEGER,
    height           INTEGER,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Tin nhắn (id BIGSERIAL để phân trang & đồng bộ lại theo thứ tự tuyệt đối)
CREATE TABLE IF NOT EXISTS messages (
    id                 BIGSERIAL PRIMARY KEY,
    conversation_id    UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_message_id  UUID NOT NULL,
    kind               TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'image', 'system')),
    body               TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 4000),
    media_id           UUID REFERENCES media_objects(id) ON DELETE SET NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT messages_idempotency_uniq UNIQUE (conversation_id, sender_id, client_message_id),
    CONSTRAINT messages_payload_chk CHECK (
        (kind = 'text' AND char_length(trim(body)) > 0 AND media_id IS NULL)
        OR
        (kind = 'image' AND media_id IS NOT NULL)
        OR
        (kind = 'system' AND char_length(trim(body)) > 0)
    )
);

-- 9. Cuộc gọi thoại / video (LiveKit)
CREATE TABLE IF NOT EXISTS calls (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id   UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    initiated_by      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    livekit_room      TEXT NOT NULL,
    call_type         TEXT NOT NULL DEFAULT 'video' CHECK (call_type IN ('audio', 'video')),
    status            TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing', 'active', 'ended', 'missed', 'declined')),
    max_participants  SMALLINT NOT NULL DEFAULT 6 CHECK (max_participants BETWEEN 2 AND 6),
    ring_expires_at   TIMESTAMPTZ NOT NULL,
    started_at        TIMESTAMPTZ,
    ended_at          TIMESTAMPTZ,
    end_reason        TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Trạng thái từng người trong cuộc gọi
CREATE TABLE IF NOT EXISTS call_participants (
    call_id     UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state       TEXT NOT NULL DEFAULT 'invited' CHECK (state IN ('invited', 'joined', 'declined', 'left', 'kicked', 'missed')),
    joined_at   TIMESTAMPTZ,
    left_at     TIMESTAMPTZ,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (call_id, user_id)
);
