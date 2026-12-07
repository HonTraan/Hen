import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../auth/authInviteService.js';
import type { DbAdapter } from '../db/types.js';
import type { SseHub } from '../realtime/sseHub.js';

export interface MemberSummary {
  id: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  role: 'owner' | 'member';
  lastReadMessageId: number;
}

export interface ConversationDto {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  ownerId: string | null;
  lastMessageId: number;
  lastMessageAt: string | null;
  unreadCount: number;
  lastReadMessageId: number;
  lastMessage: {
    id: number;
    kind: string;
    body: string;
    senderId: string;
    senderDisplayName: string;
    createdAt: string;
  } | null;
  members: MemberSummary[];
  activeCall: {
    id: string;
    callType: 'audio' | 'video';
    status: string;
    initiatedBy: string;
    joinedCount: number;
    maxParticipants: number;
  } | null;
}

export class ConversationService {
  private onMemberRemovedHook: ((conversationId: string, userId: string) => Promise<void>) | null = null;

  constructor(
    private readonly db: DbAdapter,
    private readonly sseHub: SseHub,
  ) {}

  setMemberRemovedHook(hook: (conversationId: string, userId: string) => Promise<void>): void {
    this.onMemberRemovedHook = hook;
  }

  async requireActiveMember(conversationId: string, userId: string): Promise<{ role: 'owner' | 'member' }> {
    const res = await this.db.query<{ role: 'owner' | 'member' }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) role
          FROM conversation_members
          WHERE conversation_id = $1
          AND user_id = $2
          AND removed_at IS NULL`
        : `SELECT role
         FROM conversation_members
        WHERE conversation_id = $1
          AND user_id = $2
          AND removed_at IS NULL
        LIMIT 1`),
      [conversationId, userId],
    );
    if (res.rows.length === 0) {
      throw new AppError(403, 'NOT_A_MEMBER', 'Bạn không phải thành viên của hội thoại này.');
    }
    return res.rows[0];
  }

  async getActiveMemberIds(conversationId: string): Promise<string[]> {
    const res = await this.db.query<{ user_id: string }>(
      `SELECT user_id
         FROM conversation_members
        WHERE conversation_id = $1
          AND removed_at IS NULL`,
      [conversationId],
    );
    return res.rows.map((r) => r.user_id);
  }

  async listConversations(userId: string): Promise<ConversationDto[]> {
    const convRes = await this.db.query<{
      id: string;
      kind: 'direct' | 'group';
      title: string | null;
      owner_id: string | null;
      last_message_id: string | number | null;
      last_message_at: string | Date | null;
      last_read_message_id: string | number;
      unread_count: number;
      lm_id: string | number | null;
      lm_kind: string | null;
      lm_body: string | null;
      lm_sender_id: string | null;
      lm_sender_name: string | null;
      lm_created_at: string | Date | null;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT
          c.id, c.kind, c.title, c.owner_id, c.last_message_id, c.last_message_at,
          cm.last_read_message_id,
          COALESCE(v.unread_count, 0) AS unread_count,
          lm.id AS lm_id, lm.kind AS lm_kind, lm.body AS lm_body,
          lm.sender_id AS lm_sender_id, lmu.display_name AS lm_sender_name, lm.created_at AS lm_created_at
          FROM conversation_members cm
          JOIN conversations c ON c.id = cm.conversation_id
          LEFT JOIN v_conversation_unread_counts v
          ON v.conversation_id = cm.conversation_id AND v.user_id = cm.user_id
          LEFT JOIN messages lm ON lm.id = c.last_message_id
          LEFT JOIN users lmu ON lmu.id = lm.sender_id
          WHERE cm.user_id = $1
          AND cm.removed_at IS NULL
          ORDER BY c.last_message_at DESC, c.created_at DESC`
        : `SELECT
         c.id, c.kind, c.title, c.owner_id, c.last_message_id, c.last_message_at,
         cm.last_read_message_id,
         COALESCE(v.unread_count, 0) AS unread_count,
         lm.id AS lm_id, lm.kind AS lm_kind, lm.body AS lm_body,
         lm.sender_id AS lm_sender_id, lmu.display_name AS lm_sender_name, lm.created_at AS lm_created_at
       FROM conversation_members cm
       JOIN conversations c ON c.id = cm.conversation_id
       LEFT JOIN v_conversation_unread_counts v
              ON v.conversation_id = cm.conversation_id AND v.user_id = cm.user_id
       LEFT JOIN messages lm ON lm.id = c.last_message_id
       LEFT JOIN users lmu ON lmu.id = lm.sender_id
       WHERE cm.user_id = $1
         AND cm.removed_at IS NULL
       ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC`),
      [userId],
    );

    if (convRes.rows.length === 0) return [];
    const convIds = convRes.rows.map((r) => r.id);

    const membersRes = await this.db.query<{
      conversation_id: string;
      user_id: string;
      username: string | null;
      display_name: string;
      avatar_url: string | null;
      role: 'owner' | 'member';
      last_read_message_id: string | number;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT cm.conversation_id, u.id AS user_id, u.username, u.display_name, u.avatar_url, cm.role, cm.last_read_message_id
          FROM conversation_members cm
          JOIN users u ON u.id = cm.user_id
          WHERE cm.conversation_id IN (SELECT CONVERT(uniqueidentifier, [value]) FROM OPENJSON($1))
          AND cm.removed_at IS NULL
          ORDER BY cm.role DESC, u.display_name ASC`
        : `SELECT cm.conversation_id, u.id AS user_id, u.username, u.display_name, u.avatar_url, cm.role, cm.last_read_message_id
         FROM conversation_members cm
         JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id = ANY($1::uuid[])
          AND cm.removed_at IS NULL
        ORDER BY cm.role DESC, u.display_name ASC`),
      [convIds],
    );

    const callsRes = await this.db.query<{
      id: string;
      conversation_id: string;
      call_type: 'audio' | 'video';
      status: string;
      initiated_by: string;
      max_participants: number;
      joined_count: string | number;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT
          ca.id, ca.conversation_id, ca.call_type, ca.status, ca.initiated_by, ca.max_participants,
          (
          SELECT COUNT(*)
          FROM call_participants cp
          WHERE cp.call_id = ca.id AND cp.state = 'joined'
          ) AS joined_count
          FROM calls ca
          WHERE ca.conversation_id IN (SELECT CONVERT(uniqueidentifier, [value]) FROM OPENJSON($1))
          AND ca.status IN ('ringing', 'active')`
        : `SELECT
         ca.id, ca.conversation_id, ca.call_type, ca.status, ca.initiated_by, ca.max_participants,
         (
           SELECT COUNT(*)::INTEGER
             FROM call_participants cp
            WHERE cp.call_id = ca.id AND cp.state = 'joined'
         ) AS joined_count
       FROM calls ca
       WHERE ca.conversation_id = ANY($1::uuid[])
         AND ca.status IN ('ringing', 'active')`),
      [convIds],
    );

    const membersByConv = new Map<string, MemberSummary[]>();
    for (const m of membersRes.rows) {
      const list = membersByConv.get(m.conversation_id) ?? [];
      list.push({
        id: m.user_id,
        username: m.username,
        displayName: m.display_name,
        avatarUrl: m.avatar_url,
        role: m.role,
        lastReadMessageId: Number(m.last_read_message_id),
      });
      membersByConv.set(m.conversation_id, list);
    }

    const callByConv = new Map<string, ConversationDto['activeCall']>();
    for (const c of callsRes.rows) {
      callByConv.set(c.conversation_id, {
        id: c.id,
        callType: c.call_type,
        status: c.status,
        initiatedBy: c.initiated_by,
        joinedCount: Number(c.joined_count),
        maxParticipants: Number(c.max_participants),
      });
    }

    return convRes.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      ownerId: r.owner_id,
      lastMessageId: Number(r.last_message_id ?? 0),
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
      unreadCount: Number(r.unread_count ?? 0),
      lastReadMessageId: Number(r.last_read_message_id ?? 0),
      lastMessage: r.lm_id
        ? {
            id: Number(r.lm_id),
            kind: r.lm_kind ?? 'text',
            body: r.lm_body ?? '',
            senderId: r.lm_sender_id ?? '',
            senderDisplayName: r.lm_sender_name ?? '',
            createdAt: new Date(r.lm_created_at!).toISOString(),
          }
        : null,
      members: membersByConv.get(r.id) ?? [],
      activeCall: callByConv.get(r.id) ?? null,
    }));
  }

  async createOrGetDirect(userId: string, target: string | { inviteCode: string }): Promise<ConversationDto> {
    const { conversationId, targetUserId, redeemedInvite } = await this.db.withTransaction(async (tx) => {
      let targetUserId: string;
      let redeemedInvite = false;
      if (typeof target === 'string') {
        targetUserId = target;
      } else {
        const { rows: [invite] } = await tx.query<{ id: string; created_by: string | null; used_by: string | null; expired: boolean }>(
          (tx.dialect === 'sqlserver'
            ? `SELECT id, created_by, used_by, CAST(CASE WHEN expires_at <= SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) AS expired FROM invite_codes WITH (UPDLOCK, HOLDLOCK) WHERE code = $1`
            : 'SELECT id, created_by, used_by, expires_at <= NOW() AS expired FROM invite_codes WHERE code = $1 FOR UPDATE'),
          [target.inviteCode],
        );
        if (!invite?.created_by) throw new AppError(404, 'INVITE_INVALID', 'Mã mời thêm bạn không hợp lệ.');
        if (invite.used_by && invite.used_by !== userId) throw new AppError(409, 'INVITE_USED', 'Mã mời này đã được sử dụng.');
        if (!invite.used_by && invite.expired) throw new AppError(403, 'INVITE_EXPIRED', 'Mã mời đã hết hạn.');
        targetUserId = invite.created_by;
        if (targetUserId === userId) throw new AppError(400, 'INVITE_SELF', 'Bạn không thể dùng mã mời của mình.');
        if (!invite.used_by) {
          await tx.query((tx.dialect === 'sqlserver'
                           ? `UPDATE invite_codes SET used_by = $1, used_at = SYSUTCDATETIME() WHERE id = $2`
                           : 'UPDATE invite_codes SET used_by = $1, used_at = NOW() WHERE id = $2'), [userId, invite.id]);
          redeemedInvite = true;
        }
      }
      if (userId === targetUserId) {
        throw new AppError(400, 'CANNOT_CHAT_SELF', 'Không thể tạo hội thoại riêng với chính mình.');
      }
      const targetCheck = await tx.query((tx.dialect === 'sqlserver'
                                           ? `SELECT id FROM users WHERE id = $1 AND is_active = 1`
                                           : 'SELECT id FROM users WHERE id = $1 AND is_active = TRUE'), [targetUserId]);
      if (!targetCheck.rows.length) throw new AppError(404, 'USER_NOT_FOUND', 'Không tìm thấy người dùng.');
      const directKey = [userId, targetUserId].sort().join(':');
      const inserted = await tx.query<{ id: string }>(
        (tx.dialect === 'sqlserver'
          ? `INSERT INTO conversations (kind, direct_key) OUTPUT inserted.id
            SELECT 'direct', $1 WHERE NOT EXISTS (
            SELECT 1 FROM conversations WITH (UPDLOCK, HOLDLOCK) WHERE direct_key = $1
            )`
          : `INSERT INTO conversations (kind, direct_key)
         VALUES ('direct', $1)
         ON CONFLICT (direct_key) DO NOTHING
         RETURNING id`),
        [directKey],
      );

      let convId = inserted.rows[0]?.id;
      if (!convId) {
        const existing = await tx.query<{ id: string }>(
          (tx.dialect === 'sqlserver'
            ? `SELECT TOP (1) id FROM conversations WHERE direct_key = $1`
            : 'SELECT id FROM conversations WHERE direct_key = $1 LIMIT 1'),
          [directKey],
        );
        convId = existing.rows[0].id;
      }

      await tx.query(
        (tx.dialect === 'sqlserver'
          ? `MERGE conversation_members WITH (HOLDLOCK) AS dst
            USING (VALUES (CONVERT(uniqueidentifier, $1), CONVERT(uniqueidentifier, $2)),
            (CONVERT(uniqueidentifier, $1), CONVERT(uniqueidentifier, $3))) AS src(conversation_id, user_id)
            ON dst.conversation_id = src.conversation_id AND dst.user_id = src.user_id
            WHEN MATCHED THEN UPDATE SET removed_at = NULL, removed_by = NULL
            WHEN NOT MATCHED THEN INSERT (conversation_id, user_id, role) VALUES (src.conversation_id, src.user_id, 'member');`
          : `INSERT INTO conversation_members (conversation_id, user_id, role)
         VALUES ($1, $2, 'member'), ($1, $3, 'member')
         ON CONFLICT (conversation_id, user_id) DO UPDATE
           SET removed_at = NULL, removed_by = NULL`),
        [convId, userId, targetUserId],
      );
      return { conversationId: convId, targetUserId, redeemedInvite };
    });

    await this.sseHub.emitToUsers([userId, targetUserId], 'conversation.updated', { conversationId });
    if (redeemedInvite) {
      const { rows: [actor] } = await this.db.query<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [userId]);
      await this.sseHub.emitToUsers([targetUserId], 'friend.added', { conversationId, actorName: actor.display_name });
    }
    const list = await this.listConversations(userId);
    const found = list.find((c) => c.id === conversationId);
    if (!found) throw new AppError(500, 'CONV_LOAD_FAILED', 'Không tải được hội thoại vừa tạo.');
    return found;
  }

  async createGroup(ownerId: string, title: string, memberIds: string[]): Promise<ConversationDto> {
    const cleanTitle = title.trim();
    if (cleanTitle.length < 1 || cleanTitle.length > 100) {
      throw new AppError(400, 'INVALID_GROUP_TITLE', 'Tên nhóm phải từ 1 đến 100 ký tự.');
    }

    const uniqueMembers = [...new Set(memberIds.filter((id) => id && id !== ownerId))];
    if (uniqueMembers.length > 0) {
      const check = await this.db.query<{ id: string }>(
        (this.db.dialect === 'sqlserver'
          ? `SELECT id FROM users WHERE id IN (SELECT CONVERT(uniqueidentifier, [value]) FROM OPENJSON($1)) AND is_active = 1`
          : 'SELECT id FROM users WHERE id = ANY($1::uuid[]) AND is_active = TRUE'),
        [uniqueMembers],
      );
      if (check.rows.length !== uniqueMembers.length) {
        throw new AppError(400, 'INVALID_MEMBERS', 'Có thành viên không tồn tại hoặc chưa kích hoạt.');
      }
    }

    const conversationId = await this.db.withTransaction(async (tx) => {
      const convRes = await tx.query<{ id: string }>(
        (tx.dialect === 'sqlserver'
          ? `INSERT INTO conversations (kind, title, owner_id)
            OUTPUT inserted.id
            VALUES ('group', $1, $2)`
          : `INSERT INTO conversations (kind, title, owner_id)
         VALUES ('group', $1, $2)
         RETURNING id`),
        [cleanTitle, ownerId],
      );
      const convId = convRes.rows[0].id;

      await tx.query(
        `INSERT INTO conversation_members (conversation_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [convId, ownerId],
      );

      for (const mId of uniqueMembers) {
        await tx.query(
          `INSERT INTO conversation_members (conversation_id, user_id, role)
           VALUES ($1, $2, 'member')`,
          [convId, mId],
        );
      }
      return convId;
    });

    await this.sseHub.emitToUsers([ownerId, ...uniqueMembers], 'conversation.updated', { conversationId });
    await this.notifyMembersAdded(uniqueMembers, ownerId, conversationId, cleanTitle, uniqueMembers);
    const list = await this.listConversations(ownerId);
    const found = list.find((c) => c.id === conversationId);
    if (!found) throw new AppError(500, 'CONV_LOAD_FAILED', 'Không tải được nhóm vừa tạo.');
    return found;
  }

  async createGroupInvite(ownerId: string, conversationId: string): Promise<string> {
    const token = randomBytes(24).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    const result = await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `INSERT INTO group_invites (token_hash, conversation_id, created_by, expires_at) SELECT $1, id, $2, DATEADD(day, 7, SYSUTCDATETIME()) FROM conversations WHERE id = $3 AND kind = 'group' AND owner_id = $2`
        : "INSERT INTO group_invites (token_hash, conversation_id, created_by, expires_at) " +
      "SELECT $1, id, $2, NOW() + INTERVAL '7 days' FROM conversations WHERE id = $3 AND kind = 'group' AND owner_id = $2"),
      [hash, ownerId, conversationId],
    );
    if (!result.rowCount) throw new AppError(403, "OWNER_REQUIRED", "Chỉ chủ nhóm mới có thể tạo link mời.");
    return token;
  }

  async redeemGroupInvite(userId: string, token: string): Promise<string> {
    const hash = createHash("sha256").update(token).digest("hex");
    const { invite, added } = await this.db.withTransaction(async (tx) => {
      const { rows: [invite] } = await tx.query<{ conversation_id: string; created_by: string; used_by: string | null; expired: boolean; title: string; last_message_id: string | null }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT gi.conversation_id, gi.created_by, gi.used_by, CAST(CASE WHEN gi.expires_at <= SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) AS expired, c.title, c.last_message_id FROM group_invites gi WITH (UPDLOCK, HOLDLOCK) JOIN conversations c ON c.id = gi.conversation_id WHERE gi.token_hash = $1 AND c.owner_id = gi.created_by`
          : "SELECT gi.conversation_id, gi.created_by, gi.used_by, gi.expires_at <= NOW() AS expired, c.title, c.last_message_id " +
        "FROM group_invites gi JOIN conversations c ON c.id = gi.conversation_id " +
        "WHERE gi.token_hash = $1 AND c.owner_id = gi.created_by FOR UPDATE OF gi"),
        [hash],
      );
      if (!invite || (invite.used_by && invite.used_by !== userId)) throw new AppError(404, "INVITE_INVALID", "Link mời đã hết lượt hoặc không hợp lệ.");
      const { rows: [membership] } = await tx.query<{ removed_at: string | null }>(
        "SELECT removed_at FROM conversation_members WHERE conversation_id = $1 AND user_id = $2",
        [invite.conversation_id, userId],
      );
      if (membership?.removed_at) throw new AppError(403, "GROUP_REMOVED", "Hãy liên hệ chủ nhóm để được thêm lại.");
      if (membership) return { invite, added: false };
      if (invite.expired) throw new AppError(410, "INVITE_EXPIRED", "Link mời đã hết hạn.");
      const inserted = await tx.query(
        (tx.dialect === 'sqlserver'
          ? `INSERT INTO conversation_members (conversation_id, user_id, last_read_message_id)
            SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM conversation_members WITH (UPDLOCK, HOLDLOCK)
            WHERE conversation_id = $1 AND user_id = $2)`
          : "INSERT INTO conversation_members (conversation_id, user_id, last_read_message_id) VALUES ($1, $2, $3) " +
        "ON CONFLICT (conversation_id, user_id) DO NOTHING"),
        [invite.conversation_id, userId, invite.last_message_id ?? 0],
      );
      if (!inserted.rowCount) throw new AppError(409, "GROUP_CHANGED", "Thành viên nhóm vừa thay đổi. Hãy thử lại.");
      await tx.query("UPDATE group_invites SET used_by = $2 WHERE token_hash = $1", [hash, userId]);
      return { invite, added: true };
    });
    const conversationId = invite.conversation_id;
    if (added) {
      const members = await this.getActiveMemberIds(conversationId);
      await this.sseHub.emitToUsers(members, "conversation.updated", { conversationId });
      await this.notifyMembersAdded(members.filter((id) => id !== userId), invite.created_by, conversationId, invite.title, [userId], "link");
    }
    return conversationId;
  }

  async addGroupMembers(actorId: string, conversationId: string, memberIds: string[]): Promise<string[]> {
    const conv = await this.db.query<{ kind: string; owner_id: string | null; title: string; last_message_id: string | number | null }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) kind, owner_id, title, last_message_id FROM conversations WHERE id = $1`
        : 'SELECT kind, owner_id, title, last_message_id FROM conversations WHERE id = $1 LIMIT 1'),
      [conversationId],
    );
    if (conv.rows.length === 0) throw new AppError(404, 'CONV_NOT_FOUND', 'Không tìm thấy hội thoại.');
    if (conv.rows[0].kind !== 'group') {
      throw new AppError(400, 'NOT_A_GROUP', 'Chỉ có thể thêm thành viên vào hội thoại nhóm.');
    }
    if (conv.rows[0].owner_id !== actorId) {
      throw new AppError(403, 'OWNER_REQUIRED', 'Chỉ chủ nhóm mới có quyền thêm thành viên.');
    }

    const uniqueIds = [...new Set(memberIds.filter((id) => id && id !== actorId))];
    if (uniqueIds.length === 0) return [];

    const validUsers = await this.db.query<{ id: string }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT id FROM users WHERE id IN (SELECT CONVERT(uniqueidentifier, [value]) FROM OPENJSON($1)) AND is_active = 1`
        : 'SELECT id FROM users WHERE id = ANY($1::uuid[]) AND is_active = TRUE'),
      [uniqueIds],
    );
    if (validUsers.rows.length !== uniqueIds.length) {
      throw new AppError(400, 'INVALID_MEMBERS', 'Có người dùng không tồn tại.');
    }

    const latestId = Number(conv.rows[0].last_message_id ?? 0);
    const addedIds = await this.db.withTransaction(async (tx) => {
      const added: string[] = [];
      for (const uid of uniqueIds) {
        const result = await tx.query(
          (tx.dialect === 'sqlserver'
            ? `MERGE conversation_members WITH (HOLDLOCK) AS dst
              USING (VALUES (CONVERT(uniqueidentifier, $1), CONVERT(uniqueidentifier, $2))) AS src(conversation_id, user_id)
              ON dst.conversation_id = src.conversation_id AND dst.user_id = src.user_id
              WHEN MATCHED AND dst.removed_at IS NOT NULL THEN UPDATE SET removed_at = NULL, removed_by = NULL,
              joined_at = SYSUTCDATETIME(), last_read_message_id = CASE WHEN dst.last_read_message_id > $3 THEN dst.last_read_message_id ELSE $3 END
              WHEN NOT MATCHED THEN INSERT (conversation_id, user_id, role, last_read_message_id)
              VALUES (src.conversation_id, src.user_id, 'member', $3)
              OUTPUT inserted.user_id;`
            : `INSERT INTO conversation_members (conversation_id, user_id, role, last_read_message_id)
           VALUES ($1, $2, 'member', $3)
           ON CONFLICT (conversation_id, user_id) DO UPDATE
             SET removed_at = NULL,
                 removed_by = NULL,
                 joined_at = NOW(),
                 last_read_message_id = GREATEST(conversation_members.last_read_message_id, $3)
           WHERE conversation_members.removed_at IS NOT NULL
           RETURNING user_id`),
          [conversationId, uid, latestId],
        );
        if (result.rows.length) added.push(uid);
      }
      return added;
    });

    const activeIds = await this.getActiveMemberIds(conversationId);
    await this.sseHub.emitToUsers(activeIds, 'conversation.updated', { conversationId });
    await this.notifyMembersAdded(activeIds.filter((id) => id !== actorId), actorId, conversationId, conv.rows[0].title, addedIds);
    return addedIds;
  }

  private async notifyMembersAdded(recipients: string[], actorId: string, conversationId: string, title: string, memberIds: string[], source: "direct" | "link" = "direct") {
    if (!recipients.length || !memberIds.length) return;
    const { rows } = await this.db.query<{ id: string; display_name: string }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT id, display_name FROM users WHERE id IN (SELECT CONVERT(uniqueidentifier, [value]) FROM OPENJSON($1))`
        : 'SELECT id, display_name FROM users WHERE id = ANY($1::uuid[])'),
      [[actorId, ...memberIds]],
    );
    await this.sseHub.emitToUsers(recipients, 'member.added', {
      conversationId,
      title,
      source,
      actorName: rows.find((row) => row.id === actorId)?.display_name ?? 'Chủ nhóm',
      members: rows.filter((row) => row.id !== actorId).map((row) => ({ id: row.id, name: row.display_name })),
    });
  }

  async removeGroupMember(actorId: string, conversationId: string, targetUserId: string): Promise<void> {
    const conv = await this.db.query<{ kind: string; owner_id: string | null }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) kind, owner_id FROM conversations WHERE id = $1`
        : 'SELECT kind, owner_id FROM conversations WHERE id = $1 LIMIT 1'),
      [conversationId],
    );
    if (conv.rows.length === 0) throw new AppError(404, 'CONV_NOT_FOUND', 'Không tìm thấy hội thoại.');
    if (conv.rows[0].kind !== 'group') throw new AppError(400, 'NOT_A_GROUP', 'Chỉ áp dụng cho hội thoại nhóm.');
    if (conv.rows[0].owner_id !== actorId) {
      throw new AppError(403, 'OWNER_REQUIRED', 'Chỉ chủ nhóm mới có quyền xóa thành viên.');
    }
    if (targetUserId === actorId) {
      throw new AppError(400, 'CANNOT_REMOVE_OWNER', 'Chủ nhóm không thể tự xóa chính mình.');
    }

    const updated = await this.db.query<{ user_id: string }>(
      (this.db.dialect === 'sqlserver'
        ? `UPDATE conversation_members
          SET removed_at = SYSUTCDATETIME(),
          removed_by = $3
          OUTPUT inserted.user_id
          WHERE conversation_id = $1
          AND user_id = $2
          AND removed_at IS NULL`
        : `UPDATE conversation_members
          SET removed_at = NOW(),
              removed_by = $3
        WHERE conversation_id = $1
          AND user_id = $2
          AND removed_at IS NULL
        RETURNING user_id`),
      [conversationId, targetUserId, actorId],
    );
    if (updated.rows.length === 0) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Người này hiện không ở trong nhóm.');
    }

    if (this.onMemberRemovedHook) {
      await this.onMemberRemovedHook(conversationId, targetUserId);
    }

    await this.sseHub.emitToUsers([targetUserId], 'member.removed', { conversationId });
    const remainingIds = await this.getActiveMemberIds(conversationId);
    await this.sseHub.emitToUsers(remainingIds, 'conversation.updated', { conversationId });
  }
}
