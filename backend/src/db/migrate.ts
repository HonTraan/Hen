import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/env.js';
import { createDatabase } from './createDatabase.js';
import type { DbAdapter } from './types.js';

const MIGRATION_FILES = [
  { version: '001_schema', file: '001_schema.sql', description: 'Khởi tạo các bảng cốt lõi cho Hẹn' },
  {
    version: '002_indexes_and_constraints',
    file: '002_indexes_and_constraints.sql',
    description: 'Tạo index và partial unique constraint',
  },
  {
    version: '003_functions_and_views',
    file: '003_functions_and_views.sql',
    description: 'Tạo trigger updated_at, đồng bộ tin nhắn cuối và view unread',
  },
  { version: '005_password_auth', file: '005_password_auth.sql', description: 'Cho phép đăng nhập bằng email và mật khẩu' },
  { version: '006_message_search', file: '006_message_search.sql', description: 'Chỉ mục tìm kiếm nội dung tin nhắn' },
  { version: '007_group_invites', file: '007_group_invites.sql', description: 'Link mời tham gia nhóm' },
  { version: '008_notifications', file: '008_notifications.sql', description: 'Lịch sử thông báo theo tài khoản' },
  { version: '009_message_interactions', file: '009_message_interactions.sql', description: 'Trả lời và cảm xúc tin nhắn' },
  { version: '010_user_profiles', file: '010_user_profiles.sql', description: 'Giới thiệu hồ sơ cá nhân' },
];

export async function runMigrations(db: DbAdapter, migrationsDir: string): Promise<string[]> {
  if (db.dialect === 'sqlserver') {
    const sql = await fs.readFile(path.join(migrationsDir, '..', 'migrations-sqlserver', '001_schema.sql'), 'utf8');
    if (!db.exec) throw new Error('The SQL Server adapter must support SQL batches.');
    await db.exec(sql);
    return [];
  }
  const schemaSql = await fs.readFile(path.join(migrationsDir, '001_schema.sql'), 'utf8');
  if (db.exec) {
    await db.exec(schemaSql);
  } else {
    await db.query(schemaSql);
  }

  const applied: string[] = [];
  for (const item of MIGRATION_FILES) {
    const existing = await db.query<{ version: string }>(
      'SELECT version FROM schema_migrations WHERE version = $1',
      [item.version],
    );
    if (existing.rows.length > 0) continue;

    const content = await fs.readFile(path.join(migrationsDir, item.file), 'utf8');
    if (item.version !== '001_schema') {
      if (db.exec) {
        await db.exec(content);
      } else {
        await db.query(content);
      }
    }
    await db.query(
      'INSERT INTO schema_migrations (version, description) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
      [item.version, item.description],
    );
    applied.push(item.version);
  }
  return applied;
}

export async function runSeed(db: DbAdapter, migrationsDir: string): Promise<void> {
  if (db.dialect === 'sqlserver') {
    const sql = await fs.readFile(path.join(migrationsDir, '..', 'migrations-sqlserver', '002_seed_dev.sql'), 'utf8');
    if (!db.exec) throw new Error('The SQL Server adapter must support SQL batches.');
    await db.exec(sql);
    return;
  }
  const seedSql = await fs.readFile(path.join(migrationsDir, '004_seed_dev.sql'), 'utf8');
  if (db.exec) {
    await db.exec(seedSql);
  } else {
    await db.query(seedSql);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = loadConfig();
  const db = createDatabase(config);
  const migrationsDir = path.join(config.backendRoot, 'migrations');
  runMigrations(db, migrationsDir)
    .then((applied) => {
      console.log('Migration hoàn tất:', applied.length > 0 ? applied.join(', ') : 'đã cập nhật sẵn');
    })
    .finally(() => db.close());
}
