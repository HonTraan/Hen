# Tài liệu & Script PostgreSQL cho **Hẹn**

Toàn bộ cấu trúc cơ sở dữ liệu PostgreSQL được lưu rõ ràng tại `backend/migrations/` để bạn dễ kiểm tra, chỉnh sửa và chạy trực tiếp bằng `psql` hoặc qua `npm run db:migrate`.

1. [001_schema.sql](./001_schema.sql) — 10 bảng cốt lõi (`schema_migrations`, `users`, `invite_codes`, `user_sessions`, `conversations`, `conversation_members`, `media_objects`, `messages`, `calls`, `call_participants`).
2. [002_indexes_and_constraints.sql](./002_indexes_and_constraints.sql) — Index tìm kiếm username, partial index cho phiên/mã mời/thành viên/cuộc gọi.
3. [003_functions_and_views.sql](./003_functions_and_views.sql) — Trigger `set_updated_at()`, `sync_conversation_last_message()`, view `v_conversation_unread_counts` và `v_active_sessions`.
4. [004_seed_dev.sql](./004_seed_dev.sql) — 5 mã mời dùng thử ban đầu (`HEN-MOI-0001`..`0005`).

## Chạy thủ công bằng `psql`

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/migrations/001_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/migrations/002_indexes_and_constraints.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/migrations/003_functions_and_views.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/migrations/004_seed_dev.sql
```

## Sao lưu & Khôi phục

Xem `backend/scripts/pg-backup.ps1`, `backend/scripts/pg-restore.ps1`, `backend/scripts/pg-backup.sh`, `backend/scripts/pg-restore.sh`.
