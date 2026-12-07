// AUTO-GENERATED from backend/proto/chat.proto — DO NOT EDIT BY HAND.
// Chạy lại bằng: npm run proto:gen (trong backend/)
import protobuf from 'protobufjs';

export const CHAT_PROTO_JSON = {
  "nested": {
    "hen": {
      "nested": {
        "chat": {
          "nested": {
            "v1": {
              "nested": {
                "ChatService": {
                  "methods": {
                    "SendMessage": {
                      "requestType": "SendMessageRequest",
                      "responseType": "SendMessageResponse"
                    },
                    "ListMessages": {
                      "requestType": "ListMessagesRequest",
                      "responseType": "ListMessagesResponse"
                    },
                    "MarkRead": {
                      "requestType": "MarkReadRequest",
                      "responseType": "MarkReadResponse"
                    }
                  }
                },
                "MessageKind": {
                  "values": {
                    "MESSAGE_KIND_UNSPECIFIED": 0,
                    "MESSAGE_KIND_TEXT": 1,
                    "MESSAGE_KIND_IMAGE": 2,
                    "MESSAGE_KIND_SYSTEM": 3
                  }
                },
                "ChatMessage": {
                  "fields": {
                    "id": {
                      "type": "int64",
                      "id": 1
                    },
                    "conversationId": {
                      "type": "string",
                      "id": 2
                    },
                    "senderId": {
                      "type": "string",
                      "id": 3
                    },
                    "senderUsername": {
                      "type": "string",
                      "id": 4
                    },
                    "senderDisplayName": {
                      "type": "string",
                      "id": 5
                    },
                    "senderAvatarUrl": {
                      "type": "string",
                      "id": 6
                    },
                    "clientMessageId": {
                      "type": "string",
                      "id": 7
                    },
                    "kind": {
                      "type": "MessageKind",
                      "id": 8
                    },
                    "body": {
                      "type": "string",
                      "id": 9
                    },
                    "mediaId": {
                      "type": "string",
                      "id": 10
                    },
                    "createdAt": {
                      "type": "string",
                      "id": 11
                    },
                    "replyToId": {
                      "type": "int64",
                      "id": 12
                    }
                  }
                },
                "SendMessageRequest": {
                  "fields": {
                    "conversationId": {
                      "type": "string",
                      "id": 1
                    },
                    "clientMessageId": {
                      "type": "string",
                      "id": 2
                    },
                    "kind": {
                      "type": "MessageKind",
                      "id": 3
                    },
                    "body": {
                      "type": "string",
                      "id": 4
                    },
                    "mediaId": {
                      "type": "string",
                      "id": 5
                    },
                    "replyToId": {
                      "type": "int64",
                      "id": 6
                    }
                  }
                },
                "SendMessageResponse": {
                  "fields": {
                    "message": {
                      "type": "ChatMessage",
                      "id": 1
                    },
                    "deduplicated": {
                      "type": "bool",
                      "id": 2
                    }
                  }
                },
                "ListMessagesRequest": {
                  "fields": {
                    "conversationId": {
                      "type": "string",
                      "id": 1
                    },
                    "beforeId": {
                      "type": "int64",
                      "id": 2
                    },
                    "afterId": {
                      "type": "int64",
                      "id": 3
                    },
                    "limit": {
                      "type": "int32",
                      "id": 4
                    }
                  }
                },
                "ListMessagesResponse": {
                  "fields": {
                    "messages": {
                      "rule": "repeated",
                      "type": "ChatMessage",
                      "id": 1
                    },
                    "hasMore": {
                      "type": "bool",
                      "id": 2
                    },
                    "lastReadMessageId": {
                      "type": "int64",
                      "id": 3
                    }
                  }
                },
                "MarkReadRequest": {
                  "fields": {
                    "conversationId": {
                      "type": "string",
                      "id": 1
                    },
                    "lastReadMessageId": {
                      "type": "int64",
                      "id": 2
                    }
                  }
                },
                "MarkReadResponse": {
                  "fields": {
                    "conversationId": {
                      "type": "string",
                      "id": 1
                    },
                    "lastReadMessageId": {
                      "type": "int64",
                      "id": 2
                    },
                    "unreadCount": {
                      "type": "int32",
                      "id": 3
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
} as const;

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
