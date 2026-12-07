import type protobuf from 'protobufjs';
import type { ChatMessage } from '../types';
import {
  ListMessagesRequestCodec,
  ListMessagesResponseCodec,
  MarkReadRequestCodec,
  MarkReadResponseCodec,
  ProtoMessageKind,
  SendMessageRequestCodec,
  SendMessageResponseCodec,
  type ProtoChatMessage,
  type ProtoListMessagesResponse,
  type ProtoMarkReadResponse,
  type ProtoSendMessageResponse,
} from './chat.pb';

export class GrpcWebError extends Error {
  constructor(
    public readonly grpcStatus: number,
    message: string,
  ) {
    super(message);
  }
}

function frameGrpcWebRequest(payload: Uint8Array): ArrayBuffer {
  const buf = new Uint8Array(5 + payload.length);
  buf[0] = 0x00;
  new DataView(buf.buffer).setUint32(1, payload.length, false);
  buf.set(payload, 5);
  return buf.buffer;
}

function parseGrpcWebFrames(
  raw: ArrayBuffer,
  headerStatus?: string | null,
  headerMessage?: string | null,
) {
  const bytes = new Uint8Array(raw);
  const view = new DataView(raw);
  let offset = 0;
  let dataPayload: Uint8Array | null = null;
  let grpcStatus = headerStatus ? Number(headerStatus) : 0;
  let grpcMessage = headerMessage ? decodeURIComponent(headerMessage) : '';

  while (offset + 5 <= bytes.length) {
    const flag = bytes[offset];
    const len = view.getUint32(offset + 1, false);
    offset += 5;
    if (offset + len > bytes.length) break;
    const slice = bytes.subarray(offset, offset + len);
    offset += len;

    if (flag === 0x00) {
      dataPayload = slice;
    } else if (flag === 0x80) {
      const trailerStr = new TextDecoder().decode(slice);
      for (const line of trailerStr.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        const k = line.slice(0, idx).trim().toLowerCase();
        const v = line.slice(idx + 1).trim();
        if (k === 'grpc-status') grpcStatus = Number(v);
        if (k === 'grpc-message') {
          try {
            grpcMessage = decodeURIComponent(v);
          } catch {
            grpcMessage = v;
          }
        }
      }
    }
  }

  return { dataPayload, grpcStatus, grpcMessage };
}

async function invokeUnary<TReq extends Record<string, unknown>, TRes>(
  method: 'SendMessage' | 'ListMessages' | 'MarkRead',
  reqType: protobuf.Type,
  resType: protobuf.Type,
  payload: TReq,
): Promise<TRes> {
  const encoded = reqType.encode(reqType.create(payload)).finish();
  const framed = frameGrpcWebRequest(encoded);

  const res = await fetch(`/hen.chat.v1.ChatService/${method}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/grpc-web+proto',
      Accept: 'application/grpc-web+proto',
      'X-Grpc-Web': '1',
    },
    body: framed,
  });

  const buf = await res.arrayBuffer();
  const parsed = parseGrpcWebFrames(
    buf,
    res.headers.get('grpc-status'),
    res.headers.get('grpc-message'),
  );

  if (!res.ok) {
    throw new GrpcWebError(parsed.grpcStatus || 13, parsed.grpcMessage || 'Lỗi kết nối gRPC-Web.');
  }
  if (parsed.grpcStatus !== 0) {
    throw new GrpcWebError(parsed.grpcStatus, parsed.grpcMessage || 'Yêu cầu gRPC bị từ chối.');
  }
  if (!parsed.dataPayload) {
    throw new GrpcWebError(13, 'Phản hồi gRPC-Web rỗng.');
  }

  return resType.toObject(resType.decode(parsed.dataPayload), {
    longs: Number,
    enums: Number,
    defaults: true,
  }) as TRes;
}

function mapProtoKind(kindNum: ProtoMessageKind): 'text' | 'image' | 'system' {
  if (kindNum === ProtoMessageKind.MESSAGE_KIND_IMAGE) return 'image';
  if (kindNum === ProtoMessageKind.MESSAGE_KIND_SYSTEM) return 'system';
  return 'text';
}

function mapProtoMessage(raw: ProtoChatMessage): ChatMessage {
  return {
    id: Number(raw.id),
    conversationId: raw.conversationId,
    senderId: raw.senderId,
    senderUsername: raw.senderUsername || null,
    senderDisplayName: raw.senderDisplayName,
    senderAvatarUrl: raw.senderAvatarUrl || null,
    clientMessageId: raw.clientMessageId,
    kind: mapProtoKind(raw.kind),
    body: raw.body,
    mediaId: raw.mediaId || null,
    replyToId: Number(raw.replyToId) || undefined,
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

export const grpcChatClient = {
  async sendMessage(params: {
    conversationId: string;
    clientMessageId: string;
    kind: 'text' | 'image';
    body: string;
    mediaId?: string | null;
    replyToId?: number;
  }): Promise<{ message: ChatMessage; deduplicated: boolean }> {
    const raw = await invokeUnary<
      {
        conversationId: string;
        clientMessageId: string;
        kind: number;
        body: string;
        mediaId: string;
        replyToId: number;
      },
      ProtoSendMessageResponse
    >('SendMessage', SendMessageRequestCodec, SendMessageResponseCodec, {
      conversationId: params.conversationId,
      clientMessageId: params.clientMessageId,
      kind:
        params.kind === 'image'
          ? ProtoMessageKind.MESSAGE_KIND_IMAGE
          : ProtoMessageKind.MESSAGE_KIND_TEXT,
      body: params.body,
      mediaId: params.mediaId ?? '',
      replyToId: params.replyToId ?? 0,
    });
    return {
      message: mapProtoMessage(raw.message),
      deduplicated: Boolean(raw.deduplicated),
    };
  },

  async listMessages(params: {
    conversationId: string;
    beforeId?: number;
    afterId?: number;
    limit?: number;
  }): Promise<{ messages: ChatMessage[]; hasMore: boolean; lastReadMessageId: number }> {
    const raw = await invokeUnary<
      { conversationId: string; beforeId: number; afterId: number; limit: number },
      ProtoListMessagesResponse
    >('ListMessages', ListMessagesRequestCodec, ListMessagesResponseCodec, {
      conversationId: params.conversationId,
      beforeId: params.beforeId ?? 0,
      afterId: params.afterId ?? 0,
      limit: params.limit ?? 30,
    });
    return {
      messages: (raw.messages ?? []).map(mapProtoMessage),
      hasMore: Boolean(raw.hasMore),
      lastReadMessageId: Number(raw.lastReadMessageId ?? 0),
    };
  },

  async markRead(params: {
    conversationId: string;
    lastReadMessageId: number;
  }): Promise<{ conversationId: string; lastReadMessageId: number; unreadCount: number }> {
    const raw = await invokeUnary<
      { conversationId: string; lastReadMessageId: number },
      ProtoMarkReadResponse
    >('MarkRead', MarkReadRequestCodec, MarkReadResponseCodec, {
      conversationId: params.conversationId,
      lastReadMessageId: params.lastReadMessageId,
    });
    return {
      conversationId: raw.conversationId,
      lastReadMessageId: Number(raw.lastReadMessageId),
      unreadCount: Number(raw.unreadCount),
    };
  },
};
