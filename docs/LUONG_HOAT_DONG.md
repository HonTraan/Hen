# Hẹn — Luồng hoạt động FE ↔ BE (gRPC, SSE, Redis)

Tài liệu này mô tả các thành phần của frontend và backend, cách hai bên giao tiếp, và trỏ tới đúng vị trí code. Các sơ đồ dùng Mermaid nên xem được trên GitHub hoặc VS Code (cài extension Markdown Preview Mermaid).

**Tóm tắt:** FE gọi backend qua **3 kênh**:

| Kênh | Dùng cho | FE | BE |
| --- | --- | --- | --- |
| **REST (JSON)** | Đăng nhập, hội thoại, upload ảnh, cuộc gọi, lời mời, thông báo | [apiClient.ts](../frontend/src/api/apiClient.ts) | [apiRoutes.ts](../backend/src/routes/apiRoutes.ts) → `controllers/` |
| **gRPC-Web (Protobuf)** | Chỉ 3 RPC: `SendMessage`, `ListMessages`, `MarkRead` | [grpcChatClient.ts](../frontend/src/api/grpcChatClient.ts) | [chatGrpc.ts](../backend/src/grpc/chatGrpc.ts) |
| **SSE** (server → client, 1 chiều) | Đẩy realtime: tin mới, đã xem, đang gõ, cuộc gọi đến... | [sseClient.ts](../frontend/src/api/sseClient.ts) | [sseHub.ts](../backend/src/realtime/sseHub.ts) |

**Redis** không nói chuyện với FE. Backend dùng nó cho hai việc: **Pub/Sub** (kênh `hen:events`) để phát sự kiện SSE giữa nhiều instance backend, và **rate limit** (sorted set `hen:rl:*`). Xem [bus.ts](../backend/src/redis/bus.ts).

---

## 1. Kiến trúc tổng thể

```mermaid
flowchart LR
  subgraph FE["Frontend — React + Vite :5173"]
    App["App.tsx<br/>(state + điều phối)"]
    Login["auth/LoginScreen.tsx<br/>auth/firebaseClient.ts"]
    Thread["chat/ChatThread.tsx<br/>chat/ConversationSidebar.tsx"]
    Call["calls/CallOverlay.tsx<br/>(livekit-client)"]
    REST_C["api/apiClient.ts"]
    GRPC_C["api/grpcChatClient.ts<br/>+ api/chat.pb.ts"]
    SSE_C["api/sseClient.ts<br/>(EventSource)"]
  end

  Proxy{{"Vite proxy (dev)<br/>hoặc Envoy :8080 (staging)"}}

  subgraph BE["Backend — Node/Express"]
    Express["Express :4000<br/>app.ts"]
    GWeb["gRPC-Web middleware<br/>chatGrpc.ts:227"]
    Router["routes/apiRoutes.ts<br/>→ controllers/*"]
    GSrv["gRPC server HTTP/2<br/>127.0.0.1:9090<br/>chatGrpc.ts:112"]
    Svc["Services<br/>ChatService · ConversationService<br/>CallService · SessionService<br/>AuthInviteService · MediaService"]
    Hub["SseHub<br/>realtime/sseHub.ts"]
    Bus["RedisEventAndRateBus<br/>redis/bus.ts"]
  end

  DB[("PostgreSQL / SQL Server<br/>db/createDatabase.ts")]
  Redis[("Redis<br/>Pub/Sub hen:events<br/>ZSET hen:rl:*")]
  FB["Firebase Auth"]
  LK["LiveKit (WebRTC)"]

  Login -- "signInWithPopup → idToken" --> FB
  App --> REST_C & GRPC_C & SSE_C
  REST_C -- "/api/*" --> Proxy
  GRPC_C -- "/hen.chat.v1.ChatService/*" --> Proxy
  SSE_C -- "GET /api/events" --> Proxy
  Proxy -- "dev: tất cả vào :4000" --> Express
  Proxy -. "Envoy: gRPC-Web → gRPC HTTP/2" .-> GSrv
  Express --> GWeb --> Svc
  Express --> Router --> Svc
  GSrv --> Svc
  Svc --> DB
  Svc -- "emitToUsers()" --> Hub
  Hub -- "publish" --> Bus
  Svc -- "consumeRateLimit" --> Bus
  Bus <--> Redis
  Bus -- "subscribe → deliverLocally" --> Hub
  Hub -- "res.write(event)" --> SSE_C
  Svc -- "createToken (JWT)" --> LK
  Call -- "room.connect(url, token)" --> LK
  Router -- "verifyIdToken" --> FB
```

**Có hai đường cho gRPC:**
- **Khi dev (Vite):** [vite.config.js](../frontend/vite.config.js) proxy `/hen.chat.v1.ChatService` sang `:4000`. Express tự giải mã khung gRPC-Web bằng [`createGrpcWebExpressMiddleware`](../backend/src/grpc/chatGrpc.ts) (dòng 227), được gắn trong [app.ts:80-87](../backend/src/app.ts). Không cần Envoy.
- **Khi có Envoy:** [envoy.yaml:23-27](../envoy/envoy.yaml) dùng filter `grpc_web` chuyển gRPC-Web thành gRPC HTTP/2 thật rồi đẩy tới `127.0.0.1:9090`, nơi [`startGrpcServer`](../backend/src/grpc/chatGrpc.ts) (dòng 112) lắng nghe.

Cả hai đường đều gọi chung `ChatService`, nên logic chỉ nằm một chỗ.

---

## 2. Khởi động backend

```mermaid
flowchart TD
  A["main() — index.ts:13"] --> B["loadConfig() — config/env.ts"]
  B --> C["createDatabase()<br/>postgres hoặc sqlserver theo DATABASE_ENGINE"]
  C --> D["runMigrations() (+ runSeed nếu dev & postgres)<br/>db/migrate.ts"]
  D --> E["new RedisEventAndRateBus(REDIS_URL)<br/>bus.connect() — 2 kết nối: client + subClient"]
  E --> F["createApp() — app.ts:45<br/>khởi tạo services, middleware, router"]
  F --> G["sseHub.start()<br/>subscribe kênh hen:events + heartbeat 20s"]
  G --> H["callService.startExpiryMonitor()<br/>quét cuộc gọi hết hạn"]
  H --> I["startGrpcServer() → 127.0.0.1:9090"]
  I --> J["http.createServer(app).listen(:4000)"]
```

Code: [index.ts:13-46](../backend/src/index.ts).

Redis cần **2 kết nối** vì một kết nối đã `SUBSCRIBE` thì không chạy được lệnh khác ([bus.ts:31-36](../backend/src/redis/bus.ts)).

---

## 3. Đăng nhập (REST + Firebase + cookie phiên)

```mermaid
sequenceDiagram
  autonumber
  participant U as Người dùng
  participant FE as LoginScreen.tsx
  participant FB as Firebase
  participant API as POST /api/session
  participant MW as firebaseJwt.ts
  participant S as AuthInviteService + SessionService
  participant DB as DB

  U->>FE: Bấm Google / Facebook / Email
  FE->>FB: signInWithPopup / signInWithEmailAndPassword<br/>(firebaseClient.ts:33-48)
  FB-->>FE: idToken
  FE->>API: api.createSession(idToken) (LoginScreen.tsx:33)
  API->>MW: createFirebaseJwtMiddleware → verifier.verifyIdToken
  MW->>S: loginWithVerifiedIdentity (authController.ts:24)
  S->>DB: upsert user, INSERT user_sessions (lưu HMAC-SHA256 của token)
  S-->>API: rawToken
  API-->>FE: Set-Cookie hen_session (HttpOnly) + user
  Note over FE,API: Từ đây mọi REST, gRPC-Web, SSE đều xác thực bằng cookie hen_session<br/>sessionService.verifyRawToken (sessionService.ts:70)
```

- Tạo phiên: [sessionService.ts:49](../backend/src/auth/sessionService.ts). Token gốc chỉ nằm trong cookie, DB lưu hash ([sessionService.ts:26](../backend/src/auth/sessionService.ts)).
- Middleware REST: `requireAuth` ([sessionService.ts:213](../backend/src/auth/sessionService.ts)). Middleware chống CSRF theo Origin: `requireTrustedOrigin` ([sessionService.ts:176](../backend/src/auth/sessionService.ts)).
- gRPC-Web đọc `req.cookies.hen_session` ([chatGrpc.ts:252](../backend/src/grpc/chatGrpc.ts)). gRPC thuần đọc cookie từ metadata ([chatGrpc.ts:130](../backend/src/grpc/chatGrpc.ts)).
- Đăng xuất gọi `sseHub.closeSession` ([authController.ts:62](../backend/src/controllers/authController.ts)) để đóng mọi luồng SSE của phiên đó trên mọi instance (qua Redis).

---

## 4. Luồng gửi tin nhắn (quan trọng nhất)

```mermaid
sequenceDiagram
  autonumber
  participant A as App.tsx (người gửi)
  participant G as grpcChatClient.ts
  participant MW as chatGrpc.ts (gRPC-Web middleware)
  participant CS as ChatService.sendMessage
  participant R as Redis
  participant DB as DB
  participant H as SseHub
  participant B as App.tsx (người nhận)

  A->>A: Tạo clientMessageId (UUID), thêm bong bóng tạm id<0 "Đang gửi…" (App.tsx:418-437)
  A->>G: sendMessage() (App.tsx:441)
  G->>G: encode Protobuf + khung 5 byte [0x00][len] (grpcChatClient.ts:26)
  G->>MW: fetch POST /hen.chat.v1.ChatService/SendMessage<br/>credentials: include (grpcChatClient.ts:87)
  MW->>MW: verify cookie, decodeGrpcWebRequestFrame, SendMessageRequestCodec.decode (chatGrpc.ts:252-274)
  MW->>CS: sendMessage(...) (chatGrpc.ts:275)
  CS->>DB: requireActiveMember (chatService.ts:118)
  CS->>R: consumeRateLimit("msg:userId", 30 tin / 10s) (chatService.ts:120)
  CS->>DB: TRANSACTION: INSERT messages ON CONFLICT DO NOTHING<br/>(chống trùng theo conversation+sender+clientMessageId)<br/>cập nhật last_read của người gửi (chatService.ts:148-243)
  CS->>H: emitToUsers(members, "message.new") (chatService.ts:265)
  H->>DB: INSERT notifications (sseHub.ts:93-105)
  H->>R: PUBLISH hen:events {targetUserIds, event, data} (bus.ts:81)
  CS->>H: emitToUsers([u], "conversation.unread") cho từng người (chatService.ts:278)
  CS-->>MW: {message, deduplicated}
  MW-->>G: khung data 0x00 + khung trailer 0x80 grpc-status:0 (chatGrpc.ts:72)
  G-->>A: thay bong bóng tạm bằng tin thật "Đã gửi"
  R-->>H: (mọi instance) message → deliverLocally (sseHub.ts:137)
  H-->>B: event: message.new / data: {...} (sseHub.ts:166)
  B->>B: onMessageNew → mergeMessagesSorted (App.tsx:240, App.tsx:35)
```

Hai điểm chính:

1. **Chống trùng hai lớp.**
   - Ở DB, ràng buộc `UNIQUE (conversation_id, sender_id, client_message_id)` kết hợp `ON CONFLICT DO NOTHING` ([chatService.ts:166-169](../backend/src/chat/chatService.ts)). Gửi lại cùng `clientMessageId` sẽ trả `deduplicated: true` và không phát SSE lần nữa.
   - Ở FE, [`mergeMessagesSorted`](../frontend/src/App.tsx) (App.tsx:35) gộp theo khóa `senderId:clientMessageId` (không phân biệt hoa thường). Vì vậy dù SSE `message.new` đến trước hay sau phản hồi gRPC, chỉ còn một bong bóng.
2. **SSE phát sau khi transaction commit.** Nếu Redis lỗi, tin vẫn được lưu và chỉ ghi log `message_realtime_delivery_failed` ([chatService.ts:285](../backend/src/chat/chatService.ts)). FE sẽ tải bù (xem mục 6).

---

## 5. SSE + Redis Pub/Sub — chi tiết

```mermaid
flowchart TD
  subgraph Connect["Mở kết nối"]
    E1["sseClient.ts:23<br/>new EventSource('/api/events', withCredentials)"] --> E2["apiRoutes.ts:78<br/>requireAuth → event.stream"]
    E2 --> E3["eventController.ts<br/>set header text/event-stream, flushHeaders"]
    E3 --> E4["sseHub.registerClient (sseHub.ts:63)<br/>lưu res vào clientsByUser + clientsBySession<br/>gửi event 'connected'"]
  end

  subgraph Emit["Một service phát sự kiện"]
    S1["chatService / callService /<br/>conversationService / authController"] --> S2["sseHub.emitToUsers(userIds, event, data)<br/>sseHub.ts:87"]
    S2 --> S3{"Có mô tả thông báo?<br/>describeNotification"}
    S3 -- có --> S4["INSERT notifications"]
    S3 -- không --> S5
    S4 --> S5["bus.publish → Redis PUBLISH hen:events"]
  end

  subgraph Deliver["Mọi instance backend"]
    R1["Redis đẩy message tới subClient<br/>bus.ts:85-99"] --> R2["deliverLocally (sseHub.ts:137)"]
    R2 --> R3{"event == __internal.close_session?"}
    R3 -- có --> R4["Gửi session.revoked rồi end() các stream của sessionId"]
    R3 -- không --> R5["Với mỗi userId: tìm các stream trong clientsByUser"]
    R5 --> R6{"Phiên hết hạn?"}
    R6 -- có --> R4b["session.revoked + đóng"]
    R6 -- không --> R7["writeEvent: 'event: X\ndata: JSON\n\n'"]
  end

  S5 --> R1
  R7 --> F1["sseClient.ts:35-56<br/>addEventListener(eventName) → handlers.onXxx"]
  F1 --> F2["App.tsx:213-...<br/>cập nhật state React"]

  HB["Heartbeat 20s (sseHub.ts:29)<br/>gửi 'ping' hoặc session.revoked khi hết hạn"] -.-> R7
```

**Vì sao đi qua Redis thay vì ghi thẳng vào `res`?** Mỗi instance chỉ giữ các kết nối SSE mở tới chính nó. Khi chạy nhiều instance, người gửi có thể nằm ở instance A còn người nhận ở instance B. Instance nào cũng `PUBLISH` lên Redis, và instance nào cũng `SUBSCRIBE` rồi giao cho client của mình. Khi test, [`InMemoryEventAndRateBus`](../backend/src/redis/bus.ts) (bus.ts:115) thay thế Redis.

**Các sự kiện SSE** (FE đăng ký ở [sseClient.ts:45-60](../frontend/src/api/sseClient.ts)):

| Event | Phát từ |
| --- | --- |
| `message.new`, `conversation.unread` | [chatService.ts:265, 278](../backend/src/chat/chatService.ts) |
| `conversation.read` | `markRead`, [chatService.ts:480](../backend/src/chat/chatService.ts) |
| `conversation.typing` | `notifyTyping`, [chatService.ts:33](../backend/src/chat/chatService.ts) (rate limit 1 lần / 2s) |
| `message.reaction` | [chatService.ts:70](../backend/src/chat/chatService.ts) |
| `call.incoming`, `call.participant`, `call.ended` | [callService.ts:247, 368, 713](../backend/src/calls/callService.ts) |
| `conversation.updated`, `member.added/removed`, `friend.added` | conversationService, authController, callService |
| `session.revoked` | Đăng xuất hoặc hết hạn ([sseHub.ts:129](../backend/src/realtime/sseHub.ts)) |

---

## 6. Mất mạng và tải bù (SSE + gRPC ListMessages)

```mermaid
flowchart TD
  A["App.tsx useEffect — syncMessages()"] --> B{"Có event?"}
  B -- "SSE 'connected' (lần đầu hoặc kết nối lại)" --> C["syncMessages(true)"]
  B -- "SSE onerror → 'reconnecting'" --> D["syncMessages()"]
  B -- "Timer 3s: nếu SSE lỗi thì đồng bộ mỗi 3s,<br/>nếu SSE ổn thì mỗi 12s" --> D
  C --> E["REST GET /api/conversations (snapshot)"]
  D --> E
  E --> F{"conversation.lastMessageId > cursor hiện có?"}
  F -- không --> Z["Xong"]
  F -- có --> G["gRPC ListMessages(afterId=cursor, limit=100)<br/>App.tsx:191 — lặp tới khi hết"]
  G --> H["mergeMessagesSorted"]
  H --> I["Tab đang hiển thị thì gRPC MarkRead(cursor)<br/>App.tsx:200"]
```

Code: [App.tsx:150-235](../frontend/src/App.tsx). EventSource tự kết nối lại khi mất mạng. Mỗi lần nhận được `connected`, FE gọi `ListMessages(after_id)` để lấy những tin bị lỡ.

---

## 7. Đã đọc ("Đã xem")

```mermaid
sequenceDiagram
  participant B as App.tsx (người nhận)
  participant CS as ChatService.markRead (chatService.ts:426)
  participant H as SseHub → Redis
  participant A as ChatThread.tsx (người gửi)
  B->>CS: gRPC MarkRead(lastReadMessageId) (App.tsx:347)
  CS->>CS: UPDATE conversation_members.last_read_message_id
  CS->>H: emitToUsers([chính mình], conversation.unread) — đồng bộ các tab khác
  CS->>H: emitToUsers(những người còn lại, conversation.read)
  H-->>A: conversation.read → onRead cập nhật member.lastReadMessageId (App.tsx:223)
  A->>A: Hiện "Đã xem" nếu lastReadMessageId ≥ message.id
```

---

## 8. Cuộc gọi thoại/video (REST + SSE + LiveKit)

```mermaid
sequenceDiagram
  autonumber
  participant A as Người gọi (FE)
  participant API as REST /api/calls/*
  participant CS as CallService
  participant LK as LiveKit
  participant H as SseHub/Redis
  participant B as Người nhận (FE)

  A->>API: POST /api/calls/start
  API->>CS: startCall (callService.ts:142)
  CS->>CS: rate limit call:userId 6 lần / 60s (Redis)
  CS->>LK: createToken(room, identity) (callService.ts:236)
  CS->>H: call.incoming tới callees (callService.ts:247)
  API-->>A: {callId, livekitUrl, token}
  A->>LK: CallOverlay.tsx: room.connect(url, token) (CallOverlay.tsx:235)
  H-->>B: SSE call.incoming → hiện chuông
  B->>API: POST /api/calls/:id/join (hoặc /decline)
  API->>CS: joinCall (callService.ts:274) → createToken
  CS->>H: call.participant (callService.ts:368)
  B->>LK: room.connect
  Note over A,B: Âm thanh và video đi thẳng qua LiveKit (WebRTC), không qua backend
  A->>API: POST /api/calls/:id/leave
  CS->>LK: removeParticipant / deleteRoom
  CS->>H: call.ended (callService.ts:713)
  Note over CS: startExpiryMonitor (callService.ts:125) quét cuộc gọi đổ chuông quá lâu → "missed"
```

---

## 9. Danh mục file

### Backend (`backend/src/`)

| Thư mục / file | Vai trò |
| --- | --- |
| [index.ts](../backend/src/index.ts) | Điểm khởi động: DB, Redis, Express, gRPC, shutdown |
| [app.ts](../backend/src/app.ts) | Tạo services (DI thủ công), gắn middleware gRPC-Web, router, error handler |
| [routes/apiRoutes.ts](../backend/src/routes/apiRoutes.ts) | Toàn bộ endpoint REST |
| `controllers/*` | Lớp HTTP mỏng, gọi service |
| [middlewares/firebaseJwt.ts](../backend/src/middlewares/firebaseJwt.ts) | Xác minh Firebase idToken khi đăng nhập |
| [auth/sessionService.ts](../backend/src/auth/sessionService.ts) | Phiên cookie HttpOnly, `requireAuth`, kiểm tra Origin |
| [auth/authInviteService.ts](../backend/src/auth/authInviteService.ts) | Đăng nhập, mã mời kết bạn |
| [chat/chatService.ts](../backend/src/chat/chatService.ts) | Gửi, liệt kê, đánh dấu đọc tin, reaction, typing, tìm kiếm |
| [chat/conversationService.ts](../backend/src/chat/conversationService.ts) | Hội thoại, thành viên, link mời nhóm |
| [chat/mediaService.ts](../backend/src/chat/mediaService.ts) | Upload ảnh, URL có chữ ký |
| [calls/callService.ts](../backend/src/calls/callService.ts) | Vòng đời cuộc gọi, token LiveKit |
| [grpc/chatGrpc.ts](../backend/src/grpc/chatGrpc.ts) | gRPC server :9090 và cầu nối gRPC-Web trong Express |
| [grpc/chat.pb.ts](../backend/src/grpc/chat.pb.ts) | Codec Protobuf sinh từ [proto/chat.proto](../backend/proto/chat.proto) |
| [realtime/sseHub.ts](../backend/src/realtime/sseHub.ts) | Quản lý kết nối SSE, ghi thông báo, phát qua bus |
| [redis/bus.ts](../backend/src/redis/bus.ts) | Redis Pub/Sub và rate limit sliding window |
| [notifications/notificationService.ts](../backend/src/notifications/notificationService.ts) | Đọc và đánh dấu thông báo |
| `db/*` | Adapter PostgreSQL/SQL Server, migrate, seed |

### Frontend (`frontend/src/`)

| File | Vai trò |
| --- | --- |
| [App.tsx](../frontend/src/App.tsx) | State trung tâm: hội thoại, tin nhắn, SSE, đồng bộ, gửi tin |
| [api/apiClient.ts](../frontend/src/api/apiClient.ts) | Gọi REST (`fetch` + cookie) |
| [api/grpcChatClient.ts](../frontend/src/api/grpcChatClient.ts) | gRPC-Web tự viết: đóng khung, gọi `fetch`, đọc trailer |
| [api/sseClient.ts](../frontend/src/api/sseClient.ts) | EventSource và bảng ánh xạ event → handler |
| [auth/](../frontend/src/auth/) | Đăng nhập Firebase, thiết lập hồ sơ |
| [chat/](../frontend/src/chat/) | Sidebar, khung chat, modal thành viên và hành động |
| [calls/CallOverlay.tsx](../frontend/src/calls/CallOverlay.tsx) | Giao diện cuộc gọi bằng `livekit-client` |
| [components/](../frontend/src/components/) | Avatar, thông báo, hồ sơ, cài đặt, bản dịch |
