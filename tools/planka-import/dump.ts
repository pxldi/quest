// Reads the table data out of a plain-format pg_dump (`pg_dump -Fp`, the default). Only the COPY
// blocks matter: each starts with `COPY schema.table (col, ...) FROM stdin;`, holds one
// tab-separated row per line in PostgreSQL's text format, and ends with `\.`.

export type Row = Record<string, string | null>
export type Tables = Map<string, Row[]>

const COPY_RE = /^COPY (?:"?[\w]+"?\.)?"?([\w]+)"? \((.*)\) FROM stdin;$/

export function parseDump(text: string): Tables {
  const tables: Tables = new Map()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = COPY_RE.exec(lines[i])
    if (!m) continue
    const columns = m[2].split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
    const rows: Row[] = []
    for (i++; i < lines.length && lines[i] !== '\\.'; i++) {
      const fields = lines[i].split('\t')
      if (fields.length !== columns.length) throw new Error(`${m[1]}: line ${i + 1} has ${fields.length} fields, expected ${columns.length}`)
      const row: Row = {}
      columns.forEach((c, j) => (row[c] = fields[j] === '\\N' ? null : unescape(fields[j])))
      rows.push(row)
    }
    if (i >= lines.length) throw new Error(`${m[1]}: the COPY block has no end marker`)
    tables.set(m[1], rows)
  }
  return tables
}

const SIMPLE: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' }

/** Undoes the text format's backslash escapes. A field is UTF-8 text, so bytes are decoded as such. */
function unescape(s: string): string {
  if (!s.includes('\\')) return s
  const bytes: number[] = []
  const enc = new TextEncoder()
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch !== '\\' || i + 1 === s.length) {
      // Copy the whole code point, which may be two UTF-16 units.
      const cp = s.codePointAt(i)!
      const str = String.fromCodePoint(cp)
      bytes.push(...enc.encode(str))
      i += str.length - 1
      continue
    }
    const next = s[++i]
    if (next in SIMPLE) bytes.push(SIMPLE[next].charCodeAt(0))
    else if (next >= '0' && next <= '7') {
      let oct = next
      while (oct.length < 3 && s[i + 1] >= '0' && s[i + 1] <= '7') oct += s[++i]
      bytes.push(parseInt(oct, 8))
    } else if (next === 'x' && /[0-9a-fA-F]/.test(s[i + 1] ?? '')) {
      let hex = s[++i]
      if (/[0-9a-fA-F]/.test(s[i + 1] ?? '')) hex += s[++i]
      bytes.push(parseInt(hex, 16))
    } else bytes.push(...enc.encode(next))
  }
  return Buffer.from(bytes).toString('utf8')
}

/** Planka stores `timestamp without time zone` in UTC. */
export function utc(v: string | null): Date | null {
  if (v === null) return null
  const d = new Date(`${v.replace(' ', 'T')}Z`)
  if (Number.isNaN(d.getTime())) throw new Error(`Not a timestamp: ${v}`)
  return d
}
