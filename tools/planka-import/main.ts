// planka-import: moves a Planka 2.x board into schnipsel. See README.md in this folder.
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { createPool, migrate } from '../../server/db.ts'
import { bindUser } from './bind.ts'
import { parseDump } from './dump.ts'
import { CountMismatch, mismatches, runImport } from './import.ts'
import { buildPlan, type Counts, type Plan } from './planka.ts'

const USAGE = `Usage:
  node tools/planka-import/main.ts import --dump planka.sql --files <attachments dir> --key KEY [options]
  node tools/planka-import/main.ts bind --placeholder <email|username> --user <email|username>

import options:
  --key KEY               schnipsel key for the only Planka project, or "Project name=KEY" per project
  --sub <email>=<sub>     use this OIDC sub for the Planka user with that email (repeatable)
  --dry-run               read and check everything, print the plan's counts, write nothing
  --allow-existing        import even though schnipsel already has projects (keys must be free)

Environment: DATABASE_URL and DATA_DIR of the schnipsel instance.`

function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}

function printCounts(source: Counts, target?: Counts) {
  const rows = (Object.keys(source) as (keyof Counts)[]).map((k) => [k, String(source[k]), target ? String(target[k]) : '', target && source[k] !== target[k] ? '  <-- differs' : ''])
  console.log(`${'what'.padEnd(20)}${'planka'.padStart(8)}${target ? 'schnipsel'.padStart(11) : ''}`)
  for (const [k, s, t, flag] of rows) console.log(`${k.padEnd(20)}${s.padStart(8)}${target ? t.padStart(11) : ''}${flag}`)
}

function printPlan(plan: Plan) {
  for (const p of plan.projects) {
    console.log(`${p.key}  "${p.name}": ${p.boards.length} board(s), ${p.cards.length} cards, ${p.members.length} members`)
    for (const b of p.boards) console.log(`  board "${b.name}": ${b.columns.map((c) => `${c.name} (${c.category})`).join(', ')}`)
  }
  for (const n of plan.notes) console.log(n)
  const skipped = Object.entries(plan.skipped)
  if (skipped.length) console.log(`Not imported: ${skipped.map(([k, n]) => `${n} ${k}`).join('; ')}`)
}

async function main(argv: string[]) {
  const [command, ...rest] = argv
  const { values } = parseArgs({
    args: rest,
    options: {
      dump: { type: 'string' },
      files: { type: 'string' },
      key: { type: 'string', multiple: true },
      sub: { type: 'string', multiple: true },
      placeholder: { type: 'string' },
      user: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'allow-existing': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help || !command) {
    console.log(USAGE)
    return 0
  }

  if (command === 'bind') {
    if (!values.placeholder || !values.user) throw new Error('bind needs --placeholder and --user')
    const db = createPool(env('DATABASE_URL'))
    try {
      await bindUser(db, values.placeholder, values.user, console.log)
    } finally {
      await db.end()
    }
    return 0
  }

  if (command !== 'import') throw new Error(`Unknown command ${command}\n\n${USAGE}`)
  if (!values.dump || !values.files) throw new Error('import needs --dump and --files')
  const keys = new Map<string, string>()
  for (const k of values.key ?? []) {
    const i = k.lastIndexOf('=')
    const [name, key] = i < 0 ? ['', k] : [k.slice(0, i), k.slice(i + 1)]
    if (!/^[A-Z][A-Z0-9]{1,9}$/.test(key)) throw new Error(`Key ${key}: 2 to 10 of A-Z and 0-9, starting with a letter`)
    keys.set(name, key)
  }
  const subs = new Map<string, string>()
  for (const s of values.sub ?? []) {
    const i = s.indexOf('=')
    if (i < 1) throw new Error(`--sub ${s}: expected <email>=<sub>`)
    subs.set(s.slice(0, i).trim().toLowerCase(), s.slice(i + 1).trim())
  }

  const plan = buildPlan(parseDump(await readFile(values.dump, 'utf8')), { keys })
  printPlan(plan)
  if (values['dry-run']) {
    // Read every attachment once, so a missing file shows up before the real run.
    const { access } = await import('node:fs/promises')
    const { resolve } = await import('node:path')
    const missing: string[] = []
    for (const a of plan.projects.flatMap((p) => p.cards.flatMap((c) => c.attachments))) {
      await access(resolve(values.files, a.file)).catch(() => missing.push(a.file))
    }
    printCounts(plan.source)
    if (missing.length) throw new Error(`Missing attachment files:\n  ${missing.join('\n  ')}`)
    console.log('Dry run: nothing written.')
    return 0
  }

  const db = createPool(env('DATABASE_URL'))
  try {
    await migrate(db)
    const result = await runImport(plan, {
      db,
      dataDir: env('DATA_DIR'),
      files: values.files,
      subs,
      allowExisting: !!values['allow-existing'],
      log: console.log,
    }).catch((err: unknown) => {
      if (!(err instanceof CountMismatch)) throw err
      printCounts(plan.source, err.target)
      console.error(`${err.message}:\n  ${mismatches(plan.source, err.target).join('\n  ')}`)
      return null
    })
    if (!result) return 2
    for (const u of result.users) console.log(`user ${u.planka} -> ${u.schnipsel} (${u.how === 'created' ? 'placeholder, run bind after their first login' : `matched by ${u.how}`})`)
    printCounts(plan.source, result.target)
    console.log('Import committed; all counts match.')
    return 0
  } finally {
    await db.end()
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: Error) => {
    console.error(err.message)
    process.exit(1)
  },
)
