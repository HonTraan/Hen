#!/usr/bin/env bash
set -euo pipefail
BACKUP_FILE="${1:?Cách dùng: $0 <file-backup>}"
if [[ "$BACKUP_FILE" == *.dump ]]; then
  pg_restore --single-transaction --clean --if-exists --no-owner --no-privileges --dbname="${DATABASE_URL:?Cần đặt DATABASE_URL}" -- "$BACKUP_FILE"
else
  psql -X --single-transaction -v ON_ERROR_STOP=1 --dbname="${DATABASE_URL:?Cần đặt DATABASE_URL}" --file="$BACKUP_FILE"
fi
echo "Đã khôi phục thành công từ: ${BACKUP_FILE}"
