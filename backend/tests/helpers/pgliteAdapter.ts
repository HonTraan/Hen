import { PGlite } from '@electric-sql/pglite';
import type { DbAdapter, DbClient, QueryResult, QueryResultRow } from '../../src/db/types.js';

export class PgliteDbAdapter implements DbAdapter {
  private readonly pg: PGlite;

  constructor() {
    this.pg = new PGlite();
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> {
    const res = await this.pg.query<T>(text, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  }

  async exec(sql: string): Promise<void> {
    await this.pg.exec(sql);
  }

  async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    return await this.pg.transaction(async (pgliteTx) => {
      const tx: DbClient = {
        async query<R extends QueryResultRow = QueryResultRow>(
          text: string,
          params: unknown[] = [],
        ) {
          const res = await pgliteTx.query<R>(text, params);
          return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
        },
      };
      return await fn(tx);
    });
  }

  async close(): Promise<void> {
    await this.pg.close();
  }
}
