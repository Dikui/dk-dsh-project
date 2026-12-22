import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../host.js'

test('Canvas uses a shared /api POST route for list, open and poll', async t => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-bridge-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let route
  const ctx = {
    sessionProjections: { async register(unit) { assert.equal(unit.key, 'dk-dsh-canvas.thread') } },
    connection: { fetch: { register(r) { route = r } } },
    inject([name], fn) { if (name === 'connection') fn(this) },
    effect(fn) { fn() },
  }
  await apply(ctx, { root })
  assert.equal(route.path, '/api/dk-dsh-canvas/dispatch')
  assert.deepEqual(route.methods, ['POST'])
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(client.includes(`BRIDGE_URL = '${route.path}'`))
  const call = async (action, input = {}, marker = '1') => route.fetch(new Request('http://example.test' + route.path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dk-dsh-canvas': marker, origin: 'http://example.test' },
    body: JSON.stringify({ action, input }),
  }))
  assert.equal((await call('list', {}, '0')).status, 403)
  for (const action of ['list', 'open', 'poll', 'list']) {
    const res = await call(action, action === 'open' ? { docId: 'sample', filename: 'sample.html', content: '<html><body>Sample</body></html>' } : {})
    const data = await res.json()
    assert.equal(res.status, 200, JSON.stringify(data.error))
    assert.equal(data.ok, true)
  }
  assert.equal((await (await call('list')).json()).result.items.length, 1)
})
