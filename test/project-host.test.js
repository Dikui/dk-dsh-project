import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply, Config } from '../host.js'
import { projectThread } from '../src/thread.js'

test('project assistant thread preserves scope and excludes ordinary and private messages', () => {
  const user = text => ({type:'user/message',data:{content:[{type:'text', text}]}})
  const rows = projectThread.apply([], user('[Project:cs] context\n谁负责发货？'))
  const next = projectThread.apply(rows, {type:'assistant/message',data:{message:{content:[{type:'reasoning',text:'private'},{type:'text',text:'张三'}]}}})
  assert.deepEqual(projectThread.stateSchema.parse(projectThread.apply(next,user('普通消息'))), [
    {project:'cs', question:'谁负责发货？', answer:'张三', done:true},
  ])
})

async function launch(root) {
  const tools = {}, skills = {}, stops = []
  let route
  await apply({
    sessionProjections: { register() {} },
    connection: { fetch: { register(config) { route = config } } },
    tools: { register(tool) { tools[tool.name] = tool.execute } },
    skills: { register(skill) { skills[skill.name] = skill } },
    inject([name], fn) { if (this[name]) fn(this) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') stops.push(dispose) },
  }, {root})
  async function call(input) {
    const result = await route.fetch(new Request('https://example.invalid'+route.path, {
      method:'POST', headers:{'content-type':'application/json','x-dk-dsh-canvas':'1'},
      body:JSON.stringify({action:'project',input}),
    }))
    const data = await result.json()
    assert.equal(data.ok,true, data.error?.message)
    return data.result
  }
  return {tools, skills, call, async close() { for (const fn of stops.splice(0).reverse()) await fn() }}
}

test('only project tools and the project skill are registered', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-tools-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  assert.deepEqual(Object.keys(app.tools).sort(), ['project_collect', 'project_query', 'project_report', 'project_write'])
  assert.deepEqual(Object.keys(app.skills), ['project-assistant'])
  assert.doesNotMatch(app.skills['project-assistant'].content, /canvas|panorama|画布|全景/i)
})

test('default startup reuses the existing project database without touching old documents', async t => {
  const home = await mkdtemp(join(tmpdir(), 'project-upgrade-'))
  const previous = process.env.DSH_HOME
  let app
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await app?.close()
    await rm(home, { recursive: true, force: true })
  })
  process.env.DSH_HOME = home
  const root = join(home, 'dk-dsh-canvas')
  const doc = join(root, 'docs', 'old', 'state.json')
  await mkdir(join(root, 'docs', 'old'), { recursive: true })
  await writeFile(doc, '{"old":true}')
  app = await launch(root)
  const { record } = await app.call({ op: 'create', record: { kind: 'project', title: '原项目', meta: { canvases: ['old'] } } })
  await app.close()
  app = await launch()
  const { records } = await app.tools.project_query({ id: record.id })
  assert.equal(records[0].title, '原项目')
  assert.deepEqual(records[0].meta.canvases, ['old'])
  assert.equal(await readFile(doc, 'utf8'), '{"old":true}')
})

test('project listings are lossless JSON even without optional fields', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-list-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const { record } = await app.call({ op: 'create', record: { kind: 'project', title: '样品准备' } })
  const page = await app.tools.project_query({ kind: 'project' })
  assert.equal(page.records[0].id, record.id)
  assert.deepEqual(page, JSON.parse(JSON.stringify(page)))
})

test('workbench and tools share the same ordered project groups and membership', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-directory-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const { project_query: query, project_write: write } = app.tools
  const initial = await query({ kind: 'project' })
  assert.deepEqual(initial.groups, [])
  const first = await write({ op: 'groupCreate', title: '研发', groupsVersion: initial.groupsVersion, requestId: 'add-dev' })
  const [dev] = first.groups
  const second = await app.call({ op: 'groupCreate', title: '外联', groupsVersion: first.groupsVersion })
  const outreach = second.groups.find(g => g.title === '外联')
  const renamed = await write({ op: 'groupRename', id: dev.id, title: '产品', groupsVersion: second.groupsVersion })
  const sorted = await write({ op: 'groupReorder', groupIds: [outreach.id, dev.id], groupsVersion: renamed.groupsVersion })
  const { record } = await app.call({ op: 'create', record: { kind: 'project', title: '新展厅', groupId: dev.id } })
  const page = await query({ kind: 'project', query: '展厅' })
  assert.deepEqual(page.groups.map(g => g.title), ['外联', '产品'])
  assert.equal(page.groupsVersion, sorted.groupsVersion)
  assert.equal(page.records[0].groupId, dev.id)
  await write({ op: 'update', id: record.id, version: record.version, record: { groupId: outreach.id } })
  const current = await app.call({ op: 'snapshot', kind: 'project' })
  assert.equal(current.records[0].groupId, outreach.id)
  await write({ op: 'groupDelete', id: outreach.id, groupsVersion: current.groupsVersion, expectedProjectIds: [record.id] })
  const result = await app.call({ op: 'snapshot', kind: 'project' })
  assert.equal(result.records[0].id, record.id)
  assert.equal(result.records[0].groupId ?? '', '')
  assert.deepEqual(result.groups, [{ id: dev.id, title: '产品' }])
})

test('tools and workbench agree on transfer destinations and reject stale delete confirmations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-transfer-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const { project_query: query, project_write: write } = app.tools
  const { groups: [src] } = await write({ op: 'groupCreate', title: '交付', groupsVersion: 1 })
  const { groups: [,dest], groupsVersion } = await write({ op: 'groupCreate', title: '运营', groupsVersion: 2 })
  const request = { op: 'groupDelete', id: src.id, groupsVersion, expectedProjectIds: [], targetGroupId: dest.id }
  const { record } = await app.call({ op: 'create', record: { kind: 'project', title: '展会', groupId: src.id } })
  await app.call({ op: 'transition', id: record.id, version: record.version, status: 'archived' })
  await assert.rejects(write(request), { code: 'VERSION_CONFLICT' })
  const transfer = await write({ ...request, expectedProjectIds: [record.id] })
  const current = await app.call({ op: 'snapshot', kind: 'project' })
  assert.equal(current.records[0].groupId, dest.id)
  assert.equal(current.records[0].status, 'archived')
  const result = await app.call({ op: 'groupDelete', id: dest.id, groupsVersion: transfer.groupsVersion,
    expectedProjectIds: [record.id], newGroupTitle: '设计' })
  const page = await query({ kind: 'project' })
  assert.equal(page.groups[0].title, '设计')
  assert.equal(page.records[0].groupId, result.groups[0].id)
  assert.equal(page.records[0].status, 'archived')
})

test('Tools ↔ workbench: supplier update, approval, cross-session query, report and restart', async t => {
  const root = await mkdtemp(join(tmpdir(),'project-integration-'))
  let app = await launch(root)
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}) })
  assert.ok(app.skills['project-assistant'].content.includes('project_query'))
  const {project_write: write, project_query: query, project_collect: collect, project_report: report} = app.tools
  const create = async record => (await write({op:'create',record})).record
  const owner = await create({kind:'contact',title:'张三'})
  const {id:projectId} = await create({kind:'project',title:'长沙交付',members:[owner.id]})
  const {id:matterId} = await create({kind:'matter',projectId,title:'设备发货'})
  const message = {channel:'web',chatKey:'cs',senderId:'supplier',messageId:'receipt-1',projectId,text:'供应商反馈：预计周三发货，存在延期风险'}
  const receipt = await collect(message)
  assert.ok(receipt.recordId, JSON.stringify(receipt))
  const change = await create({kind:'change',projectId,matterId,title:'调整交付计划'})
  const approve = {op:'transition',id:change.id,version:change.version,status:'approved'}
  await assert.rejects(write({...approve,actor:'user'}),{code:'APPROVAL_REQUIRED'})
  assert.equal((await app.call(approve)).record.status,'approved')
  assert.equal((await query({id:change.id})).records[0].meta.lastEvent.type,'change.approved')
  const followup = await create({kind:'followup',projectId,matterId,ownerId:owner.id,title:'核实实际发货',due:'2027-01-06'})
  assert.equal((await query({id:followup.id,trace:true})).records[0].trace[0].actor,'agent')
  assert.equal((await report({op:'report',projectId,period:'week',persist:true})).record.kind,'report')
  assert.equal((await query({projectId,limit:2})).next,2)
  await app.close()
  app = await launch(root)
  assert.equal((await app.tools.project_collect(message)).duplicate,true)
  assert.equal((await app.tools.project_query({id:change.id})).records[0].status,'approved')
  assert.equal((await app.call({op:'snapshot',kind:'report'})).records.length,1)
  assert.deepEqual((await app.call({op:'channels'})).configured,[])
  assert.ok(Config['~standard'].validate({enableBotDelivery:'true'}).issues)
})
