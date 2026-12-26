import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Script } from 'node:vm'
import { createProjectRuntime, projectTools } from '../src/project-runtime.js'
import { panoramaData } from '../src/project-panorama.js'
import { createCanvasStore } from '../src/store.js'

test('panorama freezes local date deadlines, task hierarchy, unfinished dependencies and filtered sections', () => {
  const p = { id: 'p', kind: 'project', title: '项目', meta: { phase: '制作', goal: '目标' } }
  const item = (kind, id, status, extra) => ({ kind, id, title: id, status, projectId: 'p', ...extra })
  const data = panoramaData([p,
    item('task', 'child', 'doing', { parentId: 'parent', matterId: 'matter', dependsOn: ['parent'], due: '2026-08-20' }),
    item('matter', 'matter', 'open'), item('task', 'parent', 'review', { matterId: 'matter', due: '2026-08-19' }),
    item('task', 'other', 'done', { matterId: 'matter', due: '2026-09-01' }),
    item('milestone', 'late', 'open', { due: '2026-08-24' }), item('milestone', 'early', 'closed', { due: '2026-08-10' }),
    item('followup', 'call', 'waiting', { due: '2026-08-21' }), item('risk', 'active', 'open'), item('issue', 'fixed', 'closed'),
    item('decision', 'decide', 'approved', { updatedAt: '2026-08-15' }), item('change', 'edit', 'pending', { updatedAt: '2026-08-19' }),
  ], p.id, new Date(2026, 7, 20, 15))
  assert.equal(data.phase, '制作')
  assert.equal(data.goal, '目标')
  assert.deepEqual([data.done, data.total], [1, 3])
  assert.deepEqual(data.sections, { overview: ['p'], milestones: ['early', 'late'], work: ['matter', 'parent', 'child', 'other'],
    alerts: ['parent', 'child', 'active'], activity: ['edit', 'decide'], next: ['parent', 'child', 'call'] })
  const child = data.rows.find(r => r.id === 'child')
  assert.deepEqual([child.depth, child.blocked, child.overdue], [2, true, false])
  assert.equal(data.rows.find(r => r.id === 'parent').overdue, true)
})

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'project-panorama-'))
  const canvas = createCanvasStore({ root })
  const app = createProjectRuntime({}, root, {}, canvas)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const create = async record => (await app.dispatch({ op: 'create', record }, 'user')).record
  return { app, canvas, create, generate: projectTools(app).find(x => x.name === 'project_panorama').execute }
}

function snapshot(html) {
  return JSON.parse(html.match(/<script type="application\/json" id="snapshot">(.*?)<\/script>/s)[1])
}

test('workbench and tool share a persistent, project-specific Canvas history; snapshot is safe and read-only', async t => {
  const { app, canvas, create, generate } = await setup(t)
  const owner = await create({ kind: 'contact', title: '负责人甲', meta: { phone: 'PRIVATE_PHONE' } })
  const { id: projectId } = await create({ kind: 'project', title: '同名', members: [owner.id], meta: { private: 'HIDDEN_META' } })
  const other = await create({ kind: 'project', title: '同名' })
  await create({ kind: 'task', title: 'UNRELATED', projectId: other.id })
  const unsafe = '</script><script>throw 1</script>\n<svg onload="throw 2">'
  const task = await create({ kind: 'task', title: '原始任务', projectId, detail: unsafe, ownerId: owner.id })
  const before = await app.dispatch({ op: 'snapshot', trace: true })
  const saved = await app.dispatch({ op: 'panorama', projectId, sessionId: 'forged' }, 'user')
  assert.deepEqual(await app.dispatch({ op: 'snapshot', trace: true }), before)
  assert.equal(saved.version, 1)
  assert.equal(saved.audit.ok, true)
  assert.deepEqual(saved.audit.warnings, [])
  const listing = await canvas.listDocs()
  assert.equal(listing.items[0].panoramaProjectId, projectId)
  assert.equal(listing.lastEvent.type, 'panorama')
  assert.equal(listing.lastEvent.sessionId, null)
  const { docId } = saved
  const original = await canvas.readDoc({ docId })
  assert.doesNotMatch(original.assembledHtml, /PRIVATE_PHONE|HIDDEN_META|UNRELATED|<script>throw 1/)
  const data = snapshot(original.assembledHtml)
  assert.deepEqual(data.members, ['负责人甲'])
  assert.equal(data.rows[1].owner, '负责人甲')
  assert.equal(data.rows[1].detail, unsafe)
  new Script(original.content.match(/<script>(.*?)<\/script>/s)[1])
  await app.dispatch({ op: 'update', id: task.id, version: task.version, record: { title: '新标题' } })
  const v2 = await generate({ projectId, lang: 'en' }, { agent: { id: 'agent', session: { id: 'chat' } } })
  assert.deepEqual([v2.docId, v2.version], [docId, 2])
  const latest = await canvas.readDoc({ docId })
  assert.match(latest.content, /<html lang="en">/)
  assert.equal(snapshot(latest.content).rows[1].title, '新标题')
  assert.notEqual(snapshot(latest.content).snapshotId, data.snapshotId)
  assert.equal((await canvas.readDoc({ docId, version: 1 })).content, original.content)
  const event = (await canvas.listDocs()).lastEvent
  assert.deepEqual([event.type, event.sessionId], ['open', 'chat'])
  const separate = await generate({ projectId: other.id })
  assert.notEqual(separate.docId, docId)
  assert.equal((await canvas.listDocs({ sessionId: 'chat' })).activeDocId, docId)
})

test('missing projects and document collisions never overwrite Canvas; empty projects and parallel regeneration work', async t => {
  const { canvas, create, generate } = await setup(t)
  await assert.rejects(generate({ projectId: 'missing' }), /未找到/)
  await assert.rejects(generate({ projectId: '' }), /项目 ID/)
  assert.equal((await canvas.listDocs()).items.length, 0)
  const { id: projectId } = await create({ kind: 'project', title: '空项目' })
  const docId = `panorama-${projectId}`
  await canvas.openOrSaveDoc({ docId, content: 'private note', panoramaProjectId: projectId })
  await assert.rejects(generate({ projectId }), /未覆盖/)
  assert.equal((await canvas.readDoc({ docId })).content, 'private note')
  const p = await create({ kind: 'project', title: '另一个' })
  const versions = await Promise.all([generate({ projectId: p.id }), generate({ projectId: p.id })])
  assert.deepEqual(versions.map(v => v.version), [1, 2])
  const data = snapshot((await canvas.readDoc({ docId: versions[0].docId })).content)
  assert.equal(data.total, 0)
  assert.deepEqual(data.sections.next, [])
})
