import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import { AppError } from '../auth/authInviteService.js';
import {
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  type AuthUser,
  type SessionService,
} from '../auth/sessionService.js';
import type { ChatMessageDto, ChatService, MessageKindStr } from '../chat/chatService.js';
import type { AppConfig } from '../config/env.js';
import { logger, type AppMetrics } from '../config/logger.js';
import {
  ListMessagesRequestCodec,
  ListMessagesResponseCodec,
  MarkReadRequestCodec,
  MarkReadResponseCodec,
  ProtoMessageKind,
  SendMessageRequestCodec,
  SendMessageResponseCodec,
  type ProtoListMessagesRequest,
  type ProtoMarkReadRequest,
  type ProtoSendMessageRequest,
} from './chat.pb.js';

function kindEnumToString(val: number | string | undefined): MessageKindStr {
  if (val === ProtoMessageKind.MESSAGE_KIND_IMAGE || val === 'MESSAGE_KIND_IMAGE') return 'image';
  if (val === ProtoMessageKind.MESSAGE_KIND_SYSTEM || val === 'MESSAGE_KIND_SYSTEM') return 'system';
  return 'text';
}

function stringToKindEnum(kind: MessageKindStr): ProtoMessageKind {
  if (kind === 'image') return ProtoMessageKind.MESSAGE_KIND_IMAGE;
  if (kind === 'system') return ProtoMessageKind.MESSAGE_KIND_SYSTEM;
  return ProtoMessageKind.MESSAGE_KIND_TEXT;
}

function toProtoMessage(m: ChatMessageDto) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    senderUsername: m.senderUsername ?? '',
    senderDisplayName: m.senderDisplayName,
    senderAvatarUrl: m.senderAvatarUrl ?? '',
    clientMessageId: m.clientMessageId,
    kind: stringToKindEnum(m.kind),
    body: m.body,
    mediaId: m.mediaId ?? '',
    replyToId: m.replyToId ?? 0,
    createdAt: m.createdAt,
  };
}

function mapAppErrorToGrpcStatus(err: unknown): { code: number; message: string } {
  if (err instanceof AppError) {
    if (err.statusCode === 401) return { code: grpc.status.UNAUTHENTICATED, message: err.message };
    if (err.statusCode === 403) return { code: grpc.status.PERMISSION_DENIED, message: err.message };
    if (err.statusCode === 404) return { code: grpc.status.NOT_FOUND, message: err.message };
    if (err.statusCode === 409) return { code: grpc.status.ALREADY_EXISTS, message: err.message };
    if (err.statusCode === 429) return { code: grpc.status.RESOURCE_EXHAUSTED, message: err.message };
    return { code: grpc.status.INVALID_ARGUMENT, message: err.message };
  }
  return {
    code: grpc.status.INTERNAL,
    message: err instanceof Error ? err.message : 'Lỗi máy chủ nội bộ.',
  };
}

function encodeGrpcWebResponse(payload: Uint8Array, grpcStatus = 0, grpcMessage = ''): Buffer {
  const dataFrame = Buffer.alloc(5 + payload.length);
  dataFrame[0] = 0x00;
  dataFrame.writeUInt32BE(payload.length, 1);
  Buffer.from(payload).copy(dataFrame, 5);

  const trailerText = `grpc-status:${grpcStatus}\r\ngrpc-message:${encodeURIComponent(grpcMessage)}\r\n`;
  const trailerBytes = Buffer.from(trailerText, 'utf8');
  const trailerFrame = Buffer.alloc(5 + trailerBytes.length);
  trailerFrame[0] = 0x80;
  trailerFrame.writeUInt32BE(trailerBytes.length, 1);
  trailerBytes.copy(trailerFrame, 5);

  return Buffer.concat([dataFrame, trailerFrame]);
}

function encodeGrpcWebError(grpcStatus: number, grpcMessage: string): Buffer {
  const trailerText = `grpc-status:${grpcStatus}\r\ngrpc-message:${encodeURIComponent(grpcMessage)}\r\n`;
  const trailerBytes = Buffer.from(trailerText, 'utf8');
  const trailerFrame = Buffer.alloc(5 + trailerBytes.length);
  trailerFrame[0] = 0x80;
  trailerFrame.writeUInt32BE(trailerBytes.length, 1);
  trailerBytes.copy(trailerFrame, 5);
  return trailerFrame;
}

function decodeGrpcWebRequestFrame(body: Buffer): Uint8Array {
  if (body.length < 5) {
    throw new AppError(400, 'INVALID_GRPC_WEB_FRAME', 'Khung gRPC-Web không hợp lệ.');
  }
  if (body[0] !== 0x00) {
    throw new AppError(400, 'UNSUPPORTED_GRPC_WEB_COMPRESSION', 'Không hỗ trợ nén gRPC-Web.');
  }
  const len = body.readUInt32BE(1);
  if (body.length < 5 + len) {
    throw new AppError(400, 'TRUNCATED_GRPC_WEB_FRAME', 'Dữ liệu gRPC-Web bị cắt.');
  }
  return body.subarray(5, 5 + len);
}

export async function startGrpcServer(params: {
  config: AppConfig;
  sessionService: SessionService;
  chatService: ChatService;
  metrics: AppMetrics;
}): Promise<{ server: grpc.Server; port: number }> {
  const protoPath = path.join(params.config.backendRoot, 'proto', 'chat.proto');
  const packageDef = protoLoader.loadSync(protoPath, {
    keepCase: false,
    longs: Number,
    enums: Number,
    defaults: true,
    oneofs: true,
  });
  const proto = grpc.loadPackageDefinition(packageDef) as unknown as {
    hen: { chat: { v1: { ChatService: { service: grpc.ServiceDefinition } } } };
  };

  const authenticateMetadata = async (metadata: grpc.Metadata): Promise<AuthUser> => {
    const cookieHeader = metadata.get('cookie')[0]?.toString();
    const cookies = parseCookieHeader(cookieHeader);
    const user = await params.sessionService.verifyRawToken(cookies[SESSION_COOKIE_NAME]);
    if (!user) {
      params.metrics.inc('auth_errors');
      throw new AppError(401, 'UNAUTHORIZED', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
    }
    return user;
  };

  const server = new grpc.Server();
  server.addService(proto.hen.chat.v1.ChatService.service, {
    SendMessage: async (
      call: grpc.ServerUnaryCall<ProtoSendMessageRequest, unknown>,
      callback: grpc.sendUnaryData<unknown>,
    ) => {
      try {
        const user = await authenticateMetadata(call.metadata);
        const result = await params.chatService.sendMessage({
          userId: user.id,
          conversationId: call.request.conversationId,
          clientMessageId: call.request.clientMessageId,
          kind: kindEnumToString(call.request.kind),
          body: call.request.body ?? '',
          mediaId: call.request.mediaId || null,
          replyToId: Number(call.request.replyToId) || undefined,
        });
        callback(null, {
          message: toProtoMessage(result.message),
          deduplicated: result.deduplicated,
        });
      } catch (err) {
        params.metrics.inc('send_message_errors');
        const mapped = mapAppErrorToGrpcStatus(err);
        callback({ code: mapped.code, message: mapped.message });
      }
    },

    ListMessages: async (
      call: grpc.ServerUnaryCall<ProtoListMessagesRequest, unknown>,
      callback: grpc.sendUnaryData<unknown>,
    ) => {
      try {
        const user = await authenticateMetadata(call.metadata);
        const result = await params.chatService.listMessages({
          userId: user.id,
          conversationId: call.request.conversationId,
          beforeId: Number(call.request.beforeId ?? 0),
          afterId: Number(call.request.afterId ?? 0),
          limit: Number(call.request.limit ?? 30),
        });
        callback(null, {
          messages: result.messages.map(toProtoMessage),
          hasMore: result.hasMore,
          lastReadMessageId: result.lastReadMessageId,
        });
      } catch (err) {
        const mapped = mapAppErrorToGrpcStatus(err);
        callback({ code: mapped.code, message: mapped.message });
      }
    },

    MarkRead: async (
      call: grpc.ServerUnaryCall<ProtoMarkReadRequest, unknown>,
      callback: grpc.sendUnaryData<unknown>,
    ) => {
      try {
        const user = await authenticateMetadata(call.metadata);
        const result = await params.chatService.markRead({
          userId: user.id,
          conversationId: call.request.conversationId,
          lastReadMessageId: Number(call.request.lastReadMessageId ?? 0),
        });
        callback(null, result);
      } catch (err) {
        const mapped = mapAppErrorToGrpcStatus(err);
        callback({ code: mapped.code, message: mapped.message });
      }
    },
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(
      `127.0.0.1:${params.config.grpcPort}`,
      grpc.ServerCredentials.createInsecure(),
      (err, boundPort) => {
        if (err) reject(err);
        else resolve(boundPort);
      },
    );
  });

  logger.info('grpc_server_started', { port });
  return { server, port };
}

export function createGrpcWebExpressMiddleware(params: {
  sessionService: SessionService;
  chatService: ChatService;
  metrics: AppMetrics;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== 'POST') {
      next();
      return;
    }

    const methodName = String(req.params.method ?? '');
    const contentType = req.get('content-type') ?? '';
    const isTextMode = contentType.startsWith('application/grpc-web-text');
    res.setHeader(
      'Content-Type',
      isTextMode ? 'application/grpc-web-text+proto' : 'application/grpc-web+proto',
    );
    res.setHeader('Access-Control-Expose-Headers', 'grpc-status,grpc-message');

    const sendResponse = (buf: Buffer) => {
      res.status(200).send(isTextMode ? buf.toString('base64') : buf);
    };

    try {
      const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const user = await params.sessionService.verifyRawToken(cookieToken);
      if (!user) {
        params.metrics.inc('auth_errors');
        sendResponse(
          encodeGrpcWebError(grpc.status.UNAUTHENTICATED, 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'),
        );
        return;
      }

      const rawBody = Buffer.isBuffer(req.body)
        ? isTextMode
          ? Buffer.from(req.body.toString('utf8'), 'base64')
          : req.body
        : Buffer.alloc(0);
      const msgBytes = decodeGrpcWebRequestFrame(rawBody);

      if (methodName === 'SendMessage') {
        const decoded = SendMessageRequestCodec.toObject(SendMessageRequestCodec.decode(msgBytes), {
          longs: Number,
          enums: Number,
          defaults: true,
        }) as ProtoSendMessageRequest;
        const out = await params.chatService.sendMessage({
          userId: user.id,
          conversationId: decoded.conversationId,
          clientMessageId: decoded.clientMessageId,
          kind: kindEnumToString(decoded.kind),
          body: decoded.body,
          mediaId: decoded.mediaId || null,
          replyToId: Number(decoded.replyToId) || undefined,
        });
        const payload = SendMessageResponseCodec.encode(
          SendMessageResponseCodec.create({
            message: toProtoMessage(out.message),
            deduplicated: out.deduplicated,
          }),
        ).finish();
        sendResponse(encodeGrpcWebResponse(payload));
        return;
      }

      if (methodName === 'ListMessages') {
        const decoded = ListMessagesRequestCodec.toObject(ListMessagesRequestCodec.decode(msgBytes), {
          longs: Number,
          enums: Number,
          defaults: true,
        }) as ProtoListMessagesRequest;
        const out = await params.chatService.listMessages({
          userId: user.id,
          conversationId: decoded.conversationId,
          beforeId: Number(decoded.beforeId ?? 0),
          afterId: Number(decoded.afterId ?? 0),
          limit: Number(decoded.limit ?? 30),
        });
        const payload = ListMessagesResponseCodec.encode(
          ListMessagesResponseCodec.create({
            messages: out.messages.map(toProtoMessage),
            hasMore: out.hasMore,
            lastReadMessageId: out.lastReadMessageId,
          }),
        ).finish();
        sendResponse(encodeGrpcWebResponse(payload));
        return;
      }

      if (methodName === 'MarkRead') {
        const decoded = MarkReadRequestCodec.toObject(MarkReadRequestCodec.decode(msgBytes), {
          longs: Number,
          enums: Number,
          defaults: true,
        }) as ProtoMarkReadRequest;
        const out = await params.chatService.markRead({
          userId: user.id,
          conversationId: decoded.conversationId,
          lastReadMessageId: Number(decoded.lastReadMessageId ?? 0),
        });
        const payload = MarkReadResponseCodec.encode(MarkReadResponseCodec.create(out)).finish();
        sendResponse(encodeGrpcWebResponse(payload));
        return;
      }

      sendResponse(encodeGrpcWebError(grpc.status.UNIMPLEMENTED, `Không tìm thấy RPC ${methodName}`));
    } catch (err) {
      if (methodName === 'SendMessage') params.metrics.inc('send_message_errors');
      const mapped = mapAppErrorToGrpcStatus(err);
      sendResponse(encodeGrpcWebError(mapped.code, mapped.message));
    }
  };
}
