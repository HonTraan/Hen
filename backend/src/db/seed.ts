import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/env.js';
import { runSeed } from './migrate.js';
import { createDatabase } from './createDatabase.js';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = loadConfig();
  const db = createDatabase(config);
  const migrationsDir = path.join(config.backendRoot, 'migrations');
  runSeed(db, migrationsDir)
    .then(() => {
      console.log('Đã nạp dữ liệu mã mời thử nghiệm từ backend/migrations/004_seed_dev.sql');
    })
    .finally(() => db.close());
}
