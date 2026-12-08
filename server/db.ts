import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

// int8 (event ids, counts) as numbers: none of them come near 2^53.
pg.types.setTypeParser(20, (v) => Number(v))
// date (due) stays a YYYY-MM-DD string instead of a local-midnight Date.
pg.types.setTypeParser(1082, (v) => v)

export type Db = pg.Pool
export type Tx = pg.PoolClient | pg.Pool

export function createPool(databaseUrl: string | undefined): Db {
  // Without DATABASE_URL, pg reads PGHOST, PGUSER, PGPASSWORD and PGDATABASE.
  return new pg.Pool({ connectionString: databaseUrl, max: 10 })
}

/** Runs fn in a transaction; `after` callbacks run only once it has committed. */
export async function withTx<T>(db: Db, fn: (tx: pg.PoolClient, after: (cb: () => void) => void) => Promise<T>): Promise<T> {
  const client = await db.connect()
  const callbacks: (() => void)[] = []
  try {
    await client.query('begin')
    const result = await fn(client, (cb) => callbacks.push(cb))
    await client.query('commit')
    for (const cb of callbacks) cb()
    return result
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

const MIGRATIONS = new URL('./migrations/', import.meta.url)

/** Applies the .sql files in server/migrations that have not run yet, in name order. */
export async function migrate(db: Db): Promise<string[]> {
  const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort()
  const applied: string[] = []
  await withTx(db, async (tx) => {
    // Two replicas starting at once must not both migrate.
    await tx.query('select pg_advisory_xact_lock(7243001)')
    await tx.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
    const done = new Set((await tx.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name))
    for (const file of files) {
      if (done.has(file)) continue
      await tx.query(await readFile(new URL(file, MIGRATIONS), 'utf8'))
      await tx.query('insert into schema_migrations (name) values ($1)', [file])
      applied.push(file)
    }
  })
  return applied
}
