export interface QueryResultRow {
  [column: string]: unknown;
}

export interface QueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number | null;
}

export interface DbClient {
  readonly dialect?: 'postgres' | 'sqlserver';
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
}

export interface DbAdapter extends DbClient {
  withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  exec?(sql: string): Promise<void>;
  close(): Promise<void>;
}
