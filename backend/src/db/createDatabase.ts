import type { AppConfig } from '../config/env.js';
import { PgPoolAdapter } from './pool.js';
import { SqlServerAdapter } from './sqlServer.js';

export function createDatabase(config: AppConfig) {
  return config.databaseEngine === 'sqlserver'
    ? new SqlServerAdapter(config.sqlServerConnectionString)
    : new PgPoolAdapter(config.databaseUrl);
}
