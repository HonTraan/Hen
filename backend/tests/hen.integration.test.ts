import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { RoomServiceClient } from 'livekit-server-sdk';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { FirebaseTokenVerifier, VerifiedFirebaseIdentity } from '../src/auth/firebaseAuth.js';
import { AppError } from '../src/auth/authInviteService.js';
import { SdkLiveKitGateway, type CallService, type LiveKitGateway } from '../src/calls/callService.js';
import { loadConfig } from '../src/config/env.js';
import { AppMetrics, logger } from '../src/config/logger.js';
import { runMigrations, runSeed } from '../src/db/migrate.js';
import {
  ListMessagesRequestCodec,
  ListMessagesResponseCodec,
  MarkReadRequestCodec,
  MarkReadResponseCodec,
  SendMessageRequestCodec,
  SendMessageResponseCodec,
} from '../src/grpc/chat.pb.js';
import { InMemoryEventAndRateBus } from '../src/redis/bus.js';
import { PgliteDbAdapter } from './helpers/pgliteAdapter.js';
import { SqlServerAdapter } from '../src/db/sqlServer.js';
import type { DbAdapter } from '../src/db/types.js';

class MockFirebaseVerifier implements FirebaseTokenVerifier {
  async verifyIdToken(idToken: string): Promise<VerifiedFirebaseIdentity> {
    if (!idToken.startsWith('tok:')) {
      throw new Error('Token Firebase giả lập không hợp lệ');
    }
    const [, uid, provider = 'google', displayName = 'User', email = 'u@hen.test'] =
      idToken.split(':');
    return {
      firebaseUid: uid,
      provider: provider === 'facebook' || provider === 'password' ? provider : 'google',
      displayName,
      email,
      avatarUrl: null,
    };
  }
}

class SpyLiveKitGateway implements LiveKitGateway {
  public readonly issuedTokens: Array<{ roomName: string; identity: string }> = [];
  public readonly kickedParticipants: Array<{ roomName: string; identity: string }> = [];
  public readonly deletedRooms: string[] = [];

  async createToken(params: { roomName: string; identity: string; name: string }): Promise<string> {
    this.issuedTokens.push({ roomName: params.roomName, identity: params.identity });
    return `lk-jwt:${params.roomName}:${params.identity}`;
  }

  async removeParticipant(roomName: string, identity: string): Promise<void> {
    this.kickedParticipants.push({ roomName, identity });
  }

  async deleteRoom(roomName: string): Promise<void> {
    this.deletedRooms.push(roomName);
  }

  async listOpenRoomNames(roomNames: string[]): Promise<string[]> {
    return roomNames;
  }
}

function frameGrpcWeb(bytes: Uint8Array): Buffer {
  const buf = Buffer.alloc(5 + bytes.length);
  buf[0] = 0x00;
  buf.writeUInt32BE(bytes.length, 1);
  Buffer.from(bytes).copy(buf, 5);
  return buf;
}

function parseGrpcWeb(buf: Buffer): { data: Uint8Array | null; status: number; message: string } {
  let offset = 0;
  let data: Uint8Array | null = null;
  let status = 0;
  let message = '';
  while (offset + 5 <= buf.length) {
    const flag = buf[offset];
    const len = buf.readUInt32BE(1 + offset);
    offset += 5;
    const slice = buf.subarray(offset, offset + len);
    offset += len;
    if (flag === 0x00) data = slice;
    if (flag === 0x80) {
      for (const line of slice.toString('utf8').split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        const k = line.slice(0, idx).trim().toLowerCase();
        const v = line.slice(idx + 1).trim();
        if (k === 'grpc-status') status = Number(v);
        if (k === 'grpc-message') message = decodeURIComponent(v);
      }
    }
  }
  return { data, status, message };
}

describe('Hẹn backend integration on PostgreSQL (PGlite)', () => {
  let db: DbAdapter;
  let bus: InMemoryEventAndRateBus;
  let livekit: SpyLiveKitGateway;
  let tmpMediaDir: string;
  let httpServer: http.Server;
  let baseUrl: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];
  let callService: CallService;
  let stopSseHub: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    tmpMediaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hen-media-'));
    const config = loadConfig({
      NODE_ENV: 'test',
      PUBLIC_ORIGIN: 'https://hen.test',
      ALLOWED_ORIGINS: 'https://hen.test,http://localhost:5173',
      MEDIA_STORAGE_DIR: tmpMediaDir,
      MEDIA_URL_TTL_SECONDS: '60',
      LIVEKIT_URL: 'wss://livekit.hen.test',
    });

    const sqlServerTestUrl = process.env.SQLSERVER_TEST_CONNECTION_STRING;
    db = sqlServerTestUrl ? new SqlServerAdapter(sqlServerTestUrl) : new PgliteDbAdapter();
    if (db.dialect === 'sqlserver') {
      const target = await db.query<{ name: string; table_count: number }>(
        'SELECT DB_NAME() AS name, (SELECT COUNT(*) FROM sys.tables) AS table_count',
      );
      if (!target.rows[0].name.startsWith('hen_test_') || target.rows[0].table_count !== 0) {
        throw new Error('SQL Server integration tests require an empty database named hen_test_*.');
      }
    }
    const migrationsDir = path.join(config.backendRoot, 'migrations');
    await runMigrations(db, migrationsDir);
    await runSeed(db, migrationsDir);

    bus = new InMemoryEventAndRateBus();
    livekit = new SpyLiveKitGateway();
    const metrics = new AppMetrics();

    const runtime = await createApp({
      config,
      db,
      bus,
      verifier: new MockFirebaseVerifier(),
      livekit,
      metrics,
    });
    app = runtime.app;
    callService = runtime.services.callService;
    await runtime.services.sseHub.start();
    stopSseHub = () => runtime.services.sseHub.stop();

    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    callService?.stop();
    if (stopSseHub) await stopSseHub();
    if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (bus) await bus.close();
    if (db) await db.close();
    if (tmpMediaDir) await fs.rm(tmpMediaDir, { recursive: true, force: true });
  });

  async function callGrpcWeb(
    agent: ReturnType<typeof request.agent>,
    method: 'SendMessage' | 'ListMessages' | 'MarkRead',
    payload: Record<string, unknown>,
  ): Promise<{ status: number; message: string; data: Record<string, unknown> | null }> {
    const codecMap = {
      SendMessage: { req: SendMessageRequestCodec, res: SendMessageResponseCodec },
      ListMessages: { req: ListMessagesRequestCodec, res: ListMessagesResponseCodec },
      MarkRead: { req: MarkReadRequestCodec, res: MarkReadResponseCodec },
    } as const;
    const { req: Req, res: Res } = codecMap[method];
    const body = frameGrpcWeb(Req.encode(Req.create(payload)).finish());

    const res = await agent
      .post(`/hen.chat.v1.ChatService/${method}`)
      .set('Origin', 'https://hen.test')
      .set('Content-Type', 'application/grpc-web+proto')
      .send(body)
      .buffer(true)
      .parse((resp, cb) => {
        const chunks: Buffer[] = [];
        resp.on('data', (c: Buffer) => chunks.push(c));
        resp.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    const parsed = parseGrpcWeb(res.body as Buffer);
    return {
      status: parsed.status,
      message: parsed.message,
      data: parsed.data
        ? (Res.toObject(Res.decode(parsed.data), { longs: Number, enums: Number, defaults: true }) as Record<
            string,
            unknown
          >)
        : null,
    };
  }

  it('xác thực Google, kiểm tra Origin và thu hồi phiên trên REST/gRPC-Web/SSE', async () => {
    const badOrigin = await request(app)
      .post('/api/session')
      .set('Origin', 'https://evil.example')
      .send({ idToken: 'tok:u1:google:An:an@hen.test' });
    expect(badOrigin.status).toBe(403);

    const invalidToken = await request(app)
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'invalid-token' });
    expect(invalidToken.status).toBe(401);
    expect(invalidToken.body.error).toBe('INVALID_FIREBASE_TOKEN');
    expect(invalidToken.headers['set-cookie']).toBeUndefined();

    const agentAn = request.agent(app);
    const okGoogle = await agentAn
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u1:google:An:an@hen.test', inviteCode: 'HEN-MOI-0001' });
    expect(okGoogle.status).toBe(200);
    expect(okGoogle.body.isNewUser).toBe(true);
    expect(okGoogle.headers['set-cookie'][0]).toContain('HttpOnly');
    expect(okGoogle.headers['set-cookie'][0]).toContain('SameSite=Lax');

    const cookieHeader = okGoogle.headers['set-cookie'][0].split(';')[0];
    const sseEvents: string[] = [];
    const sseClosed = new Promise<void>((resolve) => {
      const req = http.get(
        `${baseUrl}/api/events`,
        { headers: { Cookie: cookieHeader } },
        (res) => {
          expect(res.statusCode).toBe(200);
          res.on('data', (chunk: Buffer) => sseEvents.push(chunk.toString('utf8')));
          res.on('end', () => resolve());
        },
      );
      req.on('error', () => resolve());
    });

    await new Promise((r) => setTimeout(r, 80));
    const logoutRes = await agentAn.delete('/api/session').set('Origin', 'https://hen.test');
    expect(logoutRes.status).toBe(200);
    await sseClosed;
    expect(sseEvents.join('')).toContain('session.revoked');

    expect((await agentAn.get('/api/conversations')).status).toBe(401);
    expect(
      (
        await callGrpcWeb(agentAn, 'ListMessages', {
          conversationId: '00000000-0000-4000-8000-000000000001',
        })
      ).status,
    ).toBe(16);
    expect((await agentAn.get('/api/events')).status).toBe(401);

    const relogin = await agentAn
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u1:google:An:an@hen.test' });
    expect(relogin.status).toBe(200);
    expect(relogin.body.isNewUser).toBe(false);
  });

  it("lưu hồ sơ và chỉ trả email cho chủ tài khoản", async () => {
    const owner = request.agent(app);
    const visitor = request.agent(app);
    const signIn = (agent: typeof owner, uid: string) => agent.post("/api/session").set("Origin", "https://hen.test")
      .send({ idToken: "tok:" + uid + ":google:Profile:" + uid + "@hen.test" });
    const signedIn = await signIn(owner, "profile-owner");
    const userId = signedIn.body.user.id;
    await signIn(visitor, "profile-visitor");
    const update = (patch: Record<string, unknown>) => owner.patch("/api/users/me").set("Origin", "https://hen.test").send(patch);
    expect((await update({ bio: "Xin chào", avatarUrl: "https://example.com/avatar.png" })).status).toBe(200);
    const own = await owner.get("/api/users/me/profile");
    expect(own.body.profile).toMatchObject({ bio: "Xin chào", email: "profile-owner@hen.test" });
    const other = await visitor.get("/api/users/" + userId + "/profile");
    expect(other.body.profile).toMatchObject({ bio: "Xin chào", avatarUrl: "https://example.com/avatar.png" });
    expect(other.body.profile).not.toHaveProperty("email");
    expect((await update({ avatarUrl: "http://example.com/avatar.png" })).status).toBe(400);
    expect((await update({ avatarUrl: null })).body.user.avatarUrl).toBeNull();
  });

  it('cho phép đăng ký bằng tên đăng nhập với email liên hệ tùy chọn', async () => {
    const login = (idToken: string, contactEmail?: string) => request(app)
      .post('/api/session').set('Origin', 'https://hen.test').send({ idToken, contactEmail });
    const noEmail = await login('tok:manual-one:password:manual_one:manual_one@accounts.hen.invalid');
    expect(noEmail.status).toBe(200);
    expect(noEmail.body.user.email).toBeNull();
    const idToken = 'tok:manual-two:password:manual_two:manual_two@accounts.hen.invalid';
    const withEmail = await login(idToken, 'lienhe@example.com');
    expect(withEmail.status).toBe(200);
    expect(withEmail.body.user.email).toBe('lienhe@example.com');
    const again = await login(idToken);
    expect(again.body.user.id).toBe(withEmail.body.user.id);
    expect(again.body.user.email).toBe('lienhe@example.com');
  });

  it('đăng ký bằng email và Facebook không cần mã, dùng mã một lần để mở chat riêng', async () => {
    const login = async (uid: string, provider: string) => {
      const agent = request.agent(app);
      const response = await agent.post('/api/session').set('Origin', 'https://hen.test')
        .send({ idToken: 'tok:' + uid + ':' + provider + ':User:' + uid + '@hen.test' });
      expect(response.status).toBe(200);
      expect(response.body.user.authProvider).toBe(provider);
      expect(response.body.isNewUser).toBe(true);
      return agent;
    };
    const owner = await login('friend-owner', 'password');
    const friend = await login('friend-recipient', 'facebook');
    const other = await login('friend-other', 'google');
    const invite = await owner.post('/api/invites').set('Origin', 'https://hen.test').send({});
    expect(invite.status).toBe(201);
    const { id, code } = invite.body.invite;
    const redeem = (agent: typeof owner) => agent.post('/api/invites/redeem')
      .set('Origin', 'https://hen.test').send({ code: code.toLowerCase() });
    expect((await redeem(owner)).body.error).toBe('INVITE_SELF');
    await db.query(db.dialect === 'sqlserver'
      ? 'UPDATE invite_codes SET expires_at = SYSUTCDATETIME() WHERE id = $1'
      : 'UPDATE invite_codes SET expires_at = NOW() WHERE id = $1', [id]);
    expect((await redeem(friend)).body.error).toBe('INVITE_EXPIRED');
    await db.query(db.dialect === 'sqlserver'
      ? 'UPDATE invite_codes SET expires_at = DATEADD(hour, 1, SYSUTCDATETIME()) WHERE id = $1'
      : "UPDATE invite_codes SET expires_at = NOW() + INTERVAL '1 hour' WHERE id = $1", [id]);
    const events = vi.spyOn(bus, "publish");
    const added = await redeem(friend);
    expect(added.status).toBe(200);
    expect(added.body.conversation.kind).toBe('direct');
    expect((await redeem(friend)).body.conversation.id).toBe(added.body.conversation.id);
    expect((await redeem(other)).body.error).toBe('INVITE_USED');
    expect(events.mock.calls.filter(([event]) => event.event === 'friend.added')).toHaveLength(1);
    events.mockRestore();
  });

  it('nhắn tin gRPC-Web idempotent, phân trang, tải bù sau mất mạng, số chưa đọc và ảnh ngắn hạn', async () => {
    const agentAn = request.agent(app);
    await agentAn
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u1:google:An:an@hen.test' });
    await agentAn.patch('/api/users/me').set('Origin', 'https://hen.test').send({ username: 'an_tran' });

    const agentBinh = request.agent(app);
    const binhLogin = await agentBinh
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u2:facebook:Bình:binh@hen.test', inviteCode: 'HEN-MOI-0002' });
    expect(binhLogin.status).toBe(200);
    await agentBinh
      .patch('/api/users/me')
      .set('Origin', 'https://hen.test')
      .send({ username: 'binh_nguyen' });

    const search = await agentAn.get('/api/users/search?q=binh_n');
    expect(search.status).toBe(200);
    const binhId = search.body.users[0].id as string;

    const convRes = await agentAn
      .post('/api/conversations/direct')
      .set('Origin', 'https://hen.test')
      .send({ targetUserId: binhId });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.conversation.id as string;

    const dupId = '11111111-1111-4111-8111-111111111111';
    const stream = new AbortController();
    const sessionCookie = binhLogin.headers["set-cookie"][0].split(";")[0];
    const response = await fetch(baseUrl + "/api/events", { headers: { Cookie: sessionCookie }, signal: stream.signal });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const send1 = await callGrpcWeb(agentAn, 'SendMessage', {
      conversationId: convId,
      clientMessageId: dupId,
      kind: 1,
      body: 'Chào Bình!',
    });
    expect(send1.status).toBe(0);
    expect(send1.data?.deduplicated).toBe(false);
    const timeout = setTimeout(() => stream.abort(), 2000);
    try {
      const decoder = new TextDecoder();
      let events = "";
      while (!events.includes("event: conversation.unread")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        events += decoder.decode(chunk.value, { stream: true });
      }
      expect(events).toContain("event: connected");
      expect(events).toContain("event: message.new");
      expect(events).toContain("Chào Bình!");
      expect(events).toContain("event: conversation.unread");
    } finally {
      clearTimeout(timeout);
      stream.abort();
    }

    const send1Retry = await callGrpcWeb(agentAn, 'SendMessage', {
      conversationId: convId,
      clientMessageId: dupId,
      kind: 1,
      body: 'Chào Bình!',
    });
    expect(send1Retry.status).toBe(0);
    expect(send1Retry.data?.deduplicated).toBe(true);

    const send2 = await callGrpcWeb(agentAn, 'SendMessage', {
      conversationId: convId,
      clientMessageId: '22222222-2222-4222-8222-222222222222',
      kind: 1,
      body: 'Hẹn tối nay học nhóm nhé',
    });
    const msg2Id = Number((send2.data?.message as { id: number }).id);
    const searchResult = await agentBinh.get("/api/conversations/" + convId + "/search").query({ q: "học nhóm" });
    expect(searchResult.status).toBe(200);
    expect(searchResult.body.messages.map((message: { id: string }) => Number(message.id))).toEqual([msg2Id]);
    const notifications = await agentBinh.get("/api/notifications");
    expect(notifications.status).toBe(200);
    expect(notifications.body.notifications[0]).toMatchObject({ message: "An đã gửi tin nhắn.", read: false });
    expect((await agentBinh.patch("/api/notifications/read").set("Origin", "https://hen.test")
      .send({ throughId: notifications.body.notifications[0].id })).status).toBe(204);
    expect((await agentBinh.get("/api/notifications")).body.notifications[0].read).toBe(true);
    const typingEvents = vi.spyOn(bus, "publish");
    for (let i = 0; i < 2; i++) {
      expect((await agentAn.post("/api/conversations/" + convId + "/typing").set("Origin", "https://hen.test")).status).toBe(204);
    }
    expect(typingEvents.mock.calls.filter(([event]) => event.event === "conversation.typing")).toHaveLength(1);
    typingEvents.mockRestore();

    const fakeImg = await agentAn
      .post('/api/media/upload')
      .set('Origin', 'https://hen.test')
      .field('conversationId', convId)
      .attach('file', Buffer.from('not-an-image'), { filename: 'x.png', contentType: 'image/png' });
    expect(fakeImg.status).toBe(415);

    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const okImg = await agentAn
      .post('/api/media/upload')
      .set('Origin', 'https://hen.test')
      .field('conversationId', convId)
      .attach('file', pngMagic, { filename: 'photo.png', contentType: 'image/png' });
    expect(okImg.status).toBe(201);
    const mediaId = okImg.body.media.id as string;

    await callGrpcWeb(agentAn, 'SendMessage', {
      conversationId: convId,
      clientMessageId: '33333333-3333-4333-8333-333333333333',
      kind: 2,
      body: '',
      mediaId,
    });

    const binhConvs = await agentBinh.get('/api/conversations');
    expect(binhConvs.body.conversations[0].unreadCount).toBe(3);

    const firstMsgId = Number((send1.data?.message as { id: number }).id);
    const backfill = await callGrpcWeb(agentBinh, 'ListMessages', {
      conversationId: convId,
      afterId: firstMsgId,
      limit: 20,
    });
    expect(backfill.status).toBe(0);
    const missed = backfill.data?.messages as Array<{ id: number }>;
    expect(missed).toHaveLength(2);
    expect(missed[0].id).toBe(msg2Id);

    const readEvents = vi.spyOn(bus, 'publish');
    const mark = await callGrpcWeb(agentBinh, 'MarkRead', {
      conversationId: convId,
      lastReadMessageId: missed[1].id,
    });
    expect(mark.status).toBe(0);
    expect(mark.data?.unreadCount).toBe(0);
    expect(readEvents.mock.calls.some(([event]) => event.event === "conversation.read" && event.data.lastReadMessageId === missed[1].id)).toBe(true);
    readEvents.mockRestore();

    const binhConvsReloaded = await agentBinh.get('/api/conversations');
    expect(binhConvsReloaded.body.conversations[0].unreadCount).toBe(0);

    const signedRes = await agentBinh.get(`/api/media/${mediaId}/url`);
    expect(signedRes.status).toBe(200);
    const fileRes = await agentBinh.get(signedRes.body.url);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers['content-type']).toBe('image/png');
    const reply = await callGrpcWeb(agentBinh, "SendMessage", {
      conversationId: convId, clientMessageId: "44444444-4444-4444-8444-444444444444", kind: 1, body: "Đồng ý", replyToId: msg2Id,
    });
    expect(reply.status).toBe(0);
    expect(Number((reply.data?.message as { replyToId: number }).replyToId)).toBe(msg2Id);
    const history = await callGrpcWeb(agentAn, "ListMessages", { conversationId: convId, afterId: missed[1].id });
    expect(Number((history.data?.messages as Array<{ replyToId: number }>)[0].replyToId)).toBe(msg2Id);
    const quote = await agentBinh.get("/api/conversations/" + convId + "/messages/" + msg2Id + "/quote");
    expect(quote.status).toBe(200);
    expect(quote.body.quote).toMatchObject({ senderDisplayName: "An", body: "Hẹn tối nay học nhóm nhé" });
    const reactionUrl = "/api/conversations/" + convId + "/messages/" + msg2Id + "/reaction";
    const reaction = (active: boolean) => agentBinh.put(reactionUrl).set("Origin", "https://hen.test").send({ emoji: "👍", active });
    expect((await reaction(true)).status).toBe(204);
    expect((await reaction(true)).status).toBe(204);
    const reactionList = (agent: typeof agentAn) => agent.get("/api/conversations/" + convId + "/reactions").query({ first: msg2Id, last: msg2Id });
    expect((await reactionList(agentAn)).body.reactions).toEqual([{ messageId: msg2Id, emoji: "👍", count: 1, mine: false }]);
    expect((await reactionList(agentBinh)).body.reactions[0].mine).toBe(true);
    expect((await reaction(false)).status).toBe(204);
    expect((await reactionList(agentAn)).body.reactions).toEqual([]);
  });

  it('nhóm chat: chặn người ngoài, thu hồi quyền tức thì khi xóa thành viên, và giới hạn cuộc gọi tối đa 6 người', async () => {
    const agents: Array<{ agent: ReturnType<typeof request.agent>; userId: string }> = [];

    const agentAn = request.agent(app);
    const resAn = await agentAn
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u1:google:An:an@hen.test' });
    agents.push({ agent: agentAn, userId: resAn.body.user.id });

    const agentBinh = request.agent(app);
    const resBinh = await agentBinh
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u2:facebook:Bình:binh@hen.test' });
    agents.push({ agent: agentBinh, userId: resBinh.body.user.id });

    const inviteCodes = ['HEN-MOI-0003', 'HEN-MOI-0004', 'HEN-MOI-0005'];
    for (let i = 0; i < 2; i++) {
      const inv = await agentAn.post('/api/invites').set('Origin', 'https://hen.test').send({});
      inviteCodes.push(inv.body.invite.code);
    }

    for (let i = 0; i < 5; i++) {
      const ag = request.agent(app);
      const r = await ag
        .post('/api/session')
        .set('Origin', 'https://hen.test')
        .send({
          idToken: `tok:u_extra_${i}:google:Member${i}:m${i}@hen.test`,
          inviteCode: inviteCodes[i],
        });
      expect(r.status).toBe(200);
      agents.push({ agent: ag, userId: r.body.user.id });
    }

    const events = vi.spyOn(bus, "publish");
    const groupRes = await agentAn
      .post('/api/conversations/group')
      .set('Origin', 'https://hen.test')
      .send({ title: 'Nhóm Học Tập', memberIds: agents.slice(1).map((a) => a.userId) });
    expect(groupRes.status).toBe(201);
    const groupId = groupRes.body.conversation.id as string;
    expect(events).toHaveBeenCalledWith(expect.objectContaining({
      event: "member.added", targetUserIds: agents.slice(1).map((agent) => agent.userId),
      data: expect.objectContaining({ conversationId: groupId, title: "Nhóm Học Tập", actorName: "An" }),
    }));

    const outsiderInv = await agentAn.post('/api/invites').set('Origin', 'https://hen.test').send({});
    const agentOutsider = request.agent(app);
    await agentOutsider
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({
        idToken: 'tok:u_outsider:google:Outsider:out@hen.test',
        inviteCode: outsiderInv.body.invite.code,
      });

    expect((await callGrpcWeb(agentOutsider, 'ListMessages', { conversationId: groupId })).status).toBe(7);

    const callStart = await agentAn
      .post('/api/calls/start')
      .set('Origin', 'https://hen.test')
      .send({ conversationId: groupId, callType: 'video' });
    expect(callStart.status).toBe(201);
    const callId = callStart.body.callId as string;
    const history = await agentAn.get("/api/conversations/" + groupId + "/call-history");
    expect(history.body.calls[0]).toMatchObject({ id: callId, type: "video" });
    expect((await agentOutsider.get("/api/conversations/" + groupId + "/call-history")).status).toBe(403);

    expect((await agentOutsider.post(`/api/calls/${callId}/join`).set('Origin', 'https://hen.test')).status).toBe(403);
    expect((await agentOutsider.post(`/api/calls/${callId}/leave`).set('Origin', 'https://hen.test')).status).toBe(403);

    for (let i = 1; i <= 5; i++) {
      const joinRes = await agents[i].agent
        .post(`/api/calls/${callId}/join`)
        .set('Origin', 'https://hen.test');
      expect(joinRes.status).toBe(200);
      expect(joinRes.body.joinedCount).toBe(i + 1);
    }

    expect(events.mock.calls.filter(([event]) => event.event === "call.participant" && (event.data as { started?: boolean }).started)).toHaveLength(1);
    events.mockRestore();

    const seventhJoin = await agents[6].agent
      .post(`/api/calls/${callId}/join`)
      .set('Origin', 'https://hen.test');
    expect(seventhJoin.status).toBe(409);
    expect(seventhJoin.body.error).toBe('CALL_ROOM_FULL');

    const kickedBefore = livekit.kickedParticipants.length;
    const removeRes = await agentAn
      .delete(`/api/conversations/${groupId}/members/${agents[1].userId}`)
      .set('Origin', 'https://hen.test');
    expect(removeRes.status).toBe(200);
    expect(livekit.kickedParticipants.length).toBe(kickedBefore + 1);
    expect(livekit.kickedParticipants[livekit.kickedParticipants.length - 1].identity).toBe(
      agents[1].userId,
    );

    expect((await callGrpcWeb(agentBinh, 'ListMessages', { conversationId: groupId })).status).toBe(7);
    const link = await agentAn.post("/api/conversations/" + groupId + "/group-invites").set("Origin", "https://hen.test");
    expect(link.status).toBe(201);
    const redeemLink = (agent: typeof agentAn) => agent.post("/api/group-invites/redeem").set("Origin", "https://hen.test").send({ token: link.body.token });
    const linkEvents = vi.spyOn(bus, "publish");
    expect((await redeemLink(agentOutsider)).body.conversationId).toBe(groupId);
    expect((await redeemLink(agentOutsider)).status).toBe(200);
    expect((await redeemLink(agentBinh)).status).toBe(404);
    expect(linkEvents.mock.calls.filter(([event]) => event.event === "member.added" && event.data.source === "link")).toHaveLength(1);
    linkEvents.mockRestore();
  });

  it('does not leave ringing or joined state after token generation fails', async () => {
    const an = request.agent(app);
    const anLogin = await an.post('/api/session').set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u1:google:An:an@hen.test' });
    expect(anLogin.status).toBe(200);

    const guest = request.agent(app);
    const guestLogin = await guest.post('/api/session').set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:call_recovery:google:Call tester:call_recovery@hen.test' });
    expect(guestLogin.status).toBe(200);
    const direct = await guest.post('/api/conversations/direct').set('Origin', 'https://hen.test')
      .send({ targetUserId: anLogin.body.user.id });
    expect(direct.status).toBe(201);
    const conversationId = direct.body.conversation.id;

    const start = () => guest.post('/api/calls/start').set('Origin', 'https://hen.test')
      .send({ conversationId, callType: 'audio' });
    const tokenError = new AppError(503, 'LIVEKIT_NOT_CONFIGURED', 'LiveKit unavailable');
    const createToken = vi.spyOn(livekit, 'createToken').mockRejectedValueOnce(tokenError);
    try {
      expect((await start()).status).toBe(503);
      expect((await db.query('SELECT id FROM calls WHERE conversation_id = $1', [conversationId])).rows).toEqual([]);

      const call = await start();
      expect(call.status).toBe(201);
      const join = () => an.post(`/api/calls/${call.body.callId}/join`).set('Origin', 'https://hen.test');
      createToken.mockRejectedValueOnce(tokenError);
      expect((await join()).status).toBe(503);
      const state = () => db.query(
        'SELECT calls.status, p.state FROM calls JOIN call_participants p ON p.call_id = calls.id WHERE calls.id = $1 AND p.user_id = $2',
        [call.body.callId, anLogin.body.user.id],
      );
      expect((await state()).rows).toEqual([{ status: 'ringing', state: 'invited' }]);
      expect((await join()).status).toBe(200);
      expect((await state()).rows).toEqual([{ status: 'active', state: 'joined' }]);

      const listRooms = vi.spyOn(livekit, 'listOpenRoomNames')
        .mockRejectedValueOnce(new Error('LiveKit network unavailable'))
        .mockImplementationOnce(async (rooms) => rooms)
        .mockImplementationOnce(async (rooms) => rooms.filter((room) => room !== call.body.livekitRoom));
      const now = vi.spyOn(Date, 'now');
      try {
        await callService.reconcileActiveCalls();
        expect(listRooms).not.toHaveBeenCalled();
        now.mockReturnValue(Date.now() + 61_000);
        await expect(callService.reconcileActiveCalls()).rejects.toThrow('LiveKit network unavailable');
        expect((await state()).rows).toEqual([{ status: 'active', state: 'joined' }]);
        await callService.reconcileActiveCalls();
        expect((await state()).rows).toEqual([{ status: 'active', state: 'joined' }]);
        await callService.reconcileActiveCalls();
        expect((await state()).rows).toEqual([{ status: 'ended', state: 'left' }]);
        expect(livekit.deletedRooms).toContain(call.body.livekitRoom);
      } finally {
        now.mockRestore();
        listRooms.mockRestore();
      }
    } finally {
      createToken.mockRestore();
    }
  });

  it('keeps running the call expiry monitor after a transient error', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const expire = vi.spyOn(callService, 'expireStaleRingingCalls')
      .mockRejectedValueOnce(new Error('transient database failure'))
      .mockResolvedValue(undefined);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      callService.startExpiryMonitor();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(expire).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith('call_expiry_sweep_failed', { error: 'transient database failure' });
    } finally {
      callService.stop();
      expire.mockRestore();
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('retries a transient LiveKit participant removal failure', async () => {
    const remove = vi.spyOn(RoomServiceClient.prototype, 'removeParticipant')
      .mockRejectedValueOnce(new Error('transient LiveKit failure'))
      .mockResolvedValue(undefined);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const gateway = new SdkLiveKitGateway(loadConfig({
        NODE_ENV: 'test',
        LIVEKIT_URL: 'wss://livekit.hen.test',
        LIVEKIT_API_KEY: 'test-key',
        LIVEKIT_API_SECRET: 'test-secret',
      }));
      await gateway.removeParticipant('test-room', 'test-user');
      expect(remove.mock.calls).toEqual([['test-room', 'test-user'], ['test-room', 'test-user']]);
    } finally {
      remove.mockRestore();
      warn.mockRestore();
    }
  });

  it('giới hạn tần suất gửi tin, từ chối ảnh > 5 MB, từ chối và hết hạn đổ chuông cuộc gọi', async () => {
    const agentAn = request.agent(app);
    await agentAn
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u1:google:An:an@hen.test' });

    const inv = await agentAn.post('/api/invites').set('Origin', 'https://hen.test').send({});
    const agentChi = request.agent(app);
    const chiLogin = await agentChi
      .post('/api/session')
      .set('Origin', 'https://hen.test')
      .send({ idToken: 'tok:u_chi:google:Chi:chi@hen.test', inviteCode: inv.body.invite.code });
    const chiId = chiLogin.body.user.id as string;

    const convRes = await agentAn
      .post('/api/conversations/direct')
      .set('Origin', 'https://hen.test')
      .send({ targetUserId: chiId });
    const convId = convRes.body.conversation.id as string;

    const tooBig = Buffer.alloc(5 * 1024 * 1024 + 64, 0);
    tooBig[0] = 0x89;
    tooBig[1] = 0x50;
    tooBig[2] = 0x4e;
    tooBig[3] = 0x47;
    const bigRes = await agentChi
      .post('/api/media/upload')
      .set('Origin', 'https://hen.test')
      .field('conversationId', convId)
      .attach('file', tooBig, { filename: 'huge.png', contentType: 'image/png' });
    expect(bigRes.status).toBe(413);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await agentChi.post('/api/media/upload')
        .set('Origin', 'https://hen.test')
        .set('Content-Type', 'multipart/form-data; boundary=missing')
        .send('invalid multipart');
      expect(response.status).toBe(attempt === 9 ? 429 : 400);
    }

    const call1 = await agentAn
      .post('/api/calls/start')
      .set('Origin', 'https://hen.test')
      .send({ conversationId: convId, callType: 'audio' });
    expect(call1.status).toBe(201);
    expect(
      (await agentChi.post(`/api/calls/${call1.body.callId}/decline`).set('Origin', 'https://hen.test')).status,
    ).toBe(200);
    expect(livekit.deletedRooms).toContain(call1.body.livekitRoom);

    const call2 = await agentAn
      .post('/api/calls/start')
      .set('Origin', 'https://hen.test')
      .send({ conversationId: convId, callType: 'video' });
    await db.query(db.dialect === 'sqlserver'
      ? 'UPDATE calls SET ring_expires_at = DATEADD(second, -1, SYSUTCDATETIME()) WHERE id = $1'
      : "UPDATE calls SET ring_expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", [
      call2.body.callId,
    ]);
    expect(
      (await agentChi.post(`/api/calls/${call2.body.callId}/join`).set('Origin', 'https://hen.test')).status,
    ).toBe(410);
    expect(livekit.deletedRooms).toContain(call2.body.livekitRoom);

    const call3 = await agentAn
      .post('/api/calls/start')
      .set('Origin', 'https://hen.test')
      .send({ conversationId: convId, callType: 'audio' });
    expect(call3.status).toBe(201);
    const leavePath = `/api/calls/${call3.body.callId}/leave`;
    expect((await agentChi.post(leavePath).set('Origin', 'https://hen.test')).status).toBe(200);
    expect(livekit.deletedRooms).not.toContain(call3.body.livekitRoom);
    const deleteRoom = vi.spyOn(livekit, 'deleteRoom').mockRejectedValueOnce(new Error('transient failure'));
    try {
      expect((await agentAn.post(leavePath).set('Origin', 'https://hen.test')).status).toBe(200);
      expect(deleteRoom.mock.calls).toEqual([[call3.body.livekitRoom], [call3.body.livekitRoom]]);
    } finally {
      deleteRoom.mockRestore();
    }
    expect(livekit.deletedRooms.filter((room) => room === call3.body.livekitRoom)).toHaveLength(1);

    let hitRateLimit = false;
    for (let i = 0; i < 32; i++) {
      const r = await callGrpcWeb(agentChi, 'SendMessage', {
        conversationId: convId,
        clientMessageId: `44444444-4444-4444-8444-${i.toString(16).padStart(12, '0')}`,
        kind: 1,
        body: `Tin ${i}`,
      });
      if (r.status === 8) {
        hitRateLimit = true;
        break;
      }
    }
    expect(hitRateLimit).toBe(true);
  });
});
