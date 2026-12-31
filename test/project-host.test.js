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

const BUSINESS_TOOLS = ['project_collect', 'project_query', 'project_report', 'project_write']

// Scope-aware registry: unscoped get()/getAll() list every tool; an exact Agent identity sees
// unscoped registrations plus whatever the included on-demand registry added for that Agent.
function makeContext(root, options = {}) {
  const state = { tools: new Map(), skills: new Map(), sections: [], sources: [], disposers: [] }
  const registry = {
    register(definition) {
      state.tools.set(definition.name, definition)
      return () => { if (state.tools.get(definition.name) === definition) state.tools.delete(definition.name) }
    },
    include(source) {
      state.sources.push(source)
      return () => { const at = state.sources.indexOf(source); if (at >= 0) state.sources.splice(at, 1) }
    },
    get(name, agent) {
      if (state.tools.has(name)) return state.tools.get(name)
      for (const source of state.sources) { const entry = source.get(name, agent); if (entry) return entry }
      return undefined
    },
    getAll(agent) {
      if (agent === undefined) {
        const all = [...state.tools.values()]
        for (const source of state.sources) all.push(...source.getAll())
        return all
      }
      const scoped = []
      for (const source of state.sources) scoped.push(...source.getAll(agent))
      return scoped
    },
  }
  const ctx = {
    sessionProjections: { async register(unit) { state.projection = unit } },
    connection: { fetch: { register(config) { state.route = config; return () => { state.route = undefined } } } },
    tools: options.include === false
      ? { register: registry.register }
      : registry,
    skills: { register(skill) { state.skills.set(skill.name, skill); return () => state.skills.delete(skill.name) } },
    inject(names, fn) { if (names.every(name => ctx[name])) fn(ctx) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') state.disposers.push(dispose) },
  }
  if (options.systemPrompt) {
    ctx.systemPrompt = { section(definition) { state.sections.push(definition); return () => { const i = state.sections.indexOf(definition); if (i >= 0) state.sections.splice(i, 1) } } }
  }
  state.registry = registry
  return { ctx, state, registry }
}

async function launch(root, options = {}) {
  const { ctx, state, registry } = makeContext(root, options)
  await apply(ctx, { root })
  const agent = {}
  async function call(input) {
    const result = await state.route.fetch(new Request('https://example.invalid'+state.route.path, {
      method:'POST', headers:{'content-type':'application/json','x-dk-dsh-canvas':'1'},
      body:JSON.stringify({action:'project',input}),
    }))
    const data = await result.json()
    assert.equal(data.ok,true, data.error?.message)
    return data.result
  }
  const open = async (who = agent) => {
    const entry = registry.get('open_project', who)
    assert.ok(entry, 'open_project must be registered')
    return entry.execute({}, { agent: who, signal: new AbortController().signal })
  }
  const invoke = async (name, args, who = agent) => {
    const tool = registry.get(name, who)
    assert.ok(tool, `tool ${name} must be visible to this agent`)
    return tool.execute(args, { agent: who, signal: new AbortController().signal })
  }
  async function close() { for (const fn of state.disposers.splice(0).reverse()) await fn() }
  const names = (who = agent) => registry.getAll(who).map(t => t.name)
  return { state, registry, skills: state.skills, agent, call, open, invoke, names, close }
}

test('only project tools and the project skill are registered', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-tools-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  // The root directory lists every definition; agents see no business tool before open_project.
  assert.deepEqual([...app.state.tools.keys()], ['open_project'])
  assert.deepEqual(app.state.sources.length, 1)
  assert.deepEqual(app.registry.getAll().map(t => t.name).sort(), ['open_project', ...BUSINESS_TOOLS].sort())
  assert.deepEqual(app.names(app.agent), [])
  assert.equal(app.registry.get('project_query', app.agent), undefined)
  assert.deepEqual([...app.skills.keys()], ['project-assistant'])
  const skill = app.skills.get('project-assistant')
  assert.equal(skill.invocation.modelInvocable, false)
  assert.equal(skill.invocation.userInvocable, true)
  assert.match(skill.content, /open_project/)
  assert.doesNotMatch(skill.content, /canvas|panorama|画布|全景/i)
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
  await app.open()
  const { records } = await app.invoke('project_query', { id: record.id })
  assert.equal(records[0].title, '原项目')
  assert.deepEqual(records[0].meta.canvases, ['old'])
  assert.equal(await readFile(doc, 'utf8'), '{"old":true}')
})

test('project listings are lossless JSON even without optional fields', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-list-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const { record } = await app.call({ op: 'create', record: { kind: 'project', title: '样品准备' } })
  await app.open()
  const page = await app.invoke('project_query', { kind: 'project' })
  assert.equal(page.records[0].id, record.id)
  assert.deepEqual(page, JSON.parse(JSON.stringify(page)))
})

for (const kind of ['task', 'milestone']) test(`${kind} trash is shared between workbench and tools and excluded by default`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'task-trash-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  await app.open()
  const { record: project } = await app.call({ op: 'create', record: { kind: 'project', title: '测试' } })
  const { record } = await app.call({ op: 'create', record: { kind, projectId: project.id, title: '草稿' } })
  const del = { op: kind + 'Delete', id: record.id }
  await assert.rejects(app.invoke('project_write', del), /version/)
  await app.invoke('project_write', { ...del, version: record.version })
  assert.equal((await app.call({ op: 'snapshot', kind })).records.length, 0)
  assert.equal((await app.invoke('project_query', { id: record.id })).total, 0)
  const { records: [trashed] } = await app.invoke('project_query', { includeDeleted: true, query: record.title })
  assert.ok(trashed.deletedAt)
  await app.call({ op: kind + 'Restore', id: record.id, version: trashed.version })
  assert.equal((await app.invoke('project_query', { id: record.id })).total, 1)
})

test('only the workbench can confirm permanent project deletion, not a tool claiming user identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-delete-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const { record } = await app.call({ op: 'create', record: { kind: 'project', title: '旧项目', status: 'archived' } })
  const request = { op: 'projectDelete', id: record.id, version: record.version, confirmTitle: record.title, expectedRecordCount: 0 }
  await app.open()
  await assert.rejects(app.invoke('project_write', { ...request, actor: 'user' }), /未知写入操作/)
  assert.equal((await app.invoke('project_query', { id: record.id })).total, 1)
  assert.equal((await app.call(request)).deletedProjectId, record.id)
  assert.equal((await app.invoke('project_query', { id: record.id })).total, 0)
})

test('workbench and tools share the same ordered project groups and membership', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-directory-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  await app.open()
  const query = args => app.invoke('project_query', args)
  const write = args => app.invoke('project_write', args)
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
  await app.open()
  const query = args => app.invoke('project_query', args)
  const write = args => app.invoke('project_write', args)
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
  assert.ok(app.skills.get('project-assistant').content.includes('open_project'))
  await app.open()
  const write = args => app.invoke('project_write', args)
  const query = args => app.invoke('project_query', args)
  const collect = args => app.invoke('project_collect', args)
  const report = args => app.invoke('project_report', args)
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
  await app.open()
  assert.equal((await app.invoke('project_collect', message)).duplicate,true)
  assert.equal((await app.invoke('project_query', {id:change.id})).records[0].status,'approved')
  assert.equal((await app.call({op:'snapshot',kind:'report'})).records.length,1)
  assert.deepEqual((await app.call({op:'channels'})).configured,[])
  assert.ok(Config['~standard'].validate({enableBotDelivery:'true'}).issues)
})

test('open_project activates the four tools per Agent and reuses the activation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-ondemand-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const other = {}
  assert.deepEqual(app.names(app.agent), [])
  assert.deepEqual(app.names(other), [])
  // The entry takes no parameters and requires an Agent identity.
  const entry = app.state.tools.get('open_project')
  assert.deepEqual(entry.parameters.properties, {})
  assert.equal(entry.parameters.additionalProperties, false)
  assert.equal(entry.deferLoading, undefined)
  await assert.rejects(entry.execute({}, {}), /Agent required/)
  await assert.rejects(entry.execute({ unexpected: 1 }, { agent: app.agent }), /No parameters expected/)

  const first = await app.open(app.agent)
  assert.ok(typeof first === 'string' && first.length > 0)
  assert.deepEqual(app.names(app.agent).sort(), [...BUSINESS_TOOLS].sort())
  assert.deepEqual(app.names(other), [], 'another Agent must not see the activated tools')
  // Repeat activation is idempotent and does not duplicate tools; the activation is reused.
  const repeatFirst = await app.open(app.agent)
  assert.ok(typeof repeatFirst === 'string' && repeatFirst.length > 0)
  assert.deepEqual(app.names(app.agent).sort(), [...BUSINESS_TOOLS].sort())
  assert.deepEqual(app.names(other), [])
  assert.deepEqual(app.names(app.agent).sort(), [...BUSINESS_TOOLS].sort())

  // Without a systemPrompt.section the first activation returns the full guide inline;
  // repeated activation only returns the short marker.
  const instructions = await readFile(new URL('../skills/project-assistant.md', import.meta.url), 'utf8')
  assert.equal(first, instructions)
  assert.equal(app.state.sections.length, 0)
  const repeat = await app.open(app.agent)
  assert.equal(repeat, 'open_project: enabled')
  assert.ok(instructions.includes('project_query'))
  assert.ok(instructions.includes('project_assistant') === false)

  // Business tools work for the activating agent and require activation for others.
  const { record } = await app.invoke('project_write', { op: 'create', record: { kind: 'project', title: '隔离测试' } })
  assert.equal(record.title, '隔离测试')
  assert.equal(app.state.registry.get('project_query', other), undefined)
  await app.open(other)
  assert.equal((await app.invoke('project_query', { id: record.id }, other)).records[0].title, '隔离测试')
})

test('first activation returns the full instructions inline without a section-capable prompt service', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-inline-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const instructions = await readFile(new URL('../skills/project-assistant.md', import.meta.url), 'utf8')
  assert.equal(app.state.sections.length, 0)
  assert.equal(await app.open(app.agent), instructions)
  assert.equal(await app.open(app.agent), 'open_project: enabled')
  assert.equal(app.state.sections.length, 0, 'no guidance is pushed without a prompt service')
})

test('manual project-assistant skill points at open_project without duplicating the full guide', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-skill-'))
  const app = await launch(root)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const instructions = await readFile(new URL('../skills/project-assistant.md', import.meta.url), 'utf8')
  const skill = app.skills.get('project-assistant')
  assert.equal(skill.name, 'project-assistant')
  assert.deepEqual(skill.invocation, { modelInvocable: false, userInvocable: true })
  assert.ok(skill.content.includes('open_project'))
  assert.ok(skill.content.length < instructions.length)
  assert.equal(skill.content.includes('project_write'), false)
  // The full guide is loaded on demand by the entry, not by the skill content.
  assert.ok(instructions.includes('project_write'))
})

test('without a scope-aware tools registry no business tool is exposed globally', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-noinclude-'))
  const app = await launch(root, { include: false })
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  for (const name of BUSINESS_TOOLS) assert.equal(app.state.tools.get(name), undefined, `${name} must not be registered globally`)
  assert.equal(app.state.tools.get('open_project'), undefined)
  assert.equal(app.state.sections.length, 0)
})

test('the host system prompt section carries the project guide only for activated Agents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-section-'))
  const app = await launch(root, { systemPrompt: true })
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const instructions = await readFile(new URL('../skills/project-assistant.md', import.meta.url), 'utf8')
  assert.equal(app.state.sections.length, 1)
  const section = app.state.sections[0]
  assert.equal(section.name, 'on-demand:open_project')
  assert.equal(section.order, 900)
  assert.equal(section.interpolate, false)
  assert.equal(section.text({ scope: app.agent }), '', 'inactive agents get no guidance')
  const entry = app.state.tools.get('open_project')
  assert.equal(await entry.execute({}, { agent: app.agent }), 'open_project: enabled')
  assert.equal(section.text({ scope: app.agent }), instructions)
  assert.equal(section.text({ scope: {} }), '')
})

test('the public helper returns a boolean when scope-aware inclusion is unavailable', async () => {
  const { installOnDemand } = await import('../on-demand.js')
  const registered = []
  const ctx = {
    tools: { register: tool => registered.push(tool) },
    effect: fn => { fn() },
  }
  const result = installOnDemand(ctx, {
    name: 'open_project', description: 'd',
    tools: [{ name: 'project_query', description: 'd', parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) }],
    instructions: 'GUIDE',
  })
  assert.equal(result, false)
  assert.deepEqual(registered, [])
})
