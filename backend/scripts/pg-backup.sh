#!/usr/bin/env bash
set -euo pipefail
OUTPUT_DIR="${1:-backups}"
mkdir -p "$OUTPUT_DIR"
OUT_FILE="${OUTPUT_DIR}/hen_backup_$(date +%Y%m%d_%H%M%S).dump"
pg_dump --format=custom --no-owner --no-privileges --dbname="${DATABASE_URL:?Cần đặt DATABASE_URL}" --file="$OUT_FILE"
echo "Hoàn tất sao lưu: ${OUT_FILE}"
