SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;

-- shortcut: secondary foreign keys use NO ACTION because SQL Server rejects overlapping
-- cascade paths. Define explicit transactional cleanup before adding account or media deletion.
BEGIN TRY
BEGIN TRANSACTION;
DECLARE @migration_lock int;
EXEC @migration_lock = sys.sp_getapplock
    @Resource = N'hen_schema_migrations', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000;
IF @migration_lock < 0 THROW 50001, 'Could not acquire the Hẹn schema migration lock.', 1;

IF OBJECT_ID(N'dbo.schema_migrations', N'U') IS NULL
CREATE TABLE dbo.schema_migrations (
    version      NVARCHAR(128) PRIMARY KEY,
    description  NVARCHAR(MAX) NOT NULL,
    applied_at   DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);

IF NOT EXISTS (SELECT 1 FROM dbo.schema_migrations WHERE version = N'001')
BEGIN

CREATE TABLE dbo.users (
    id             UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),
    firebase_uid   NVARCHAR(128) COLLATE Latin1_General_100_BIN2 NOT NULL UNIQUE,
    auth_provider  VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (auth_provider IN ('google', 'facebook', 'password', 'dev')),
    username       NVARCHAR(30) COLLATE Latin1_General_100_BIN2,
    display_name   NVARCHAR(160) NOT NULL CHECK (LEN(TRIM(display_name)) BETWEEN 1 AND 80),
    avatar_url     NVARCHAR(MAX),
    email          NVARCHAR(MAX),
    bio            NVARCHAR(400) NOT NULL DEFAULT N'' CHECK (LEN(bio) <= 200),
    is_active      BIT NOT NULL DEFAULT 1,
    created_at     DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    updated_at     DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT users_username_format_chk CHECK (
        username IS NULL OR (DATALENGTH(username) BETWEEN 6 AND 60 AND username COLLATE Latin1_General_100_BIN2 NOT LIKE N'%[^a-z0-9_]%' COLLATE Latin1_General_100_BIN2)
    )
);

CREATE TABLE dbo.invite_codes (
    id          UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),
    code        VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL UNIQUE CHECK (LEN(TRIM(code)) BETWEEN 6 AND 64),
    note        NVARCHAR(MAX),
    created_by  UNIQUEIDENTIFIER REFERENCES dbo.users(id),
    used_by     UNIQUEIDENTIFIER REFERENCES dbo.users(id),
    used_at     DATETIME2(3),
    expires_at  DATETIME2(3) NOT NULL,
    created_at  DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT invite_codes_single_use_chk CHECK (
        (used_by IS NULL AND used_at IS NULL)
        OR
        (used_by IS NOT NULL AND used_at IS NOT NULL)
    )
);

CREATE TABLE dbo.user_sessions (
    id            UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),
    user_id       UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id) ON DELETE CASCADE,
    token_hash    VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL UNIQUE,
    user_agent    NVARCHAR(MAX),
    ip_address    VARCHAR(45),
    expires_at    DATETIME2(3) NOT NULL,
    revoked_at    DATETIME2(3),
    last_seen_at  DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    created_at    DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);

CREATE TABLE dbo.conversations (
    id               UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),
    kind             VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (kind IN ('direct', 'group')),
    title            NVARCHAR(200),
    direct_key       NVARCHAR(80) COLLATE Latin1_General_100_BIN2,
    owner_id         UNIQUEIDENTIFIER REFERENCES dbo.users(id),
    last_message_id  BIGINT,
    last_message_at  DATETIME2(3),
    created_at       DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    updated_at       DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT conversations_kind_rules_chk CHECK (
        (kind = 'direct' AND direct_key IS NOT NULL AND owner_id IS NULL)
        OR
        (kind = 'group' AND direct_key IS NULL AND owner_id IS NOT NULL AND title IS NOT NULL AND LEN(TRIM(title)) BETWEEN 1 AND 100)
    )
);

CREATE TABLE dbo.conversation_members (
    conversation_id       UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.conversations(id) ON DELETE CASCADE,
    user_id               UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    role                  VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
    last_read_message_id  BIGINT NOT NULL DEFAULT 0,
    joined_at             DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    removed_at            DATETIME2(3),
    removed_by            UNIQUEIDENTIFIER REFERENCES dbo.users(id),
    PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE dbo.media_objects (
    id               UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),
    conversation_id  UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.conversations(id) ON DELETE CASCADE,
    uploader_id      UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    storage_key      NVARCHAR(128) COLLATE Latin1_General_100_BIN2 NOT NULL UNIQUE,
    mime_type        VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size        INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 5242880),
    sha256           VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
    width            INTEGER,
    height           INTEGER,
    created_at       DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);

CREATE TABLE dbo.messages (
    id                 BIGINT IDENTITY(1,1) PRIMARY KEY,
    conversation_id    UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.conversations(id) ON DELETE CASCADE,
    sender_id          UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    client_message_id  UNIQUEIDENTIFIER NOT NULL,
    kind               VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'image', 'system')),
    body               NVARCHAR(MAX) NOT NULL DEFAULT '' CHECK (LEN(body) <= 4000),
    media_id           UNIQUEIDENTIFIER REFERENCES dbo.media_objects(id),
    reply_to_id        BIGINT REFERENCES dbo.messages(id),
    created_at         DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT messages_idempotency_uniq UNIQUE (conversation_id, sender_id, client_message_id),
    CONSTRAINT messages_payload_chk CHECK (
        (kind = 'text' AND LEN(TRIM(body)) > 0 AND media_id IS NULL)
        OR
        (kind = 'image' AND media_id IS NOT NULL)
        OR
        (kind = 'system' AND LEN(TRIM(body)) > 0)
    )
);

CREATE TABLE dbo.calls (
    id                UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),
    conversation_id   UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.conversations(id) ON DELETE CASCADE,
    initiated_by      UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    livekit_room      NVARCHAR(MAX) NOT NULL,
    call_type         VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL DEFAULT 'video' CHECK (call_type IN ('audio', 'video')),
    status            VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing', 'active', 'ended', 'missed', 'declined')),
    max_participants  SMALLINT NOT NULL DEFAULT 6 CHECK (max_participants BETWEEN 2 AND 6),
    ring_expires_at   DATETIME2(3) NOT NULL,
    started_at        DATETIME2(3),
    ended_at          DATETIME2(3),
    end_reason        NVARCHAR(MAX),
    created_at        DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);

CREATE TABLE dbo.call_participants (
    call_id     UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.calls(id) ON DELETE CASCADE,
    user_id     UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    state       VARCHAR(16) COLLATE Latin1_General_100_BIN2 NOT NULL DEFAULT 'invited' CHECK (state IN ('invited', 'joined', 'declined', 'left', 'kicked', 'missed')),
    joined_at   DATETIME2(3),
    left_at     DATETIME2(3),
    updated_at  DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    PRIMARY KEY (call_id, user_id)
);

CREATE TABLE dbo.group_invites (
    token_hash VARCHAR(64) COLLATE Latin1_General_100_BIN2 PRIMARY KEY,
    conversation_id UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.conversations(id) ON DELETE CASCADE,
    created_by UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    expires_at DATETIME2(3) NOT NULL,
    used_by UNIQUEIDENTIFIER REFERENCES dbo.users(id)
);

CREATE TABLE dbo.notifications (
    id BIGINT IDENTITY(1,1) PRIMARY KEY,
    user_id UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
    conversation_id UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.conversations(id) ON DELETE CASCADE,
    message NVARCHAR(MAX) NOT NULL,
    created_at DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    read_at DATETIME2(3)
);

CREATE TABLE dbo.message_reactions (
  message_id BIGINT NOT NULL REFERENCES dbo.messages(id) ON DELETE CASCADE,
  user_id UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.users(id),
  emoji NVARCHAR(8) COLLATE Latin1_General_100_BIN2 NOT NULL CHECK (emoji IN (N'👍', N'❤️', N'😂', N'😮', N'😢', N'🙏')),
  PRIMARY KEY (message_id, user_id, emoji)
);

-- SQL Server UNIQUE constraints allow only one NULL. Use filtered indexes
-- for the nullable keys that are unique only after a value is assigned.
CREATE UNIQUE INDEX uniq_users_username ON dbo.users(username) WHERE username IS NOT NULL;
CREATE UNIQUE INDEX uniq_conversations_direct_key ON dbo.conversations(direct_key) WHERE direct_key IS NOT NULL;
CREATE INDEX idx_users_display_name ON dbo.users(display_name) WHERE is_active = 1;
CREATE INDEX idx_user_sessions_active ON dbo.user_sessions(user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX idx_invite_codes_available ON dbo.invite_codes(code, expires_at) WHERE used_by IS NULL;
CREATE INDEX idx_conversation_members_active_user
    ON dbo.conversation_members(user_id, conversation_id) WHERE removed_at IS NULL;
CREATE INDEX idx_conversation_members_active_conv
    ON dbo.conversation_members(conversation_id) WHERE removed_at IS NULL;
CREATE INDEX idx_conversations_last_message_at ON dbo.conversations(last_message_at DESC, updated_at DESC);
CREATE INDEX idx_messages_conv_id_desc ON dbo.messages(conversation_id, id DESC) INCLUDE(sender_id);
CREATE INDEX idx_media_objects_conversation ON dbo.media_objects(conversation_id, created_at DESC);
CREATE INDEX idx_media_objects_uploader ON dbo.media_objects(uploader_id) INCLUDE(byte_size);
CREATE UNIQUE INDEX uniq_calls_one_live_per_conversation
    ON dbo.calls(conversation_id) WHERE status IN ('ringing', 'active');
CREATE INDEX idx_calls_ringing_expiry ON dbo.calls(ring_expires_at) WHERE status = 'ringing';
CREATE INDEX idx_call_participants_joined ON dbo.call_participants(call_id) WHERE state = 'joined';
CREATE INDEX idx_call_participants_user_active
    ON dbo.call_participants(user_id, state) WHERE state IN ('invited', 'joined');
CREATE INDEX idx_notifications_user_id ON dbo.notifications(user_id, id DESC);

EXEC sys.sp_executesql N'
CREATE VIEW dbo.v_conversation_unread_counts AS
SELECT cm.conversation_id, cm.user_id, cm.last_read_message_id, COUNT(m.id) AS unread_count
FROM dbo.conversation_members cm
LEFT JOIN dbo.messages m
       ON m.conversation_id = cm.conversation_id
      AND m.id > cm.last_read_message_id
      AND m.sender_id <> cm.user_id
WHERE cm.removed_at IS NULL
GROUP BY cm.conversation_id, cm.user_id, cm.last_read_message_id;';

EXEC sys.sp_executesql N'
CREATE VIEW dbo.v_active_sessions AS
SELECT s.id AS session_id, s.user_id, u.username, u.display_name, s.expires_at, s.last_seen_at, s.created_at
FROM dbo.user_sessions s
JOIN dbo.users u ON u.id = s.user_id
WHERE s.revoked_at IS NULL AND s.expires_at > SYSUTCDATETIME() AND u.is_active = 1;';

EXEC sys.sp_executesql N'
CREATE TRIGGER dbo.trg_users_updated_at ON dbo.users AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(OBJECT_ID(N''dbo.trg_users_updated_at'')) > 1 RETURN;
    UPDATE u SET updated_at = SYSUTCDATETIME() FROM dbo.users u JOIN inserted i ON i.id = u.id;
END;';

EXEC sys.sp_executesql N'
CREATE TRIGGER dbo.trg_conversations_updated_at ON dbo.conversations AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(OBJECT_ID(N''dbo.trg_conversations_updated_at'')) > 1 RETURN;
    UPDATE c SET updated_at = SYSUTCDATETIME() FROM dbo.conversations c JOIN inserted i ON i.id = c.id;
END;';

EXEC sys.sp_executesql N'
CREATE TRIGGER dbo.trg_call_participants_updated_at ON dbo.call_participants AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(OBJECT_ID(N''dbo.trg_call_participants_updated_at'')) > 1 RETURN;
    UPDATE p SET updated_at = SYSUTCDATETIME()
    FROM dbo.call_participants p
    JOIN inserted i ON i.call_id = p.call_id AND i.user_id = p.user_id;
END;';

EXEC sys.sp_executesql N'
CREATE TRIGGER dbo.trg_messages_sync_conversation ON dbo.messages AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    WITH newest AS (
        SELECT conversation_id, MAX(id) AS max_id, MAX(created_at) AS max_created_at
        FROM inserted GROUP BY conversation_id
    )
    UPDATE c SET
        last_message_id = CASE WHEN c.last_message_id >= n.max_id THEN c.last_message_id ELSE n.max_id END,
        last_message_at = CASE WHEN c.last_message_at >= n.max_created_at THEN c.last_message_at ELSE n.max_created_at END,
        updated_at = SYSUTCDATETIME()
    FROM dbo.conversations c JOIN newest n ON n.conversation_id = c.id;
END;';

INSERT INTO dbo.schema_migrations(version, description) VALUES (N'001', N'Create Hẹn SQL Server schema');
END;

COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
