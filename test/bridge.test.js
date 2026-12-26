import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../host.js'

test('the existing bridge accepts only project requests and rejects retired operations', async t => {
  const root = mkdtempSync(join(tmpdir(), 'project-bridge-'))
  t.after(async () => { await close?.(); rmSync(root, { recursive: true, force: true }) })
  let route, close
  const ctx = {
    sessionProjections: { async register(unit) { assert.equal(unit.key, 'dk-dsh-project.thread') } },
    connection: { fetch: { register(r) { route = r } } },
    inject([name], fn) { if (name === 'connection') fn(this) },
    effect(fn) { const stop = fn(); if (typeof stop === 'function') close = stop },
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
  assert.equal((await call('project', { op: 'snapshot' }, '0')).status, 403)
  const snapshot = await call('project', { op: 'snapshot' })
  assert.equal(snapshot.status, 200)
  assert.deepEqual((await snapshot.json()).result.records, [])
  for (const action of ['poll', 'list', 'open', 'patch', 'read', 'restoreVersion', 'writeState', 'readState', 'exportFile', 'delete']) {
    const res = await call(action)
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.message, `不支持的操作：${action}`)
  }
  const panorama = await call('project', { op: 'panorama' })
  assert.equal(panorama.status, 400)
  assert.equal((await panorama.json()).error.message, '不支持的项目操作')
})
