import { createRequire } from 'node:module';
import type { DbAdapter, DbClient, QueryResult, QueryResultRow } from './types.js';

interface SqlRequest {
  input(name: string, value: unknown): void;
  query<T>(statement: string): Promise<{ recordset?: T[]; rowsAffected: number[] }>;
  batch(statement: string): Promise<unknown>;
}

interface SqlConnection {
  request(): SqlRequest;
}

interface SqlPool extends SqlConnection {
  connect(): Promise<SqlPool>;
  close(): Promise<void>;
}

interface SqlTransaction extends SqlConnection {
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

interface SqlDriver {
  ConnectionPool: new (config: string | { connectionString: string; connectionTimeout: number }) => SqlPool;
  Transaction: new (pool: SqlPool) => SqlTransaction;
}

export class SqlServerAdapter implements DbAdapter {
  readonly dialect = 'sqlserver';
  private readonly driver: SqlDriver;
  private readonly pool: SqlPool;
  private connection?: Promise<SqlPool>;

  constructor(connectionString: string) {
    if (!connectionString.trim()) throw new Error('SQLSERVER_CONNECTION_STRING is required.');
    const load = createRequire(import.meta.url);
    const integrated = /(?:^|;)\s*(?:trusted_connection|integrated security)\s*=\s*(?:true|yes|sspi)\s*(?:;|$)/i
      .test(connectionString);
    const moduleName = integrated ? 'mssql/msnodesqlv8' : 'mssql';
    try {
      load.resolve(moduleName);
      if (integrated) load.resolve('msnodesqlv8');
    } catch {
      throw new Error(`Install the SQL Server driver in backend: npm install ${integrated ? 'mssql msnodesqlv8' : 'mssql'}`);
    }
    this.driver = load(moduleName) as SqlDriver;
    const odbcConnectionString = /(?:^|;)\s*driver\s*=/i.test(connectionString)
      ? connectionString
      : `Driver={ODBC Driver 18 for SQL Server};${connectionString}`;
    this.pool = new this.driver.ConnectionPool(integrated
      ? { connectionString: odbcConnectionString, connectionTimeout: 5000 }
      : connectionString);
  }

  private connect(): Promise<SqlPool> {
    this.connection ??= this.pool.connect().catch((error: unknown) => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }

  private async execute<T extends QueryResultRow>(
    connection: SqlConnection,
    text: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> {
    const request = connection.request();
    const bound = new Set<number>();
    const statement = text.replace(/\$(\d+)\b/g, (_, position: string) => {
      const index = Number(position) - 1;
      if (index < 0 || index >= params.length) throw new Error(`SQL parameter $${position} is missing.`);
      const name = `henParam${position}`;
      if (!bound.has(index)) {
        const value = params[index];
        request.input(name, Array.isArray(value) ? JSON.stringify(value) : value ?? null);
        bound.add(index);
      }
      return `@${name}`;
    });
    const result = await request.query<T>(statement);
    return {
      rows: result.recordset ?? [],
      rowCount: result.recordset?.length ?? result.rowsAffected[0] ?? 0,
    };
  }

  async query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    return this.execute<T>(await this.connect(), text, params);
  }

  async exec(text: string): Promise<void> {
    await (await this.connect()).request().batch(text);
  }

  async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    const transaction = new this.driver.Transaction(await this.connect());
    await transaction.begin();
    try {
      const result = await fn({
        dialect: this.dialect,
        query: <R extends QueryResultRow>(text: string, params?: unknown[]) =>
          this.execute<R>(transaction, text, params),
      });
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.connection) await this.pool.close();
  }
}
