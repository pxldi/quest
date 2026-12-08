// The contract and the server must not drift: every route is in openapi.yaml and every
// operation in openapi.yaml is a route.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { parse } from 'yaml'
import { apiRoutes } from '../server/routes.ts'

test('openapi.yaml and the server routes list the same operations', async () => {
  const spec = parse(await readFile(new URL('../openapi.yaml', import.meta.url), 'utf8'))
  const documented = new Set<string>()
  for (const [path, item] of Object.entries<Record<string, unknown>>(spec.paths)) {
    for (const method of ['get', 'post', 'patch', 'put', 'delete']) {
      if (item[method]) documented.add(`${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`)
    }
  }
  // /live is a WebSocket upgrade handled outside the router.
  documented.delete('GET /live')
  const served = new Set(apiRoutes().routes.map((r) => `${r.method} ${r.path}`))
  assert.deepEqual([...served].filter((x) => !documented.has(x)).sort(), [], 'routes missing from openapi.yaml')
  assert.deepEqual([...documented].filter((x) => !served.has(x)).sort(), [], 'documented but not served')
})

test('every operation has an operationId and every $ref resolves', async () => {
  const text = await readFile(new URL('../openapi.yaml', import.meta.url), 'utf8')
  const spec = parse(text)
  for (const [path, item] of Object.entries<Record<string, any>>(spec.paths)) {
    for (const [method, op] of Object.entries<any>(item)) {
      if (method === 'parameters') continue
      assert.ok(op.operationId, `${method} ${path} has no operationId`)
    }
  }
  for (const [, ref] of text.matchAll(/\$ref: '#\/([^']+)'/g)) {
    const target = ref.split('/').reduce<any>((o, k) => o?.[k], spec)
    assert.ok(target, `unresolved $ref #/${ref}`)
  }
})
