// Ties a placeholder user from the import to the account its person created by logging in.
//
// The import cannot know a person's OIDC `sub` before they log in, so it creates a placeholder
// (`sub` = planka:<id>) that owns their cards and comments. After their first login there are two
// rows for one person. `bind` moves everything the new row has to the placeholder, deletes
// the new row and gives the placeholder the real `sub`, so the history stays with one account.
// It runs by hand, never on login: the identity provider's email claim is not verified.
import type pg from 'pg'
import type { UserRow } from '../../server/auth.ts'
import { withTx, type Db } from '../../server/db.ts'
import { PLACEHOLDER } from './import.ts'

/**
 * `placeholder` and `user` are each an email or a username. The placeholder is one the import
 * created; the user is the account from the person's login.
 */
export async function bindUser(db: Db, placeholder: string, user: string, log: (line: string) => void): Promise<void> {
  await withTx(db, async (tx) => {
    const find = async (who: string, imported: boolean) => {
      const rows = (await tx.query<UserRow>(
        `select * from users where (lower(email) = lower($1) or username = $1) and (sub like '${PLACEHOLDER}%') = $2 order by id for update`,
        [who, imported],
      )).rows
      if (rows.length !== 1) {
        throw new Error(`Expected one ${imported ? 'imported placeholder' : 'logged-in user'} for ${who}, found ${rows.length}${imported ? '' : '. Has the person logged in yet?'}`)
      }
      return rows[0]
    }
    const keep = await find(placeholder, true)
    const drop = await find(user, false)

    for (const fk of await userReferences(tx)) {
      await tx.query('savepoint move')
      try {
        await tx.query(`update ${fk.table} set ${fk.column} = $1 where ${fk.column} = $2`, [keep.id, drop.id])
      } catch (err) {
        if ((err as { code?: string }).code !== '23505') throw err
        // Both rows hold the same membership or follow: the placeholder's copy stays.
        await tx.query('rollback to savepoint move')
        const others = fk.key.filter((c) => c !== fk.column)
        const same = others.map((c) => `d.${c} = k.${c}`).join(' and ') || 'true'
        await tx.query(
          `delete from ${fk.table} d where d.${fk.column} = $2 and exists (select 1 from ${fk.table} k where k.${fk.column} = $1 and ${same})`,
          [keep.id, drop.id],
        )
        await tx.query(`update ${fk.table} set ${fk.column} = $1 where ${fk.column} = $2`, [keep.id, drop.id])
      }
      await tx.query('release savepoint move')
    }
    await tx.query('delete from users where id = $1', [drop.id])
    await tx.query(
      `update users set sub = $2, username = $3, name = $4, email = $5, avatar_url = $6, last_login_at = $7 where id = $1`,
      [keep.id, drop.sub, drop.username, drop.name, drop.email, drop.avatar_url, (drop as UserRow & { last_login_at: Date | null }).last_login_at],
    )
    log(`${placeholder}: user ${drop.id} merged into ${keep.id}, which now logs in as ${drop.username}`)
  })
}

interface UserFk {
  table: string
  column: string
  /** The table's primary key columns, to find duplicates after the move. */
  key: string[]
}

/** Every column that references users(id), read from the catalog so new tables are covered too. */
async function userReferences(tx: pg.PoolClient): Promise<UserFk[]> {
  const { rows } = await tx.query<{ tbl: string; col: string; pk: string[] | null }>(
    `select c.conrelid::regclass::text as tbl, a.attname as col,
            (select array_agg(pa.attname::text order by pa.attnum) from pg_constraint p
               join pg_attribute pa on pa.attrelid = p.conrelid and pa.attnum = any(p.conkey)
              where p.conrelid = c.conrelid and p.contype = 'p') as pk
       from pg_constraint c
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = 'users'::regclass and cardinality(c.conkey) = 1
      order by 1, 2`,
  )
  return rows.map((r) => ({ table: r.tbl, column: r.col, key: r.pk ?? [] }))
}
