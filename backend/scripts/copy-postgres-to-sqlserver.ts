import { loadConfig } from '../src/config/env.js';
import { PgPoolAdapter } from '../src/db/pool.js';
import { SqlServerAdapter } from '../src/db/sqlServer.js';
import type { DbClient, QueryResultRow } from '../src/db/types.js';

// Insert referenced records before the rows that point to them.
const tables = {
  users: 'id firebase_uid auth_provider username display_name avatar_url email is_active created_at updated_at bio',
  invite_codes: 'id code note created_by used_by used_at expires_at created_at',
  user_sessions: 'id user_id token_hash user_agent ip_address expires_at revoked_at last_seen_at created_at',
  conversations: 'id kind title direct_key owner_id last_message_id last_message_at created_at updated_at',
  conversation_members: 'conversation_id user_id role last_read_message_id joined_at removed_at removed_by',
  media_objects: 'id conversation_id uploader_id storage_key mime_type byte_size sha256 width height created_at',
  messages: 'id conversation_id sender_id client_message_id kind body media_id created_at',
  calls: 'id conversation_id initiated_by livekit_room call_type status max_participants ring_expires_at started_at ended_at end_reason created_at',
  call_participants: 'call_id user_id state joined_at left_at updated_at',
  group_invites: 'token_hash conversation_id created_by expires_at used_by',
  notifications: 'id user_id conversation_id message created_at read_at',
  message_reactions: 'message_id user_id emoji',
} as const;

const triggers = {
  users: 'trg_users_updated_at',
  conversations: 'trg_conversations_updated_at',
  messages: 'trg_messages_sync_conversation',
  call_participants: 'trg_call_participants_updated_at',
} as const;

async function* readRows(source: DbClient, sql: string): AsyncGenerator<QueryResultRow[]> {
  await source.query(`DECLARE hen_copy_rows NO SCROLL CURSOR FOR ${sql}`);
  while (true) {
    const { rows } = await source.query('FETCH FORWARD 100 FROM hen_copy_rows');
    if (!rows.length) break;
    yield rows;
  }
  await source.query('CLOSE hen_copy_rows');
}

async function copyTable(source: DbClient, target: DbClient, table: keyof typeof tables): Promise<bigint> {
  const columns = tables[table].split(' ');
  const projection = columns.map((column) => column.endsWith('_at')
    ? `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS ${column}`
    : column);
  const identity = table === 'messages' || table === 'notifications';
  if (identity) await target.query(`SET IDENTITY_INSERT dbo.${table} ON`);

  let copied = 0n;
  for await (const rows of readRows(source, `SELECT ${projection.join(', ')} FROM public.${table}`)) {
    const params = rows.flatMap((row) => columns.map((column) => row[column]));
    const values = rows.map((_, rowIndex) => {
      const placeholders = columns.map((_, columnIndex) => `$${rowIndex * columns.length + columnIndex + 1}`);
      return `(${placeholders.join(', ')})`;
    });
    await target.query(`INSERT INTO dbo.${table} (${columns.map((column) => `[${column}]`).join(', ')})
      VALUES ${values.join(', ')}`, params);
    copied += BigInt(rows.length);
  }

  if (identity) {
    await target.query(`SET IDENTITY_INSERT dbo.${table} OFF`);
    // Keep future IDs above PostgreSQL's sequence even when its newest rows were deleted.
    const { rows } = await source.query<{ last_value: string; is_called: boolean }>(
      `SELECT last_value, is_called FROM public.${table}_id_seq`,
    );
    if (rows[0].is_called) {
      const last = BigInt(rows[0].last_value);
      const { rows: targetIds } = await target.query<{ id: string }>(
        `SELECT CONVERT(varchar(30), IDENT_CURRENT('dbo.${table}')) AS id`,
      );
      if (BigInt(targetIds[0].id) <= last) {
        await target.query(`DBCC CHECKIDENT ('dbo.${table}', RESEED, ${copied ? last : last + 1n}) WITH NO_INFOMSGS`);
      }
    }
  }

  const { rows } = await target.query<{ count: string }>(
    `SELECT CONVERT(varchar(30), COUNT_BIG(*)) AS count FROM dbo.${table}`,
  );
  const { rows: sourceRows } = await source.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM public.${table}`,
  );
  if (BigInt(rows[0].count) !== copied || BigInt(sourceRows[0].count) !== copied) {
    throw new Error(`Count mismatch for ${table}`);
  }
  return copied;
}

async function main(): Promise<void> {
  if (process.argv[2] !== '--copy') {
    throw new Error('Stop application writers, apply the SQL Server schema, then rerun with --copy.');
  }
  const { databaseUrl } = loadConfig();
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the PostgreSQL source.');
  const destination = process.env.SQLSERVER_CONNECTION_STRING;
  if (!destination) throw new Error('Set SQLSERVER_CONNECTION_STRING to the empty SQL Server target.');
  const source = new PgPoolAdapter(databaseUrl);
  const target = new SqlServerAdapter(destination);
  const tableNames = Object.keys(tables) as (keyof typeof tables)[];

  try {
    const results = await source.withTransaction(async (snapshot) => {
      await snapshot.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return target.withTransaction(async (tx) => {
        for (const table of tableNames) {
          const result = await tx.query(`SELECT TOP (1) 1 AS present FROM dbo.${table} WITH (TABLOCKX, HOLDLOCK)`);
          if (result.rows.length) throw new Error(`Target is not empty: dbo.${table}`);
        }
        for (const [table, trigger] of Object.entries(triggers)) {
          await tx.query(`DISABLE TRIGGER dbo.${trigger} ON dbo.${table}`);
        }
        const counts = new Map<string, bigint>();
        for (const table of tableNames) counts.set(table, await copyTable(snapshot, tx, table));

        for await (const rows of readRows(snapshot,
          'SELECT id, reply_to_id FROM public.messages WHERE reply_to_id IS NOT NULL')) {
          for (const row of rows) {
            const result = await tx.query(
              'UPDATE dbo.messages SET reply_to_id = $1 WHERE id = $2',
              [row.reply_to_id, row.id],
            );
            if (result.rowCount !== 1) throw new Error('Failed to preserve a message reply.');
          }
        }
        for (const [table, trigger] of Object.entries(triggers)) {
          await tx.query(`ENABLE TRIGGER dbo.${trigger} ON dbo.${table}`);
        }
        return counts;
      });
    });
    for (const [table, count] of results) console.log(`${table}: ${count} rows verified`);
  } finally {
    await Promise.allSettled([source.close(), target.close()]);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
