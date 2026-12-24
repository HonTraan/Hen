# Hẹn — Hướng dẫn chạy Front-end và Back-end

Ứng dụng nhắn tin & gọi thoại/video tiếng Việt cho nhóm 20–30 người dùng thử.

## Cấu trúc dự án

```text
hen/
├── frontend/                  # React + TypeScript + Vite + Tailwind
│   ├── src/
│   │   ├── auth/              # Đăng nhập Firebase Google, Facebook hoặc email/mật khẩu
│   │   ├── chat/              # Danh sách hội thoại, tin nhắn, ảnh, thành viên
│   │   ├── calls/             # Chuông gọi, phòng gọi LiveKit, mic & camera
│   │   ├── api/               # REST, gRPC-Web, SSE và mã Protobuf được sinh (chat.pb.ts)
│   │   └── components/        # Thành phần giao diện dùng chung
│   ├── .env.example
│   └── package.json
├── backend/                   # Node.js + Express + gRPC + PostgreSQL + Redis
│   ├── src/
│   │   ├── auth/              # Kiểm tra token Firebase, phiên HttpOnly, mã mời
│   │   ├── chat/              # Hội thoại, phân quyền, tin nhắn và ảnh
│   │   ├── calls/             # Vòng đời cuộc gọi và JWT LiveKit
│   │   ├── realtime/          # Luồng SSE và phân phối sự kiện
│   │   ├── grpc/              # Máy chủ gRPC HTTP/2, cầu nối gRPC-Web và chat.pb.ts
│   │   ├── db/                # PostgreSQL pool, giao dịch, runner migration/seed
│   │   └── redis/             # Kết nối Redis, rate limit và Pub/Sub
│   ├── proto/chat.proto       # Hợp đồng Protobuf dùng cho cả hai phía
│   ├── migrations/            # Toàn bộ file SQL PostgreSQL rõ ràng
│   ├── scripts/               # gen-proto.mjs và script sao lưu/khôi phục PostgreSQL
│   ├── tests/                 # Kiểm thử tích hợp Vitest trên PostgreSQL
│   ├── .env.example
│   └── package.json
└── envoy/envoy.yaml           # Cấu hình Envoy chạy riêng chuyển gRPC-Web về backend
```

## 1. Chuẩn bị SQL Server và Redis

1. Cài Node.js 22 trở lên và chạy Redis. Dùng database `hen_chat_sqlserver` hiện có hoặc tạo database mới trong SSMS khi cài lần đầu. SQL Server cần compatibility level từ 130 để dùng `OPENJSON`.
2. Từ `backend/`, chạy `npm install`. Với Windows Authentication, cài Microsoft ODBC Driver 18 for SQL Server và chạy backend bằng tài khoản Windows có quyền trên database.
3. Khi cài mới, sao chép `backend/.env.example` thành `backend/.env` và điền `SQLSERVER_CONNECTION_STRING`. Ví dụ với Windows Authentication, dùng `Server=localhost;Database=hen_chat_sqlserver;Trusted_Connection=Yes;Encrypt=Yes;` và chứng chỉ TLS được máy tin cậy. Đặt `REDIS_URL` theo nơi chạy Redis.
4. Chạy `npm run db:migrate` khi khởi tạo. Chỉ chạy `npm run db:seed` nếu cần dữ liệu demo cho database mới. Khi dùng lại database hiện có, giữ thư mục ảnh và các khóa phiên, khóa ký URL để duy trì phiên và file.

Với production, đặt `MEDIA_SIGNING_SECRET` thành khóa ngẫu nhiên riêng dài tối thiểu 32 ký tự.

## 2. Chạy phát triển (2 terminal riêng biệt)

**Terminal 1 — Back-end (HTTP `:4000`, gRPC `:9090`):**

```bash
cd backend
npm run dev
```

**Terminal 2 — Front-end (Vite `:5173`):**

```bash
cd frontend
npm install
npm run dev
```

Mở trình duyệt tại `http://localhost:5173`. Khi dùng [cấu hình Envoy](./envoy/envoy.yaml), đặt Envoy và backend trên cùng máy. gRPC nội bộ chỉ lắng nghe tại `127.0.0.1`. Trình duyệt dùng gRPC-Web qua Envoy hoặc qua cổng HTTP của backend khi chạy Vite.

Đặt khóa LiveKit trong `backend/.env`. Nếu đã dùng khóa từ bản mẫu cũ, thay khóa trong LiveKit và cập nhật `backend/.env` trước khi triển khai.

## 3. Kiểm thử tự động

Để chạy trên SQL Server, đặt `SQLSERVER_TEST_CONNECTION_STRING` trỏ tới database trống có tên bắt đầu bằng `hen_test_`. Bộ test sẽ tạo bảng và dữ liệu kiểm thử trong database đó.

```bash
cd backend
npm test
```

## 4. Sao lưu & khôi phục

Dùng chức năng Backup và Restore của SQL Server trong SSMS.

Tạm dừng ghi dữ liệu khi sao lưu database và thư mục ảnh `MEDIA_STORAGE_DIR` (mặc định `backend/storage/media`). Giữ hai bản sao lưu cùng đợt và khôi phục cùng nhau để các ảnh đính kèm vẫn mở được. Diễn tập khôi phục vào database và thư mục ảnh riêng trước khi dùng trên dữ liệu thật.

Trên staging HTTPS:
1. Build front-end (`cd frontend && npm run build`) và back-end (`cd backend && npm run build`).
2. Đặt reverse proxy HTTPS (Nginx/Caddy) phía trước Envoy (`envoy/envoy.yaml`), tắt buffering cho `/api/events` (SSE), đảm bảo `COOKIE_SECURE=true` và `DEV_AUTH_BYPASS=false`.
3. Diễn tập sao lưu & khôi phục trước khi mời đợt 1 (5 người), rồi mở rộng 20–30 người.

## Đăng ký và thêm bạn

Bật Email/Password trong Firebase Authentication để dùng đăng ký và đăng nhập bằng tên đăng nhập. Khi đăng ký, nhập lại mật khẩu và có thể thêm email liên hệ. Tài khoản email cũ vẫn dùng email để đăng nhập. Tài khoản mới có thể đăng ký ngay. Để thêm bạn, mở mục mã mời trong danh sách hội thoại, tạo mã và gửi cho bạn bè. Người nhận đăng nhập rồi nhập mã để mở cuộc trò chuyện riêng. Mã chỉ dành cho một người nhận và hết hạn sau 14 ngày theo mặc định.

## Trạng thái tin nhắn

| Trạng thái | Khi nào hiển thị |
| --- | --- |
| Đang gửi… | React hiển thị tin nhắn văn bản tạm thời trong lúc chờ phản hồi từ `SendMessage`. |
| Đã gửi | Server lưu tin nhắn và xác nhận qua gRPC-Web. Nhãn này hiển thị khoảng một giây. |
| Chưa xem | Đã hết thời gian hiển thị “Đã gửi” và chưa có người nhận nào xác nhận đã đọc đến tin đó. |
| Đã xem | Ít nhất một người nhận đã đọc đến tin đó. Với chat nhóm, giao diện hiển thị thêm số người đã xem. |

[App.tsx](frontend/src/App.tsx) gộp tin nhắn tạm, phản hồi gRPC-Web và sự kiện SSE `message.new` bằng cặp `senderId` và `clientMessageId`. Khóa so sánh không phân biệt hoa thường, giúp giữ một bong bóng dù sự kiện SSE đến trước hay sau phản hồi gửi.

Khi người nhận mở hội thoại trong tab đang hiển thị, frontend gọi gRPC-Web `MarkRead` với ID tin nhắn mới nhất đã tải. [ChatService](backend/src/chat/chatService.ts) lưu mốc đọc rồi phát sự kiện SSE `conversation.read`. [ChatThread.tsx](frontend/src/chat/ChatThread.tsx) hiển thị “Đã xem” khi mốc đọc của người nhận lớn hơn hoặc bằng ID tin nhắn. Nếu xác nhận đọc đến trong lúc đang hiện “Đã gửi”, giao diện hiện “Đã xem” ngay.

## Tìm kiếm, mời nhóm và cuộc gọi

Nút **Tải tin cũ hơn** mở rộng lịch sử tại vị trí đang đọc. Nếu tải thất bại, ứng dụng hiện thông báo và bạn có thể bấm lại. Ô soạn tin được đặt lại khi chuyển sang cuộc trò chuyện khác.

Trong tiêu đề hội thoại có nút tìm tin nhắn và lịch sử gọi. Chủ nhóm tạo link mời một lần trong mục Thành viên. Link hết hạn sau 7 ngày. Nút chuông trong danh sách hội thoại mở lịch sử thông báo. Trong phòng gọi, dùng nút Thiết bị để chọn micro hoặc camera và nút màn hình để chia sẻ nếu trình duyệt hỗ trợ.

## Hồ sơ và cài đặt

- Bấm ảnh đại diện của bạn ở thanh hội thoại để mở **Hồ sơ & Cài đặt**. Bạn có thể chỉnh tên hiển thị, tên hồ sơ công khai, giới thiệu và ảnh đại diện bằng link HTTPS. Xóa link để dùng chữ cái đại diện. Đổi tên hồ sơ không đổi tên đăng nhập.
- Mở hồ sơ người khác từ ảnh đại diện trong chat riêng, tên người gửi trong nhóm hoặc danh sách thành viên. Email chỉ hiển thị trên hồ sơ của chính bạn.
- Chọn **Sáng**, **Tối** hoặc **Theo hệ thống**, và **Tiếng Việt** hoặc **English** trong màn hình đăng nhập hay phần cài đặt. Lựa chọn được lưu trên từng trình duyệt. Tin nhắn, tên nhóm và thông báo đã lưu giữ nguyên nội dung.
- Backend tự chạy migration 010_user_profiles khi khởi động. Nếu đang chạy bản cũ, build lại backend rồi khởi động lại để nạp API hồ sơ.

## Cập nhật tài liệu khi thay đổi mã

Trong mỗi lần cập nhật mã, rà soát README và cập nhật các mục bị ảnh hưởng, gồm tính năng, lệnh chạy, cơ sở dữ liệu và cách kiểm tra.

## Gọi thoại và video từ hai máy cùng Wi-Fi

Mở Hẹn bằng HTTPS trên cả hai máy để mỗi trình duyệt có thể xin quyền camera và micro. Địa chỉ HTTP nội bộ dùng được cho chat. Cổng backend chỉ cần truy cập qua Vite.

1. Cài [mkcert](https://github.com/FiloSottile/mkcert) trên máy chạy Hẹn. Trong PowerShell ở thư mục gốc, chạy các lệnh dưới đây. Thay IP bằng địa chỉ Wi-Fi hiện tại của máy.

```powershell
mkcert -install
$tls = Join-Path $env:LOCALAPPDATA "hen-dev-https"
New-Item -ItemType Directory -Force -Path $tls | Out-Null
mkcert -cert-file "$tls/hen.pem" -key-file "$tls/hen-key.pem" localhost 127.0.0.1 192.168.1.12
$env:HEN_HTTPS_CERT = "$tls/hen.pem"
$env:HEN_HTTPS_KEY = "$tls/hen-key.pem"
npm.cmd --prefix frontend run dev -- --host 0.0.0.0 --strictPort --configLoader native
```

2. Thêm `https://192.168.1.12:5173` vào `ALLOWED_ORIGINS` trong `backend/.env` và khởi động lại backend. Nếu dùng cả localhost qua HTTPS, thêm cả `https://localhost:5173`.
3. Trên máy thứ hai, tin cậy chứng chỉ CA công khai `rootCA.pem` từ máy tạo chứng chỉ, theo hướng dẫn của mkcert. Dùng `mkcert -CAROOT` để tìm file. Giữ khóa CA và khóa của máy chủ trên máy chạy Hẹn.
4. Mở `https://192.168.1.12:5173` trên hai máy. Đăng nhập bằng hai tài khoản, gọi video và chọn **Cho phép** camera/micro trên từng máy. Nếu trình duyệt cảnh báo chứng chỉ, kiểm tra lại IP và chuỗi tin cậy trước khi thử gọi.
