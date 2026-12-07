import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..');
const henRoot = path.resolve(backendRoot, '..');
const protoPath = path.join(backendRoot, 'proto', 'chat.proto');

async function main() {
  const root = await protobuf.load(protoPath);
  const descriptorJson = JSON.stringify(root.toJSON(), null, 2);

  const sharedTypes = `// AUTO-GENERATED from backend/proto/chat.proto — DO NOT EDIT BY HAND.
// Chạy lại bằng: npm run proto:gen (trong backend/)
import protobuf from 'protobufjs';

export const CHAT_PROTO_JSON = ${descriptorJson} as const;

export const chatProtoRoot = protobuf.Root.fromJSON(
  CHAT_PROTO_JSON as unknown as protobuf.INamespace,
);

export const SendMessageRequestCodec = chatProtoRoot.lookupType('hen.chat.v1.SendMessageRequest');
export const SendMessageResponseCodec = chatProtoRoot.lookupType('hen.chat.v1.SendMessageResponse');
export const ListMessagesRequestCodec = chatProtoRoot.lookupType('hen.chat.v1.ListMessagesRequest');
export const ListMessagesResponseCodec = chatProtoRoot.lookupType('hen.chat.v1.ListMessagesResponse');
export const MarkReadRequestCodec = chatProtoRoot.lookupType('hen.chat.v1.MarkReadRequest');
export const MarkReadResponseCodec = chatProtoRoot.lookupType('hen.chat.v1.MarkReadResponse');

export enum ProtoMessageKind {
  MESSAGE_KIND_UNSPECIFIED = 0,
  MESSAGE_KIND_TEXT = 1,
  MESSAGE_KIND_IMAGE = 2,
  MESSAGE_KIND_SYSTEM = 3,
}

export interface ProtoChatMessage {
  id: number;
  conversationId: string;
  senderId: string;
  senderUsername: string;
  senderDisplayName: string;
  senderAvatarUrl: string;
  clientMessageId: string;
  kind: ProtoMessageKind;
  body: string;
  mediaId: string;
  replyToId: number;
  createdAt: string;
}

export interface ProtoSendMessageRequest {
  conversationId: string;
  clientMessageId: string;
  kind: ProtoMessageKind;
  body: string;
  mediaId: string;
  replyToId: number;
}

export interface ProtoSendMessageResponse {
  message: ProtoChatMessage;
  deduplicated: boolean;
}

export interface ProtoListMessagesRequest {
  conversationId: string;
  beforeId: number;
  afterId: number;
  limit: number;
}

export interface ProtoListMessagesResponse {
  messages: ProtoChatMessage[];
  hasMore: boolean;
  lastReadMessageId: number;
}

export interface ProtoMarkReadRequest {
  conversationId: string;
  lastReadMessageId: number;
}

export interface ProtoMarkReadResponse {
  conversationId: string;
  lastReadMessageId: number;
  unreadCount: number;
}
`;

  const backendOut = path.join(backendRoot, 'src', 'grpc', 'chat.pb.ts');
  const frontendOut = path.join(henRoot, 'frontend', 'src', 'api', 'chat.pb.ts');

  await fs.mkdir(path.dirname(backendOut), { recursive: true });
  await fs.mkdir(path.dirname(frontendOut), { recursive: true });
  await fs.writeFile(backendOut, sharedTypes, 'utf8');
  await fs.writeFile(frontendOut, sharedTypes, 'utf8');
  console.log('Generated:', backendOut);
  console.log('Generated:', frontendOut);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
