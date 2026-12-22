import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, ROUTE_PATH } from '../host.js'
import { canvasThread } from '../src/thread.js'

// Exercise the real bridge and agent tools with only Cordis registration replaced.
async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-workbench-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = {}
  let route
  const ctx = {
    sessionProjections: { register: async unit => assert.equal(unit, canvasThread) },
    inject: ([name], run) => { if (ctx[name]) run(ctx) }, effect: fn => fn(),
    connection: { fetch: { register: config => { route = config } } },
    tools: { register: tool => { tools[tool.name] = tool } },
  }
  await apply(ctx, { root })
  assert.equal(route.path, ROUTE_PATH)
  async function call(action, input) {
    const response = await route.fetch(new Request('https://example.invalid' + route.path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dk-dsh-canvas': '1' }, body: JSON.stringify({action, input}),
    }))
    const data = await response.json()
    if (!data.ok) throw new Error(data.error.message)
    return data.result
  }
  return { root, tools, call }
}

test('same-name new documents are independent and create-only cannot replace a document', async t => {
  const { call, tools } = await workspace(t)
  const payload = { filename: 'demo.md', createOnly: true, content: '# A', docId: 'first' }
  await call('open', payload)
  await call('open', { ...payload, docId: 'second' })
  await assert.rejects(call('open', { ...payload, content: '# B' }), /已存在/)
  assert.equal((await tools.canvas_list.execute()).items.length, 2)
  assert.equal((await call('read', payload)).content, '# A')
  await assert.rejects(call('open', { ...payload, docId: 'third', filename: '../bad.md' }), /文件名/)
})

test('UI and agent restore preserve external original and reject stale edits', async t => {
  const { call, tools, root } = await workspace(t)
  const filePath = join(root, 'doc.md')
  const docId = 'sample'
  await writeFile(filePath, '# One')
  await call('open', { docId, filePath })
  await call('open', { docId, content: '# Two', expectedVersion: 1 })
  await writeFile(filePath, '# External')
  await assert.rejects(call('open', { docId, content: 'old', expectedVersion: 1 }), /版本已变化/)
  await assert.rejects(call('restoreVersion', { docId, version: 1, expectedVersion: 1 }), /版本已变化/)
  await call('restoreVersion', { docId, version: 1, expectedVersion: 2, syncToSourceFile: false })
  assert.equal((await call('read', { docId })).content, '# One')
  await tools.canvas_restore.execute({ docId, version: 2, expectedVersion: 3 })
  assert.equal((await call('read', { docId })).content, '# Two')
  assert.equal(await readFile(filePath, 'utf8'), '# External')
})

const user = text => ({ type: 'user/message', data: { content: [{ type: 'text', text }] } })
const answer = text => ({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'private' }, { type: 'text', text }] } } })
test('Canvas projection only returns matching questions and public responses', () => {
  const events = [user('normal'), answer('unrelated'), user('[Canvas:demo] v1 instructions\nchange'), answer('done'), {type:'turn/end'}, answer('other')]
  const rows = events.reduce(canvasThread.apply, canvasThread.init())
  assert.deepEqual(canvasThread.wire.viewSchema.parse(canvasThread.wire.view(rows)), [{ doc:'demo', question:'change', answer:'done', done:true }])
})
test('projection keeps only the latest thirty prompts and isolates subsequent chat', () => {
  const events = Array.from({length:35}, (_,i) => user(`[Canvas:d-${i}] v1 instructions\nhello`))
  const rows = [...events, user('other'), answer('do not attach')].reduce(canvasThread.apply, [])
  assert.equal(rows.length,30)
  assert.equal(rows[0].doc,'d-5')
  assert.equal(rows.at(-1).answer,'')
})

test('queued inbox entries do not steal the active reply before admission', () => {
  const events = [user('[Canvas:first] v1 instructions\nchange\n定位信息："button"'),
    { type:'agent/inbox/spliced', data:{ inserted:[user('later').data] } },
    answer('first reply'), {type:'turn/end'}, user('later'), answer('other reply')]
  assert.deepEqual(events.reduce(canvasThread.apply, []), [
    {doc:'first', question:'change', answer:'first reply', done:true},
  ])
})
