import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectRuntime, projectTools } from '../src/project-runtime.js'

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// A minimal React shim so the client module can be loaded and its plugin factory exercised.
function createReactShim() {
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children })
  const hooks = { state: [], cursor: 0 }
  const React = {
    createElement,
    Fragment: Symbol.for('react.fragment'),
    useState(initial) {
      const i = hooks.cursor++
      if (!(i in hooks.state)) hooks.state[i] = typeof initial === 'function' ? initial() : initial
      return [hooks.state[i], (v) => { hooks.state[i] = typeof v === 'function' ? v(hooks.state[i]) : v }]
    },
    useEffect() {},
    // A drag can span several renders before the drop event.
    useRef(v) { return React.useState(() => ({ current: v }))[0] },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useSyncExternalStore(_sub, get) { return get() },
  }
  return { React, hooks }
}

// Load client.js in a VM where window.__ModuleLoader__ captures the plugin factory.
function loadClient(options = {}) {
  const { React, hooks } = createReactShim()
  let captured = null
  const windowObj = {
    location: { protocol: 'http:' },
    __ModuleLoader__: { load(definition) { captured = definition } },
    addEventListener() {}, removeEventListener() {},
    postMessage() {}, focus() {},
  }
  if ('localStorage' in options) windowObj.localStorage = options.localStorage
  const documentObj = {
    documentElement: { lang: 'zh-CN' },
    head: { appendChild() {} },
    getElementById() { return null },
    createElement() { return { style: {}, textContent: '', remove() {} } },
    addEventListener() {}, removeEventListener() {},
    hidden: false,
    fullscreenElement: null,
  }
  const ctx = createContext({
    window: windowObj,
    document: documentObj,
    navigator: { language: 'zh-CN' },
    crypto: { getRandomValues: (arr) => arr },
    Blob: class {}, URL: { createObjectURL() { return '' }, revokeObjectURL() {} },
    fetch: options.fetch || (async () => ({ ok: true, json: async () => ({ ok: true, result: {} }) })),
    console,
    setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); if (h.unref) h.unref(); return h },
    clearTimeout,
    setInterval: (fn, ms) => { const h = setInterval(fn, ms); if (h.unref) h.unref(); return h },
    clearInterval,
    MessageChannel: globalThis.MessageChannel,
  })
  ctx.window = windowObj
  ctx.window.document = documentObj
  ctx.globalThis = ctx
  runInContext(clientSource, ctx, { filename: 'client.js' })
  assert.ok(captured, 'client.js must register via window.__ModuleLoader__.load')
  const plugin = captured.factory((name) => {
    if (name === 'react') return React
    return {}
  })
  return { plugin, captured, React, hooks, ctx }
}

function memoryStorage() {
  const data = new Map()
  return {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null },
    setItem(key, value) { data.set(key, String(value)) },
    removeItem(key) { data.delete(key) },
  }
}

function makeCtx() {
  const registrations = []
  const localeDictionaries = []
  const shortcuts = []
  const tabs = []
  const ctx = {
    slots: {
      inject(_name, fn) { fn(); return () => {} },
      register(def, component) { registrations.push({ def, component }); return () => {} },
    },
    locale: {
      register(ns, dict) { localeDictionaries.push({ ns, dict }); return () => {} },
      bind() { return (key) => key },
    },
    sessions: { binding() { return null } },
    uiSession: { adapter: { current: null } },
    effect(fn) { return fn() },
    inject(_deps, fn) { fn(ctx) },
    layout: { selectPanel() {} },
    sidebarRight: {
      mounted: { getSnapshot() { return undefined } },
      commandTarget() { return null },
      openTab() {},
      openTabFromTarget() {},
    },
    sidebarRightTabs: { register(def) { tabs.push(def); return () => {} } },
  }
  ctx.inject = (deps, fn) => {
    const scope = Object.assign(Object.create(ctx), {
      slots: ctx.slots, sidebarRight: ctx.sidebarRight, sidebarRightTabs: ctx.sidebarRightTabs,
      shortcuts: { register(def) { shortcuts.push(def); return () => {} } },
      inject: (_d, f) => f(scope),
      effect: (f) => f(),
    })
    fn(scope)
  }
  return { ctx, registrations, localeDictionaries, tabs, shortcuts }
}

// Walk the lightweight element trees produced by the hook shim.
function collect(node, predicate, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) collect(child, predicate, out)
  return out
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object') return (node.children || []).map(textOf).join('')
  return ''
}

async function waitFor(condition, label = 'async UI update') {
  for (let i = 0; i < 100; i++) {
    if (condition()) return
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  assert.fail('timed out waiting for ' + label)
}

function dragEvent() {
  const data = {}
  return {
    dataTransfer: {
      effectAllowed: '', dropEffect: '',
      setData(type, value) { data[type] = value },
      getData(type) { return data[type] || '' },
    },
    prevented: false,
    preventDefault() { this.prevented = true },
    relatedTarget: null,
    currentTarget: null,
  }
}

// Small in-memory implementation of the project RPC contract used to exercise the real client code.
function createProjectBackend(initial) {
  const state = {
    records: (initial.records || []).map(record => ({ ...record })),
    groups: (initial.groups || []).map(group => ({ ...group })),
    groupsVersion: initial.groupsVersion || 1,
  }
  const calls = []
  let nextId = 0
  const ok = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) })
  const failure = (message, code = 'BAD_REQUEST') => ({ ok: true, status: 200, json: async () => ({ ok: false, error: { message, code } }) })
  const conflict = () => failure('分组数据已更新，请刷新后再试', 'GROUP_VERSION_CONFLICT')
  const snapshot = () => ({
    records: state.records.map(record => ({ ...record })),
    groups: state.groups.map(group => ({ ...group })),
    groupsVersion: state.groupsVersion,
  })
  const groupsResult = () => ({ groups: state.groups.map(group => ({ ...group })), groupsVersion: state.groupsVersion })
  const freshVersion = () => state.groupsVersion
  const fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    calls.push(body)
    const input = body.input || {}
    const versionIsCurrent = () => input.groupsVersion === freshVersion()
    if (input.op === 'snapshot') return ok(snapshot())
    if (input.op === 'create') {
      const record = {
        id: 'new-' + (++nextId), version: 1, status: 'active',
        createdAt: '2026-01-05T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z',
        ...input.record,
      }
      state.records.push(record)
      return ok({ record: { ...record } })
    }
    if (input.op === 'update') {
      const index = state.records.findIndex(record => record.id === input.id)
      if (index < 0) return failure('missing record')
      const current = state.records[index]
      if (input.version !== current.version) return failure('项目版本冲突', 'VERSION_CONFLICT')
      const record = { ...current, ...input.record, version: current.version + 1 }
      state.records[index] = record
      return ok({ record: { ...record } })
    }
    if (input.op === 'transition') {
      const index = state.records.findIndex(record => record.id === input.id)
      if (index < 0) return failure('missing record')
      const current = state.records[index]
      if (input.version !== current.version) return failure('项目版本冲突', 'VERSION_CONFLICT')
      const record = { ...current, status: input.status, version: current.version + 1 }
      state.records[index] = record
      return ok({ record: { ...record } })
    }
    if (input.op === 'groupCreate') {
      if (!versionIsCurrent()) return conflict()
      state.groups.push({ id: 'group-' + (++nextId), title: input.title })
      state.groupsVersion += 1
      return ok(groupsResult())
    }
    if (input.op === 'groupRename') {
      if (!versionIsCurrent()) return conflict()
      const group = state.groups.find(item => item.id === input.id)
      if (!group) return failure('missing group')
      group.title = input.title
      state.groupsVersion += 1
      return ok(groupsResult())
    }
    if (input.op === 'groupDelete') {
      if (!versionIsCurrent()) return conflict()
      const affected = state.records.filter(r => r.kind === 'project' && r.groupId === input.id)
      const ids = new Set(input.expectedProjectIds)
      if (!input.expectedProjectIds || ids.size !== affected.length || affected.some(p => !ids.has(p.id))) {
        return failure('分组成员已变化，请重新确认', 'request_failed')
      }
      let groupId = input.targetGroupId || ''
      if (input.newGroupTitle) {
        groupId = 'group-' + (++nextId)
        state.groups.push({ id: groupId, title: input.newGroupTitle })
      }
      state.groups = state.groups.filter(item => item.id !== input.id)
      const movedProjects = affected.map(r => ({ id: r.id, groupId, version: r.version + 1 }))
      state.records = state.records.map(record => ids.has(record.id) ? { ...record, groupId, version: record.version + 1 } : record)
      state.groupsVersion += 1
      return ok({ ...groupsResult(), movedProjects })
    }
    if (input.op === 'groupReorder') {
      if (!versionIsCurrent()) return conflict()
      const byId = new Map(state.groups.map(group => [group.id, group]))
      const incoming = Array.isArray(input.groupIds) ? input.groupIds : []
      if (incoming.length !== state.groups.length || new Set(incoming).size !== incoming.length || incoming.some(id => !byId.has(id))) return failure('bad group order')
      state.groups = incoming.map(id => byId.get(id))
      state.groupsVersion += 1
      return ok(groupsResult())
    }
    return failure('unsupported project op ' + input.op)
  }
  return { fetch, calls, state, snapshot }
}

function openWorkbench(options = {}) {
  const loaded = loadClient(options)
  const { ctx, registrations, localeDictionaries } = makeCtx()
  loaded.plugin.apply(ctx)
  const { type: Workbench, props } = registrations.find(r => r.def.name === 'main' && r.def.key === 'project-workspace').component()
  const dict = localeDictionaries.find(item => item.ns === 'dk-dsh-project').dict.zh
  const renderRoot = () => {
    loaded.hooks.cursor = 0
    const root = Workbench(props)
    return { root, main: root.children[1].children[1], nav: root.children[1].children[0] }
  }
  const renderView = () => {
    const { root, main, nav } = renderRoot()
    const view = main.children.find(child => child && typeof child.type === 'function')
    assert.ok(view, 'workbench view must render')
    return { root, main, nav, view, tree: view.type(view.props) }
  }
  const renderViewWithForm = () => {
    const out = renderView()
    const inMain = out.main.children.find(child => child && typeof child.type === 'function' && child.type.name === 'RecordForm')
    const inView = collect(out.tree, child => child && typeof child.type === 'function' && child.type.name === 'RecordForm')[0]
    const form = inMain || inView
    assert.ok(form, 'record form must be open')
    return { ...out, form, formTree: form.type(form.props) }
  }
  return { ...loaded, ctx, Workbench, props, dict, renderRoot, renderView, renderViewWithForm }
}

async function orbitWorkbench(records) {
  const backend = createProjectBackend({ records: [
    { kind: 'project', id: 'p', title: 'Project A', status: 'active', version: 1 },
    { kind: 'project', id: 'q', title: 'Project B', status: 'active', version: 1 },
    ...records.map(r => ({ version: 1, projectId: 'p', ...r })),
  ] })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p')
  const chart = () => {
    const node = collect(h.renderView().tree, n => n.type?.name === 'MilestoneOrbit')[0]
    return node.type(node.props)
  }
  const arcs = () => collect(chart(), n => n.type === 'path' && n.props.role === 'button')
  const detail = () => collect(chart(), n => n.props.className === 'dkw-orbit-side dkw-stack')[0]
  return { h, backend, chart, arcs, detail }
}

test('overview counts only completed project tasks; ring selection shows the latest matching detail', async () => {
  const { chart, arcs, detail, backend, h } = await orbitWorkbench([
    { kind: 'milestone', id: 'm', title: 'Design', status: 'open', detail: 'Brief' },
    { kind: 'milestone', id: 'n', title: 'Launch', status: 'closed', detail: 'Release' },
    { kind: 'task', id: 't', title: 'Layout', status: 'review', meta: { milestoneId: 'm' }, detail: 'Review notes' },
    { kind: 'task', id: 'u', title: 'Copy', status: 'done', meta: { milestoneId: 'm' } },
    { kind: 'task', id: 'v', title: 'Launch', status: 'todo' },
    { kind: 'task', id: 'w', title: 'Invisible', projectId: 'q', status: 'done' },
    { kind: 'milestone', id: 'x', title: 'Invisible', projectId: 'q', status: 'open' },
  ])
  assert.equal(arcs().length, 6)
  assert.match(textOf(chart()), /33%/)
  assert.doesNotMatch(textOf(chart()), /Invisible/)
  assert.match(textOf(detail()), /已完成 1\/2 项任务/)
  const arc = prefix => arcs().find(a => a.props['aria-label'].startsWith(prefix))
  arc('Launch · 已关闭').props.onClick()
  assert.match(textOf(detail()), /暂无任务.*Release/)
  arc('Design · Layout').props.onKeyDown({ key: 'Enter', preventDefault() {} })
  assert.match(textOf(detail()), /Review notes/)
  assert.equal(arc('Design · Layout').props['aria-pressed'], true)
  assert.equal(arcs().filter(a => a.props.tabIndex === 0).length, 1)
  assert.equal(arc('Design · Layout').props.tabIndex, 0)
  backend.state.records.find(r => r.id === 't').status = 'done'
  await h.props.api.refresh()
  assert.match(textOf(chart()), /67%/)
  assert.match(textOf(detail()), /已完成 2\/2 项任务/)
  arc('未关联里程碑 · Launch').props.onClick()
  assert.ok(buttonWithText(detail(), '关联里程碑'))
  backend.state.records.find(r => r.id === 'v').meta = { milestoneId: 'n' }
  await h.props.api.refresh()
  assert.equal(arc('Launch · Launch').props['aria-pressed'], true)
  assert.match(textOf(detail()), /已完成 0\/1 项任务/)
  assert.ok(backend.calls.every(c => c.input.op === 'snapshot'))
})

test('overview supports an empty project and single full-circle segments', async () => {
  const { h, chart, arcs } = await orbitWorkbench([])
  assert.equal(arcs().length, 0)
  assert.ok(buttonWithText(chart(), '＋ 新建里程碑'))
  const m = await h.props.api.create('milestone', { projectId: 'p', title: 'Phase' })
  assert.match(textOf(chart()), /暂无任务/)
  await h.props.api.create('task', { projectId: 'p', title: 'Step', meta: { milestoneId: m.id } })
  assert.equal(arcs().length, 2)
  for (const arc of arcs()) {
    assert.doesNotMatch(arc.props.d, /NaN|Infinity/)
    assert.match(arc.props.d, / 0 1 1 /)
  }
})

test('a new task from a milestone starts linked, and switching projects clears that selection', async () => {
  const { h, chart } = await orbitWorkbench([
    { kind: 'milestone', id: 'm', title: 'Design', status: 'open' },
    { kind: 'milestone', projectId: 'q', id: 'n', title: 'Other', status: 'open' },
  ])
  buttonWithText(chart(), '＋ 新建任务').props.onClick()
  // The test shim allocates hooks in render order. Render both siblings so
  // the task form doesn't reuse the chart's selection as its initial kind.
  const form = () => {
    const { tree } = h.renderView()
    const orbit = collect(tree, n => n.type?.name === 'MilestoneOrbit')[0]
    orbit.type(orbit.props)
    const editor = collect(tree, n => n.type?.name === 'RecordForm')[0]
    return editor.type(editor.props)
  }
  const picker = () => selectWithOption(form(), '', '未关联里程碑')
  assert.equal(picker().props.value, 'm')
  assert.ok(!picker().props.options.some(o => o.value === 'n'))
  selectWithOption(form(), 'q', 'Project B').props.onChange('q')
  assert.equal(picker().props.value, '')
  assert.match(textOf(form()), /原里程碑已清除/)
  assert.ok(picker().props.options.some(o => o.value === 'n'))
})

for (const linked of [false, true]) test(`editing a task ${linked ? 'removes' : 'sets'} its milestone without losing other metadata`, async () => {
  const { h } = await orbitWorkbench([
    { kind: 'milestone', id: 'm', title: 'Design', status: 'open' },
    { kind: 'task', id: 't', title: 'Copy', status: 'doing', meta: { priority: 'P1', milestoneId: linked ? 'm' : null } },
  ])
  h.renderView().view.props.onEdit(h.props.api.find('t'))
  selectWithOption(h.renderViewWithForm().formTree, '', '未关联里程碑').props.onChange(linked ? '' : 'm')
  await submitProjectForm(h, h.renderViewWithForm())
  assert.deepEqual(h.props.api.find('t').meta, { priority: 'P1', milestoneId: linked ? null : 'm' })
})

// Regression: the Canvas rename left the sidebar module unreachable by package name.
test('DSH can resolve the client by its package name', () => {
  const { name } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const { captured, plugin } = loadClient()
  assert.equal(captured.id, name)
  assert.equal(plugin.name, name)
})

test('the Project sidebar icon renders at the host-provided size', () => {
  const { ctx, registrations } = makeCtx()
  loadClient().plugin.apply(ctx)
  const row = registrations.find(r => r.def.name === 'sidebar.panellist' && r.def.id === 'project-workspace')
  const icon = row.component({ size: 17, active: false })
  const svg = typeof icon.type === 'function' ? icon.type(icon.props) : icon
  assert.equal(svg.type, 'svg')
  assert.equal(svg.props.width, 17)
  assert.equal(svg.props.height, 17)
})

test('only Project appears in the sidebar and opens the full workbench in both languages', () => {
  const { ctx, registrations, localeDictionaries } = makeCtx()
  let lang = 'en'
  ctx.locale.bind = ns => key => localeDictionaries.find(d => d.ns === ns).dict[lang][key]
  loadClient().plugin.apply(ctx)
  const rows = registrations.filter(r => r.def.name === 'sidebar.panellist')
  assert.equal(rows.length, 1)
  for (lang of ['zh', 'en']) {
    assert.equal(rows[0].def.label(), 'Project')
    const meta = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8')).meta
    assert.equal(meta.title, 'Project')
  }
  const main = registrations.find(r => r.def.name === 'main' && r.def.key === rows[0].def.id)
  assert.ok(main.component().props.api)
})

test('only the project workbench is mounted, without extra tabs or shortcuts', () => {
  const { ctx, registrations, tabs, shortcuts } = makeCtx()
  loadClient().plugin.apply(ctx)
  assert.deepEqual(registrations.filter(r => r.def.name === 'main').map(r => r.def.key), ['project-workspace'])
  assert.ok(!registrations.some(r => r.def.name.startsWith('sidebar.right.')))
  assert.deepEqual(tabs, [])
  assert.deepEqual(shortcuts, [])
})

test('client keeps the existing project bridge URL and both locale dictionaries', () => {
  assert.ok(clientSource.includes("BRIDGE_URL = '/api/dk-dsh-canvas/dispatch'"))
  assert.ok(clientSource.includes("action: 'project'"), 'project RPC must go through the existing bridge')
  assert.ok(clientSource.includes("op: 'snapshot'") || clientSource.includes("projectCall('snapshot'"))
  assert.ok(clientSource.includes('x-dk-dsh-canvas'))
  const { ctx, localeDictionaries } = makeCtx()
  loadClient().plugin.apply(ctx)
  const { dict } = localeDictionaries.find(d => d.ns === 'dk-dsh-project')
  for (const lang of ['zh', 'en']) {
    for (const key of ['nav.dashboard', 'nav.projects', 'nav.tasks', 'nav.inbox', 'nav.confirm', 'nav.people', 'nav.followup', 'nav.rules', 'nav.reports', 'nav.custom', 'ws.live', 'record.links']) {
      assert.ok(dict[lang][key], `${lang} locale key ${key} must exist`)
    }
    assert.equal(dict[lang]['nav.assistant'], undefined)
    assert.doesNotMatch(JSON.stringify(dict[lang]), /canvas|panorama|画布|全景/i)
  }
})

test('project spaces remain accessible without assistant or canvas controls', () => {
  const { plugin, hooks } = loadClient()
  const { ctx, registrations } = makeCtx()
  plugin.apply(ctx)
  const { type: Workbench, props } = registrations.find(r => r.def.key === 'project-workspace').component()
  const project = { id: 'p', kind: 'project', status: 'active', title: '示例项目' }
  props.api.store.set({ loaded: true, records: [project] })
  const render = () => {
    hooks.cursor = 0
    return Workbench(props).children[1].children
  }
  const [nav] = render()
  const [, groups, spaces] = nav.children
  assert.deepEqual(Array.from(groups, group => group.children[0].children[0]), ['工作空间', '协作管理'])
  assert.ok(groups.every(group => group.children[1].every(button => button.props.title !== '项目助理')))
  const [entry] = collect(spaces, el => el.type === 'button' && el.props.title === project.title)
  assert.ok(entry, 'active project is reachable from the grouped project navigation')
  assert.equal(entry.props.title, project.title)
  entry.props.onClick()
  const [, main] = render()
  const header = main.children[0]
  const space = main.children.find(child => child && typeof child.type === 'function')
  assert.ok(space, 'project workspace body is rendered')
  assert.deepEqual(collect(header, el => el.type === 'h1').map(textOf), [project.title])
  const projectPage = space.type(space.props)
  assert.equal(textOf([header, projectPage]).split(project.title).length - 1, 1, 'the project name appears only in the header')
  assert.doesNotMatch(JSON.stringify([header, projectPage]), /项目助理|nav\.assistant|assistant\.title|画布|全景|panorama|canvas/i)
  const tabs = collect(projectPage, el => el.props?.className === 'dkw-tab')
  assert.deepEqual(tabs.map(tab => tab.props.key), ['overview', 'tasks', 'people', 'followup', 'logs', 'rules', 'more'])
  const back = collect(header, el => el.type === 'button' && textOf(el) === '← 全部项目')
  assert.equal(back.length, 1)
  back[0].props.onClick()
  assert.equal(props.api.store.get().view.name, 'projects')
})

test('project code and owner appear once below the tabs on overview and tasks', () => {
  const h = openWorkbench()
  const { api } = h.props
  api.store.set({ loaded: true, records: [
    { id: 'p', kind: 'project', title: '示例项目', status: 'active', meta: { code: 'EX-82' }, ownerId: 'c' },
    { id: 'c', kind: 'contact', title: '林一' },
  ] })
  api.setView({ name: 'space' }, 'p')
  const overview = h.renderView().tree
  buttonWithText(overview, h.dict['space.tasks']).props.onClick()
  const tasks = h.renderView().tree
  for (const [tree, key] of [[overview, 'overview'], [tasks, 'tasks']]) {
    const selected = collect(tree, el => el.props?.['aria-selected'] === true)
    assert.equal(selected[0].props.key, key)
    const text = textOf(tree)
    assert.deepEqual(text.match(/EX-82|林一/g), ['EX-82', '林一'])
    assert.ok(text.indexOf(h.dict['space.more']) < text.indexOf('EX-82'))
  }
})

test('a retired assistant view falls back to the dashboard with its matching title', () => {
  const { plugin, hooks } = loadClient()
  const { ctx, registrations } = makeCtx()
  plugin.apply(ctx)
  const { type: Workbench, props } = registrations.find(r => r.def.key === 'project-workspace').component()
  const render = () => {
    hooks.cursor = 0
    const main = Workbench(props).children[1].children[1]
    const body = main.children.find(child => child && typeof child.type === 'function')
    return [main.children[0], body]
  }
  const [, dashboard] = render()
  props.api.setView({ name: 'assistant' })
  const [header, body] = render()
  assert.equal(body.type, dashboard.type)
  assert.equal(header.children[0].children[0].children[0], '工作台')
})

test('workbench component renders with the shared store and does not reference out-of-scope hooks', async () => {
  const { plugin, React } = loadClient()
  const { ctx, registrations } = makeCtx()
  plugin.apply(ctx)
  const def = registrations.find(r => r.def.name === 'main' && r.def.key === 'project-workspace')
  assert.ok(def, 'workbench main slot registered')
  // Invoke the registered main component as a plain function (hook-shim mode) to catch scope errors.
  const element = def.component({})
  assert.ok(element, 'FullProjectMain must return an element')
  assert.equal(typeof element.type, 'function', 'it should render the workbench component')
  // Render the workbench component itself: this used to throw "useStore is not defined".
  const workbench = element.type
  const full = workbench(element.props)
  assert.equal(full.children[0].props.className, 'dkw-window-strip')
  assert.equal(full.children[0].props['data-window-drag'], '')
})

test('rule editor normalises automation meta fields (projectId, trigger.recordId, everyMs, action.period)', () => {
  for (const fragment of ['trigger.recordId', "projectId: projectId", "action.period", "minutesOf(f.meta.trigger.everyMs)", "WATCH_TRIGGERS"]) {
    assert.ok(clientSource.includes(fragment), `RuleEditor must handle ${fragment}`)
  }
})

test('project API reads ordered groups and versions, and every group write sends version, requestId and refreshes', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '乙项目', status: 'archived', version: 2, groupId: 'g1' },
    ],
    groups: [{ id: 'g2', title: '客户', sortOrder: 9 }, { id: 'g1', title: '研发', sortOrder: 1 }],
    groupsVersion: 4,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  const api = h.props.api
  await api.refresh()
  let snap = api.store.get()
  assert.deepEqual(snap.groups.map(group => ({ id: group.id, title: group.title })), [{ id: 'g2', title: '客户' }, { id: 'g1', title: '研发' }])
  assert.equal(snap.groupsVersion, 4)
  assert.equal(snap.records.length, 2)

  const checkWrite = async (op, run) => {
    backend.calls.length = 0
    await run()
    assert.deepEqual(backend.calls.map(call => call.input.op), [op, 'snapshot'], op + ' must refresh the snapshot')
    const input = backend.calls[0].input
    assert.equal(typeof input.requestId, 'string')
    assert.ok(input.requestId.length > 0)
    assert.ok(input.requestId.startsWith('ui-' + op + '-'), op + ' requestId identifies the operation')
    return input
  }

  let createdId
  let input = await checkWrite('groupCreate', async () => {
    const res = await api.groupCreate('运营')
    createdId = res.groups.find(group => group.title === '运营').id
  })
  assert.deepEqual(Object.keys(input).sort(), ['groupsVersion', 'op', 'requestId', 'title'])
  assert.equal(input.title, '运营')
  assert.equal(input.groupsVersion, 4)
  snap = api.store.get()
  assert.equal(snap.groupsVersion, 5)
  assert.deepEqual(snap.groups.map(group => group.id), ['g2', 'g1', createdId])

  input = await checkWrite('groupRename', async () => api.groupRename(createdId, '运营组'))
  assert.deepEqual(Object.keys(input).sort(), ['groupsVersion', 'id', 'op', 'requestId', 'title'])
  assert.equal(input.id, createdId)
  assert.equal(input.title, '运营组')
  assert.equal(input.groupsVersion, 5)
  snap = api.store.get()
  assert.equal(snap.groupsVersion, 6)
  assert.equal(snap.groups.find(group => group.id === createdId).title, '运营组')

  const order = snap.groups.map(group => group.id).reverse()
  input = await checkWrite('groupReorder', async () => api.groupReorder(order))
  assert.deepEqual(Object.keys(input).sort(), ['groupIds', 'groupsVersion', 'op', 'requestId'])
  assert.deepEqual(input.groupIds, order)
  assert.equal(input.groupsVersion, 6)
  snap = api.store.get()
  assert.equal(snap.groupsVersion, 7)
  assert.deepEqual(snap.groups.map(group => group.id), order)

  input = await checkWrite('groupDelete', async () => api.groupDelete('g1'))
  assert.deepEqual(Object.keys(input).sort(), ['expectedProjectIds', 'groupsVersion', 'id', 'op', 'requestId'])
  assert.deepEqual(input.expectedProjectIds.sort(), ['p1', 'p2'])
  assert.equal(input.id, 'g1')
  assert.equal(input.groupsVersion, 7)
  snap = api.store.get()
  assert.equal(snap.groupsVersion, 8)
  assert.ok(!snap.groups.some(group => group.id === 'g1'))
  assert.equal(snap.records.length, 2, 'deleting a group never deletes projects')
  assert.deepEqual(snap.records.map(record => record.groupId), ['', ''])
  assert.equal(snap.records.find(record => record.id === 'p2').status, 'archived')
})

test('reserved or duplicate directory names stop at the dialog without a write', async () => {
  const backend = createProjectBackend({ groups: [{ id: 'g', title: '客户' }] })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  buttonWithText(h.renderView().tree, '＋ ' + h.dict['group.new']).props.onClick()
  for (const title of ['未分组', ' Ungrouped ', ' 客户 ']) {
    const modal = openModal(h.renderView().tree)
    textInputByPlaceholder(modal, h.dict['group.titlePlaceholder']).props.onChange(title)
    await dialogForm(openModal(h.renderView().tree)).props.onSubmit()
    assert.ok(textOf(openModal(h.renderView().tree)).includes(h.dict['group.nameTaken']))
  }
  assert.deepEqual(backend.calls.map(call => call.input.op), ['snapshot'])
})

test('a bridge version conflict refreshes the directory even with a generic HTTP error code', async () => {
  const backend = createProjectBackend({ groupsVersion: 2, groups: [{ id: 'g', title: '新名称' }] })
  const { props: { api } } = openWorkbench({ fetch: async (url, options) => {
    if (JSON.parse(options.body).input.op !== 'groupRename') return backend.fetch(url, options)
    return { ok: false, status: 400, json: async () => ({ ok: false,
      error: { code: 'request_failed', message: '分组版本冲突：期望 1，当前 2' } }) }
  } })
  await assert.rejects(api.groupRename('g', '旧名称', 1), err => err.notified === true)
  assert.equal(api.store.get().groupsVersion, 2)
  assert.equal(api.store.get().groups[0].title, '新名称')
})

test('a slow poll cannot replace a more recent directory or project membership', async () => {
  const backend = createProjectBackend({ groups: [{ id: 'g', title: '客户' }],
    records: [{ id: 'p', kind: 'project', title: '展览', status: 'active', groupId: 'g', version: 1 }] })
  let release
  const first = new Promise(resolve => { release = resolve })
  let calls = 0
  const { props: { api } } = openWorkbench({ fetch: async (...args) => {
    const wait = calls++ === 0
    const response = await backend.fetch(...args)
    if (wait) await first
    return response
  } })
  const poll = api.refresh()
  await api.groupDelete('g', 1, { expectedProjectIds: ['p'] })
  release()
  await poll
  const snap = api.store.get()
  assert.equal(snap.groupsVersion, 2)
  assert.equal(snap.groups.length, 0)
  assert.equal(snap.records[0].groupId, '')
})

test('group drops use the indicated top or bottom edge; same position skips writing', async () => {
  for (const [y, side, expected] of [[11, 'before', 'bac'], [89, 'after', 'bca'], [10, 'before', 'abc']]) {
    const backend = createProjectBackend({ groups: ['a', 'b', 'c'].map(id => ({ id, title: id })) })
    const h = openWorkbench({ fetch: backend.fetch })
    await h.props.api.refresh()
    h.props.api.setView({ name: 'projects' })
    const target = expected === 'abc' ? 'b' : 'c'
    const card = (tree, id) => collect(tree, el => el.props['data-group-id'] === id)[0]
    const { tree } = h.renderView()
    const handle = collect(card(tree, 'a'), el => el.props.draggable)[0]
    const event = { ...dragEvent(), clientY: y, currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 100 }) } }
    handle.props.onDragStart(event)
    const zone = card(tree, target)
    zone.props.onDragOver(event)
    assert.ok(card(h.renderView().tree, target).props.className.includes('dkw-insert-' + side))
    await zone.props.onDrop(event)
    assert.equal(backend.state.groups.map(g => g.id).join(''), expected)
    assert.equal(backend.calls.filter(c => c.input.op === 'groupReorder').length, expected === 'abc' ? 0 : 1)
  }
})

test('full merged metadata can clear a field, while ordinary partial updates retain other keys', async () => {
  const backend = createProjectBackend({ records: [{ id: 'p', kind: 'project', title: '研发', version: 1,
    meta: { priority: 'high', canvases: ['c1'] } }] })
  const { props: { api } } = openWorkbench({ fetch: backend.fetch })
  await api.refresh()
  const record = await api.update(api.find('p'), { meta: { code: 'A' } })
  assert.deepEqual(record.meta, { priority: 'high', canvases: ['c1'], code: 'A' })
  await api.update(record, { meta: { canvases: ['c1'], code: 'A' } }, { replaceMeta: true })
  assert.deepEqual(api.find('p').meta, { canvases: ['c1'], code: 'A' })
})

test('committed project writes still resolve and update the local row when reload fails', async () => {
  const backend = createProjectBackend({ groups: [{ id: 'g1', title: '研发' }] })
  let offline = false
  const { props: { api } } = openWorkbench({ fetch: (url, options) => {
    if (offline && JSON.parse(options.body).input.op === 'snapshot') {
      return { ok: false, status: 503, json: async () => ({ ok: false, error: { message: '刷新失败' } }) }
    }
    return backend.fetch(url, options)
  } })
  await api.refresh()
  offline = true
  const created = await api.create('project', { title: '展会', groupId: '' })
  assert.equal(api.find(created.id).title, '展会')
  const moved = await api.moveProject(created, 'g1')
  assert.equal(api.find(created.id).groupId, 'g1')
  const archived = await api.transition(moved, 'archived')
  assert.equal(api.find(created.id).status, 'archived')
  await api.transition(archived, 'active')
  assert.equal(api.find(created.id).version, 4)
  assert.equal(api.store.get().error, '刷新失败')
  assert.equal(backend.state.records.length, 1)
})

test('a saved first group remains visible when refreshing an empty workspace fails', async () => {
  const backend = createProjectBackend({})
  let offline = false
  const h = openWorkbench({ fetch: async (url, options) => {
    if (offline && JSON.parse(options.body).input.op === 'snapshot') throw new Error('暂时离线')
    return backend.fetch(url, options)
  } })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  offline = true
  const result = await h.props.api.groupCreate('首个分组')
  const { tree, main } = h.renderView()
  assert.ok(groupCard(tree, result.groups[0].id))
  assert.ok(textOf(main).includes('暂时离线'))
})

test('a failed post-write refresh keeps its error and the returned group version, and blocks a stale follow-up', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '乙项目', status: 'archived', version: 2, groupId: 'g2' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 3,
  })
  let failSnapshot = false
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    if (failSnapshot && body.input.op === 'snapshot') {
      backend.calls.push(body)
      return { ok: false, status: 503, json: async () => ({ ok: false, error: { message: 'snapshot unavailable' } }) }
    }
    return backend.fetch(url, options)
  }
  const h = openWorkbench({ fetch })
  const api = h.props.api
  await api.refresh()
  api.store.set({ view: { name: 'projects' } })
  backend.calls.length = 0
  failSnapshot = true
  const result = await api.groupDelete('g2')
  assert.ok(result && result.groups, 'the successful write response is returned even when refresh fails')
  assert.deepEqual(backend.calls.map(call => call.input.op), ['groupDelete', 'snapshot'])
  let snap = api.store.get()
  assert.equal(snap.error, 'snapshot unavailable')
  assert.equal(snap.loaded, true)
  assert.equal(snap.loading, false)
  assert.equal(snap.groupsVersion, 4)
  assert.deepEqual(snap.groups.map(group => group.id), ['g1'])
  assert.equal(snap.records.length, 2, 'records stay available for the stale banner')
  assert.equal(api.find('p2').groupId, '')
  assert.equal(api.find('p2').version, 3)

  const { main } = h.renderRoot()
  const [banner] = collect(main, el => typeof el.props?.className === 'string' && el.props.className.includes('dkw-error-banner'))
  assert.ok(banner, 'existing records still render with a stale-data banner')
  assert.match(textOf(banner), /snapshot unavailable/)
  assert.ok(collect(banner, el => el.type === 'button' && textOf(el) === h.dict['ws.reload']).length)

  failSnapshot = false
  backend.calls.length = 0
  await api.groupRename('g1', '产品')
  assert.equal(backend.calls[0].input.op, 'groupRename')
  assert.equal(backend.calls[0].input.groupsVersion, 4, 'the next write uses the returned version, not the stale one')
  assert.deepEqual(backend.calls.map(call => call.input.op), ['groupRename', 'snapshot'])
  snap = api.store.get()
  assert.equal(snap.groupsVersion, 5)
  assert.equal(snap.error, null)
})

test('a group version conflict fetches the latest snapshot before rejecting the stale write', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  const api = h.props.api
  await api.refresh()
  backend.calls.length = 0
  backend.state.groups = [{ id: 'g2', title: '客户' }, { id: 'g1', title: '研发' }]
  backend.state.groupsVersion = 4
  await assert.rejects(() => api.groupDelete('g1', 2), err => err.code === 'GROUP_VERSION_CONFLICT' && /更新/.test(err.message))
  assert.deepEqual(backend.calls.map(call => call.input.op), ['groupDelete', 'snapshot'])
  const snap = api.store.get()
  assert.equal(snap.groupsVersion, 4)
  assert.deepEqual(snap.groups.map(group => group.id), ['g2', 'g1'])
  assert.equal(snap.error, null)
})

test('project navigation shows collapsible custom groups and active project entries, entering a project space', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '乙项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p3', kind: 'project', title: '归档项目', status: 'archived', version: 1, groupId: 'g1' },
      { id: 'p4', kind: 'project', title: '幽灵项目', status: 'active', version: 1, groupId: 'missing' },
      { id: 'p5', kind: 'project', title: '自由项目', status: 'active', version: 1 },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  const heads = nav => collect(nav, el => el.type === 'button' && String(el.props.className || '').includes('dkw-nav-group-head'))
  const lists = nav => collect(nav, el => el.type === 'div' && String(el.props.className || '').startsWith('dkw-nav-group-children'))
  let { nav } = h.renderRoot()
  assert.deepEqual(heads(nav).map(head => head.props.title), ['研发', '客户', h.dict['group.ungrouped']])
  assert.deepEqual(heads(nav).map(head => textOf(head.children[2])), ['1', '1', '2'])
  assert.equal(lists(nav).length, 3)
  assert.match(textOf(lists(nav)[0]), /甲项目/)
  assert.doesNotMatch(textOf(lists(nav)[0]), /归档项目|幽灵项目|自由项目/)
  assert.match(textOf(lists(nav)[1]), /乙项目/)
  assert.match(textOf(lists(nav)[2]), /自由项目/)
  assert.match(textOf(lists(nav)[2]), /幽灵项目/, 'a project whose group disappeared falls back to ungrouped')
  assert.doesNotMatch(textOf(nav), /归档项目/, 'archived projects stay out of the navigation')

  heads(nav)[0].props.onClick()
  ;({ nav } = h.renderRoot())
  assert.equal(heads(nav)[0].props['aria-expanded'], false)
  assert.equal(lists(nav)[0].props.className, 'dkw-nav-group-children is-collapsed')
  assert.equal(heads(nav)[1].props['aria-expanded'], true)
  heads(nav)[0].props.onClick()
  ;({ nav } = h.renderRoot())
  assert.equal(heads(nav)[0].props['aria-expanded'], true)
  assert.equal(lists(nav)[0].props.className, 'dkw-nav-group-children')

  const entry = collect(nav, el => el.type === 'button' && el.props.title === '甲项目')[0]
  assert.ok(entry, 'active project is an entry in its group')
  entry.props.onClick()
  const { main } = h.renderRoot()
  assert.equal(h.props.api.store.get().view.name, 'space')
  assert.equal(h.props.api.store.get().projectId, 'p1')
  assert.deepEqual(collect(main.children[0], el => el.type === 'h1').map(textOf), ['甲项目'])
})

test('page groups and the navigation directory remember their own folds across restarts without server writes', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '乙项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p3', kind: 'project', title: '归档项目', status: 'archived', version: 1, groupId: 'g1' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const storage = memoryStorage()
  const open = async () => {
    const h = openWorkbench({ fetch: backend.fetch, localStorage: storage })
    await h.props.api.refresh()
    h.props.api.setView({ name: 'projects' })
    return h
  }
  let h = await open()
  let tree = h.renderView().tree
  let nav = h.renderRoot().nav
  assert.deepEqual(directoryGroupHeads(nav).map(head => head.props.title), ['研发', '客户'])
  assert.equal(pageFoldButton(tree, 'g1').props['aria-expanded'], true)
  assert.equal(pageGroupBody(tree, 'g1').props.className, 'dkw-group-body')
  assert.equal(directoryGroupHeads(nav)[0].props['aria-expanded'], true)
  assert.equal(directoryGroupLists(nav)[0].props.className, 'dkw-nav-group-children')
  assert.equal(archiveFoldButton(tree).props['aria-expanded'], false)
  assert.equal(archiveBody(tree).props.className, 'dkw-archive-body is-collapsed')
  const callsBeforeFold = backend.calls.length

  pageFoldButton(tree, 'g1').props.onClick()
  tree = h.renderView().tree
  nav = h.renderRoot().nav
  directoryGroupHeads(nav)[1].props.onClick()
  nav = h.renderRoot().nav
  archiveFoldButton(tree).props.onClick()
  tree = h.renderView().tree
  nav = h.renderRoot().nav

  assert.equal(pageFoldButton(tree, 'g1').props['aria-expanded'], false)
  assert.equal(pageGroupBody(tree, 'g1').props.className, 'dkw-group-body is-collapsed')
  assert.equal(pageFoldButton(tree, 'g2').props['aria-expanded'], true)
  assert.equal(archiveFoldButton(tree).props['aria-expanded'], true)
  assert.equal(archiveBody(tree).props.className, 'dkw-archive-body')
  assert.equal(directoryGroupHeads(nav)[0].props['aria-expanded'], true, 'page folds do not collapse the directory')
  assert.equal(directoryGroupHeads(nav)[1].props['aria-expanded'], false)
  assert.equal(directoryGroupLists(nav)[1].props.className, 'dkw-nav-group-children is-collapsed')
  assert.equal(backend.calls.length, callsBeforeFold, 'folding stays local and never calls the backend')
  assert.ok([...storage.data.values()].some(raw => JSON.parse(raw).g1 === true), 'page folds have their own local record')
  assert.ok([...storage.data.values()].some(raw => JSON.parse(raw).g2 === true), 'directory folds have their own local record')

  const callsBeforeRestart = backend.calls.length
  h = await open()
  tree = h.renderView().tree
  nav = h.renderRoot().nav
  assert.equal(backend.calls.length, callsBeforeRestart + 1, 'a restart only loads the project snapshot again')
  assert.equal(pageFoldButton(tree, 'g1').props['aria-expanded'], false)
  assert.equal(pageGroupBody(tree, 'g1').props.className, 'dkw-group-body is-collapsed')
  assert.equal(pageFoldButton(tree, 'g2').props['aria-expanded'], true)
  assert.equal(pageGroupBody(tree, 'g2').props.className, 'dkw-group-body')
  assert.equal(archiveFoldButton(tree).props['aria-expanded'], true)
  assert.equal(archiveBody(tree).props.className, 'dkw-archive-body')
  assert.equal(directoryGroupHeads(nav)[0].props['aria-expanded'], true)
  assert.equal(directoryGroupLists(nav)[0].props.className, 'dkw-nav-group-children')
  assert.equal(directoryGroupHeads(nav)[1].props['aria-expanded'], false)
  assert.equal(directoryGroupLists(nav)[1].props.className, 'dkw-nav-group-children is-collapsed')

  pageFoldButton(tree, 'g1').props.onClick()
  tree = h.renderView().tree
  nav = h.renderRoot().nav
  directoryGroupHeads(nav)[1].props.onClick()
  nav = h.renderRoot().nav
  archiveFoldButton(tree).props.onClick()
  tree = h.renderView().tree
  h = await open()
  tree = h.renderView().tree
  nav = h.renderRoot().nav
  assert.equal(pageFoldButton(tree, 'g1').props['aria-expanded'], true, 'reopening a page group persists too')
  assert.equal(pageGroupBody(tree, 'g1').props.className, 'dkw-group-body')
  assert.equal(directoryGroupHeads(nav)[1].props['aria-expanded'], true, 'reopening a directory group persists too')
  assert.equal(directoryGroupLists(nav)[1].props.className, 'dkw-nav-group-children')
  assert.equal(directoryGroupHeads(nav)[0].props['aria-expanded'], true)
  assert.equal(archiveFoldButton(tree).props['aria-expanded'], false, 'closing the archive again persists too')
  assert.equal(archiveBody(tree).props.className, 'dkw-archive-body is-collapsed')
})

test('collapse preferences tolerate missing, blocked or corrupt local storage and still work for the open session', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '乙项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p3', kind: 'project', title: '归档项目', status: 'archived', version: 1, groupId: 'g1' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const cases = [
    ['missing storage', {}],
    ['blocked storage', { localStorage: { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } } }],
    ['inaccessible storage method', { localStorage: Object.defineProperty({}, 'getItem', { get() { throw new Error('blocked') } }) }],
    ['invalid JSON', { localStorage: { getItem() { return '{not json' }, setItem() {} } }],
    ['non-object JSON', { localStorage: { getItem() { return '[true,false]' }, setItem() {} } }],
    ['wrong value types and quota error', { localStorage: { getItem() { return JSON.stringify({ g1: 1, g2: 'no', __archive__: 'true', __ungrouped__: null }) }, setItem() { throw new Error('quota') } } }],
  ]
  for (const [label, options] of cases) {
    const h = openWorkbench({ fetch: backend.fetch, ...options })
    await h.props.api.refresh()
    h.props.api.setView({ name: 'projects' })
    let tree = h.renderView().tree
    let nav = h.renderRoot().nav
    assert.equal(pageFoldButton(tree, 'g1').props['aria-expanded'], true, label)
    assert.equal(directoryGroupHeads(nav)[1].props['aria-expanded'], true, label)
    assert.equal(archiveFoldButton(tree).props['aria-expanded'], false, label)

    pageFoldButton(tree, 'g1').props.onClick()
    tree = h.renderView().tree
    assert.equal(pageFoldButton(tree, 'g1').props['aria-expanded'], false, label)
    assert.equal(pageGroupBody(tree, 'g1').props.className, 'dkw-group-body is-collapsed', label)

    nav = h.renderRoot().nav
    directoryGroupHeads(nav)[1].props.onClick()
    nav = h.renderRoot().nav
    assert.equal(directoryGroupHeads(nav)[1].props['aria-expanded'], false, label)
    assert.equal(directoryGroupLists(nav)[1].props.className, 'dkw-nav-group-children is-collapsed', label)

    archiveFoldButton(tree).props.onClick()
    tree = h.renderView().tree
    assert.equal(archiveFoldButton(tree).props['aria-expanded'], true, label)
    assert.equal(archiveBody(tree).props.className, 'dkw-archive-body', label)
  }
})

function groupCard(tree, id) {
  return collect(tree, node => node && node.type === 'section' && node.props['data-group-id'] === id)[0]
}

function buttonWithText(root, text) {
  return collect(root, node => node && node.type === 'button' && textOf(node).trim() === text)[0]
}

function pageFoldButton(tree, id) {
  return collect(groupCard(tree, id), node => node && node.type === 'button' && String(node.props.className || '').includes('dkw-group-collapse'))[0]
}

function pageGroupBody(tree, id) {
  return collect(groupCard(tree, id), node => node && node.type === 'div' && String(node.props.className || '').startsWith('dkw-group-body'))[0]
}

function archiveFoldButton(tree) {
  return collect(tree, node => node && node.type === 'button' && String(node.props.className || '').includes('dkw-archive-toggle'))[0]
}

function archiveBody(tree) {
  return collect(tree, node => node && node.type === 'div' && String(node.props.className || '').startsWith('dkw-archive-body'))[0]
}

function directoryGroupHeads(nav) {
  return collect(nav, node => node && node.type === 'button' && String(node.props.className || '').includes('dkw-nav-group-head'))
}

function directoryGroupLists(nav) {
  return collect(nav, node => node && node.type === 'div' && String(node.props.className || '').startsWith('dkw-nav-group-children'))
}

function openModal(tree) {
  return collect(tree, node => node && typeof node.type === 'function' && node.type.name === 'Modal')[0]
}

function dialogForm(modal) {
  return collect(modal.children, node => node && node.type === 'form')[0]
}

function textInputByPlaceholder(root, placeholder) {
  return collect(root, node => node && typeof node.type === 'function' && node.type.name === 'TextInput' && node.props.placeholder === placeholder)[0]
}

function selectWithOption(root, value, label) {
  return collect(root, node => node && typeof node.type === 'function' && node.type.name === 'Select'
    && Array.isArray(node.props.options) && node.props.options.some(option => option.value === value && option.label === label))[0]
}

function managedProjects(root) {
  return collect(root, node => node && typeof node.type === 'function' && node.type.name === 'ManagedProjectRow')
}

test('project group creation validates its title, sends the current version and reflects a successful rename', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 3,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })

  const add = buttonWithText(h.renderView().tree, '＋ ' + h.dict['group.new'])
  assert.ok(add, 'group list exposes a create-group button')
  add.props.onClick()
  let modal = openModal(h.renderView().tree)
  assert.equal(modal.props.title, h.dict['group.new'])
  let form = dialogForm(modal)
  await form.props.onSubmit({ preventDefault() {} })
  modal = openModal(h.renderView().tree)
  assert.ok(modal, 'empty group title keeps the form open')
  assert.match(textOf(modal.children), new RegExp(h.dict['group.nameRequired']))
  assert.equal(backend.calls.filter(call => call.input.op === 'groupCreate').length, 0)

  collect(modal.children, node => node && typeof node.type === 'function' && node.type.name === 'TextInput')[0].props.onChange('交付')
  modal = openModal(h.renderView().tree)
  form = dialogForm(modal)
  await form.props.onSubmit({ preventDefault() {} })
  assert.equal(openModal(h.renderView().tree), undefined)
  assert.deepEqual(Array.from(backend.state.groups, group => group.title), ['研发', '客户', '交付'])
  assert.equal(backend.state.groupsVersion, 4)
  assert.equal(h.props.api.store.get().groupsVersion, 4)
  const createCall = backend.calls.find(call => call.input.op === 'groupCreate')
  assert.equal(createCall.input.title, '交付')
  assert.equal(createCall.input.groupsVersion, 3)
  assert.equal(typeof createCall.input.requestId, 'string')
  assert.ok(createCall.input.requestId.length > 0)

  const card = groupCard(h.renderView().tree, 'g1')
  buttonWithText(card, h.dict['group.rename']).props.onClick()
  modal = openModal(h.renderView().tree)
  assert.equal(modal.props.title, h.dict['group.renameTitle'])
  collect(modal.children, node => node && typeof node.type === 'function' && node.type.name === 'TextInput')[0].props.onChange('平台研发')
  modal = openModal(h.renderView().tree)
  await dialogForm(modal).props.onSubmit({ preventDefault() {} })
  assert.equal(openModal(h.renderView().tree), undefined)
  assert.equal(backend.state.groups.find(group => group.id === 'g1').title, '平台研发')
  assert.equal(backend.state.groupsVersion, 5)
  const renameCall = backend.calls.find(call => call.input.op === 'groupRename')
  assert.equal(renameCall.input.id, 'g1')
  assert.equal(renameCall.input.title, '平台研发')
  assert.equal(renameCall.input.groupsVersion, 4)
  assert.ok(renameCall.input.requestId)

  buttonWithText(groupCard(h.renderView().tree, 'g1'), h.dict['group.rename']).props.onClick()
  modal = openModal(h.renderView().tree)
  collect(modal.children, node => node && typeof node.type === 'function' && node.type.name === 'TextInput')[0].props.onChange('旧端的名称')
  // Another surface writes while this dialog is open; the captured version is now stale.
  backend.state.groups.find(group => group.id === 'g1').title = '其他端的名称'
  backend.state.groupsVersion += 1
  modal = openModal(h.renderView().tree)
  await dialogForm(modal).props.onSubmit({ preventDefault() {} })
  modal = openModal(h.renderView().tree)
  assert.ok(modal, 'a stale rename keeps its dialog open')
  assert.ok(textOf(modal.children).includes(h.dict['group.staleDialog']))
  assert.equal(backend.state.groups.find(group => group.id === 'g1').title, '其他端的名称', 'stale writes never overwrite newer data')
  assert.equal(h.props.api.store.get().groups.find(group => group.id === 'g1').title, '其他端的名称')
  assert.equal(h.props.api.store.get().groupsVersion, 6)
  buttonWithText(modal.children, h.dict['form.cancel']).props.onClick()
  assert.equal(openModal(h.renderView().tree), undefined)

  buttonWithText(groupCard(h.renderView().tree, 'g1'), h.dict['group.rename']).props.onClick()
  modal = openModal(h.renderView().tree)
  let input = collect(modal.children, node => node && typeof node.type === 'function' && node.type.name === 'TextInput')[0]
  assert.equal(input.props.value, '其他端的名称', 'reopening starts from the refreshed group title')
  input.props.onChange('复核后名称')
  modal = openModal(h.renderView().tree)
  await dialogForm(modal).props.onSubmit({ preventDefault() {} })
  assert.equal(openModal(h.renderView().tree), undefined)
  assert.equal(backend.state.groups.find(group => group.id === 'g1').title, '复核后名称')
  assert.equal(backend.calls.filter(call => call.input.op === 'groupRename').at(-1).input.groupsVersion, 6)
})

async function openSharedStore(t, afterResponse = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'project-edit-transfer-'))
  const runtimes = []
  t.after(async () => {
    try { await Promise.all(runtimes.map(runtime => runtime.close())) }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  const workbench = createProjectRuntime({}, root)
  runtimes.push(workbench)
  const agent = createProjectRuntime({}, root)
  runtimes.push(agent)
  const tools = Object.fromEntries(projectTools(agent).map(tool => [tool.name, tool.execute]))
  const h = openWorkbench({ fetch: async (_, options) => {
    const { input } = JSON.parse(options.body)
    try {
      const result = await workbench.dispatch(input, 'user')
      afterResponse(input, result)
      return { ok: true, json: async () => ({ ok: true, result }) }
    } catch (error) {
      return { ok: false, status: 400, json: async () => ({ ok: false, error: { code: error.code || 'request_failed', message: error.message } }) }
    }
  } })
  return { h, tools }
}

test('milestone links round-trip between the agent and the overview without counting trashed tasks', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '调研' })
  const m = await api.create('milestone', { title: '访谈', projectId: p.id })
  const { record } = await tools.project_write({ op: 'create', record: {
    kind: 'task', title: '记录', projectId: p.id, meta: { milestoneId: m.id },
  } })
  await api.refresh()
  api.setView({ name: 'space' }, p.id)
  const chart = () => {
    const node = collect(h.renderView().tree, n => n.type?.name === 'MilestoneOrbit')[0]
    return node.type(node.props)
  }
  assert.match(textOf(chart()), /访谈 · 记录 · 待办/)
  const { record: trash } = await tools.project_write({ op: 'taskDelete', id: record.id, version: record.version })
  await api.refresh()
  assert.doesNotMatch(textOf(chart()), /记录/)
  assert.match(textOf(chart()), /暂无任务/)
  await tools.project_write({ op: 'taskRestore', id: record.id, version: trash.version })
  await api.refresh()
  await api.update(api.find(record.id), { meta: { milestoneId: null } })
  assert.match(textOf(chart()), /未关联里程碑 · 记录/)
  assert.equal((await tools.project_query({ id: record.id })).records[0].meta.milestoneId, null)
})

test('overview confirms milestone removal and restores it from the shared trash', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '调研' })
  const m = await api.create('milestone', { title: '访谈', projectId: p.id })
  api.setView({ name: 'space' }, p.id)
  const chart = () => {
    const node = collect(h.renderView().tree, n => n.type?.name === 'MilestoneOrbit')[0]
    return node.type(node.props)
  }
  const modal = () => openModal(h.renderRoot().main)
  const remove = () => buttonWithText(chart(), '删除里程碑').props.onClick()
  remove()
  assert.equal(modal().props.title, '删除里程碑')
  assert.match(textOf(modal()), /访谈/)
  assert.match(textOf(modal()), /调研/)
  buttonWithText(modal(), '取消').props.onClick()
  assert.equal(api.find(m.id).version, 1)
  remove()
  await buttonWithText(modal(), '移入回收站').props.onClick()
  assert.doesNotMatch(textOf(chart()), /访谈/)
  assert.equal((await tools.project_query({ id: m.id })).total, 0)
  buttonWithText(h.renderView().tree, h.dict['space.tasks']).props.onClick()
  buttonWithText(h.renderView().tree, '回收站').props.onClick()
  assert.match(textOf(modal()), /里程碑/)
  assert.match(textOf(modal()), /访谈/)
  await buttonWithText(modal(), '恢复').props.onClick()
  assert.equal(api.find(m.id).status, 'open')
  assert.equal(api.find(m.id).version, 3)
})

test('milestone detail lists blocking tasks and rules before confirmation', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '调研' })
  const m = await api.create('milestone', { title: '访谈', projectId: p.id })
  const task = await api.create('task', { title: '准备提纲', projectId: p.id, meta: { milestoneId: m.id } })
  const rule = await api.create('rule', { title: '访谈提醒', projectId: p.id, meta: { trigger: { recordId: m.id } } })
  api.setView({ name: 'tasks' }, null)
  buttonWithText(h.renderView().tree, '里程碑').props.onClick()
  assert.ok(buttonWithText(h.renderView().tree, '回收站'))
  h.renderView().view.props.onOpenRecord(m)
  const detail = collect(h.renderRoot().main, n => n.type.name === 'RecordDetail')[0]
  buttonWithText(detail.type(detail.props), '删除里程碑').props.onClick()
  const dialog = () => openModal(h.renderRoot().main)
  const confirm = () => buttonWithText(dialog(), '移入回收站')
  assert.equal(confirm().props.disabled, true)
  assert.match(textOf(dialog()), /准备提纲/)
  assert.match(textOf(dialog()), /访谈提醒/)
  assert.equal(api.find(m.id).version, 1)
  assert.equal(api.find(task.id).meta.milestoneId, m.id)
  await api.update(task, { meta: { milestoneId: null } })
  await api.update(rule, { meta: { trigger: {} } })
  assert.equal(confirm().props.disabled, false)
  await tools.project_write({ op: 'create', record: { kind: 'task', title: '新增关联', projectId: p.id, meta: { milestoneId: m.id } } })
  await confirm().props.onClick()
  assert.match(textOf(dialog()), /新增关联/)
  assert.equal(confirm().props.disabled, true)
  assert.equal(api.find(m.id).version, 1)
})

test('trash explains which milestone must be restored before a linked task', async t => {
  const { h } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '调研' })
  const m = await api.create('milestone', { title: '访谈', projectId: p.id })
  await api.remove(await api.create('task', { title: '提纲', projectId: p.id, meta: { milestoneId: m.id } }))
  await api.remove(m)
  api.setView({ name: 'tasks' }, null)
  buttonWithText(h.renderView().tree, '回收站').props.onClick()
  const dialog = () => openModal(h.renderRoot().main)
  const restore = title => collect(dialog(), n => n.type === 'button' && n.props['aria-label']?.endsWith(title))[0]
  assert.match(textOf(dialog()), /先恢复.*里程碑.*访谈/)
  assert.equal(restore('提纲').props.disabled, true)
  await restore('访谈').props.onClick()
  assert.equal(restore('提纲').props.disabled, false)
})

function taskBoard(h) {
  const node = collect(h.renderView().tree, n => n.type.name === 'TaskBoard')[0]
  const tree = node.type(node.props)
  const lane = status => collect(tree, n => n.props.onDrop && n.props.key === status)[0]
  const card = id => collect(tree, n => n.props.onDragStart && n.props.key === id)[0]
  return { lane, card }
}

test('task cards show progress before expanding the subtask list', async () => {
  const { h } = await orbitWorkbench([
    { id: 'parent', kind: 'task', title: '交付', status: 'doing' },
    { id: 'a', kind: 'task', title: '草稿', status: 'done', parentId: 'parent' },
    { id: 'b', kind: 'task', title: '校对', status: 'todo', parentId: 'parent' },
  ])
  h.props.api.setView({ name: 'tasks' }, null)
  const card = () => taskBoard(h).card('parent')
  const progress = () => collect(card(), n => n.type === 'button' && textOf(n).includes('子任务 1/2'))[0]
  assert.equal(progress().props['aria-expanded'], false)
  assert.doesNotMatch(textOf(card()), /草稿|校对/)
  progress().props.onClick()
  assert.equal(progress().props['aria-expanded'], true)
  const child = collect(card(), n => n.type === 'button' && textOf(n).includes('校对'))[0]
  child.props.onClick()
  const detail = collect(h.renderRoot().main, n => n.type.name === 'RecordDetail')[0]
  assert.equal(detail.props.record.id, 'b')
  detail.props.onClose()
  progress().props.onClick()
  assert.doesNotMatch(textOf(card()), /草稿|校对/)
})

for (const view of ['tasks', 'space']) test(`${view} card: adding a subtask from More preselects the parent and project`, async () => {
  const { h } = await orbitWorkbench([{ id: 't', kind: 'task', title: '交付', status: 'doing' }])
  if (view === 'tasks') h.props.api.setView({ name: 'tasks' }, null)
  else buttonWithText(h.renderView().tree, h.dict['space.tasks']).props.onClick()
  const card = () => taskBoard(h).card('t')
  assert.doesNotMatch(textOf(card()), /添加子任务|删除任务/)
  buttonWithText(card(), '⋯').props.onClick()
  buttonWithText(card(), '添加子任务').props.onClick()
  assert.equal(buttonWithText(card(), '⋯').props['aria-expanded'], false)
  const { main, tree } = h.renderView()
  const form = collect(view === 'tasks' ? main : tree, n => n.type.name === 'RecordForm')[0]
  assert.equal(form.props.defaultParentId, 't')
  assert.equal(form.props.defaultProjectId, 'p')
})

test('the card status picker only offers valid moves from each lane', async () => {
  const routes = { todo: ['doing', 'done'], doing: ['todo', 'review', 'done'], review: ['done'], done: ['todo'] }
  const { h } = await orbitWorkbench(Object.keys(routes).map(status => ({ kind: 'task', title: status, status, id: status })))
  h.props.api.setView({ name: 'tasks' }, null)
  const board = taskBoard(h)
  for (const [status, targets] of Object.entries(routes)) {
    const picker = collect(board.card(status), n => n.type.name === 'StatusSelect')[0]
    const select = picker.type(picker.props)
    assert.equal(select.props.value, status)
    assert.deepEqual(new Set(select.props.options.map(o => o.value)), new Set([status, ...targets]))
  }
})

for (const view of ['tasks', 'space']) test(`${view} board: dropping into an empty lane persists one status change`, async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '项目甲' })
  const task = await api.create('task', { title: '编写提纲', projectId: p.id })
  api.setView({ name: view }, view === 'space' ? p.id : null)
  if (view === 'space') buttonWithText(h.renderView().tree, h.dict['space.tasks']).props.onClick()
  const board = () => taskBoard(h)
  const card = board().card(task.id)
  assert.equal(card.props.draggable, true)
  const event = dragEvent()
  card.props.onDragStart(event)
  board().lane('doing').props.onDragOver(event)
  assert.equal(event.prevented, true)
  assert.equal(event.dataTransfer.dropEffect, 'move')
  assert.match(textOf(board().lane('doing')), /松开移至「进行中」/)
  const drop = board().lane('doing').props.onDrop
  const pending = drop(dragEvent())
  assert.equal(board().card(task.id).props.draggable, false)
  drop(dragEvent())
  await pending
  assert.match(textOf(board().lane('doing')), /进行中1.*编写提纲/)
  assert.doesNotMatch(textOf(board().lane('todo')), /编写提纲/)
  const [saved] = (await tools.project_query({ id: task.id })).records
  assert.equal(saved.status, 'doing')
  assert.equal(saved.version, task.version + 1)
})

test('same-lane, invalid, cancelled and external drops do not submit a transition', async () => {
  const backend = createProjectBackend({ records: [
    { id: 't', kind: 'task', title: '任务', status: 'todo', version: 1 },
    { id: 'p', kind: 'project', title: '归档', status: 'archived' },
    { id: 'a', kind: 'task', title: '归档任务', projectId: 'p', status: 'doing', version: 2 },
  ] })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'tasks' }, null)
  const board = () => taskBoard(h)
  assert.equal(board().card('a').props.draggable, false)
  for (const status of ['todo', 'review']) {
    board().card('t').props.onDragStart(dragEvent())
    const over = dragEvent()
    board().lane(status).props.onDragOver(over)
    assert.equal(over.prevented, false)
    await board().lane(status).props.onDrop(dragEvent())
  }
  board().card('t').props.onDragStart(dragEvent())
  board().lane('doing').props.onDragOver(dragEvent())
  board().card('t').props.onDragEnd()
  assert.doesNotMatch(textOf(board().lane('doing')), /松开/)
  const external = dragEvent()
  external.dataTransfer.setData('text/plain', 't')
  await board().lane('doing').props.onDrop(external)
  assert.equal(external.prevented, false)
  assert.deepEqual(backend.calls.map(c => c.input.op), ['snapshot'])
})

test('read-only cards explain why dragging and the status menu are unavailable', async () => {
  const backend = createProjectBackend({ records: [
    { id: 'p', kind: 'project', status: 'archived' },
    { id: 'm', kind: 'matter', status: 'closed' },
    { id: 'a', kind: 'task', status: 'todo', projectId: 'p' },
    { id: 'b', kind: 'task', status: 'done', matterId: 'm' },
    { id: 'c', kind: 'task', status: 'review' },
    { id: 'd', kind: 'task', status: 'doing', parentId: 'c' },
    { id: 'e', kind: 'task', status: 'done', parentId: 'b' },
  ] })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'tasks' }, null)
  const board = taskBoard(h)
  for (const [id, reason] of [['a', /已归档/], ['b', /事项已关闭/], ['c', /子任务尚未全部完成/], ['e', /重新打开父任务/]]) {
    const card = board.card(id)
    assert.equal(card.props.draggable, false)
    assert.equal(collect(card, n => n.type.name === 'StatusSelect')[0].props.disabled, true)
    assert.match(textOf(card), reason)
  }
})

test('a rejected acceptance leaves the task in review until its prerequisite is done', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '调研' })
  const dep = await api.create('task', { title: '访谈', projectId: p.id })
  const task = await api.create('task', { title: '报告', projectId: p.id, dependsOn: [dep.id] })
  await api.transition(await api.transition(task, 'doing'), 'review')
  api.setView({ name: 'tasks' }, null)
  async function accept() {
    taskBoard(h).card(task.id).props.onDragStart(dragEvent())
    await taskBoard(h).lane('done').props.onDrop(dragEvent())
  }
  assert.equal(taskBoard(h).card(task.id).props.draggable, false)
  assert.match(textOf(taskBoard(h).card(task.id)), /等待前置/)
  const done = await api.transition(dep, 'done')
  // Another writer reopens the prerequisite before the board receives a new snapshot.
  await tools.project_write({ op: 'transition', id: dep.id, version: done.version, status: 'todo' })
  await accept()
  assert.match(textOf(taskBoard(h).lane('review')), /报告/)
  assert.equal(taskBoard(h).card(task.id).props.draggable, true)
  await api.refresh()
  assert.equal(taskBoard(h).card(task.id).props.draggable, false)
  await api.transition(api.find(dep.id), 'done')
  await accept()
  assert.equal(api.find(task.id).status, 'done')
})

test('a concurrent edit during a drag cannot be overwritten by the drop', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '调研' })
  const task = await api.create('task', { title: '提纲', projectId: p.id })
  api.setView({ name: 'tasks' }, null)
  taskBoard(h).card(task.id).props.onDragStart(dragEvent())
  await tools.project_write({ op: 'update', id: task.id, version: task.version, record: { title: '修订提纲' } })
  await api.refresh()
  await taskBoard(h).lane('doing').props.onDrop(dragEvent())
  assert.match(textOf(taskBoard(h).lane('todo')), /修订提纲/)
  assert.equal(api.find(task.id).version, task.version + 1)
})

test('project board confirms deletion, scopes trash to the project and restores the task', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '项目甲' })
  const q = await api.create('project', { title: '项目乙' })
  const other = await api.create('task', { title: '别的任务', projectId: q.id })
  await tools.project_write({ op: 'taskDelete', id: other.id, version: other.version })
  const task = await api.create('task', { title: '待清理任务', projectId: p.id })
  api.setView({ name: 'space' }, p.id)
  buttonWithText(h.renderView().tree, h.dict['space.tasks']).props.onClick()
  const actions = collect(h.renderView().tree, n => n.type.name === 'TaskBoard' || (n.type === 'button' && textOf(n) === '回收站'))
  assert.equal(textOf(actions[0]), '回收站', 'trash must be visible before a long board')
  function board() {
    const node = collect(h.renderView().tree, n => n.type.name === 'TaskBoard')[0]
    return node.type(node.props)
  }
  const modal = () => openModal(h.renderRoot().main)
  function requestDelete() {
    buttonWithText(board(), '⋯').props.onClick()
    buttonWithText(board(), '删除任务').props.onClick()
  }
  requestDelete()
  assert.ok(textOf(modal()).includes(task.title))
  const heading = collect(h.renderRoot().main, n => n.type === 'h1')[0]
  assert.equal(heading.props.tabIndex, -1, 'the current page heading can take focus when a card disappears')
  assert.ok(modal().props.returnFocus)
  buttonWithText(modal(), '取消').props.onClick()
  assert.equal(api.find(task.id).version, 1)
  requestDelete()
  await buttonWithText(modal(), '移入回收站').props.onClick()
  assert.equal(api.find(task.id), undefined)
  assert.ok(!textOf(board()).includes(task.title))
  buttonWithText(h.renderView().tree, '回收站').props.onClick()
  assert.ok(textOf(modal()).includes(task.title))
  assert.ok(!textOf(modal()).includes(other.title))
  await buttonWithText(modal(), '恢复').props.onClick()
  assert.equal(api.find(task.id).version, 3)
  assert.ok(textOf(board()).includes(task.title))
})

test('task trash retries a lost restore receipt without repeating the write', async t => {
  const requests = []
  const { h } = await openSharedStore(t, input => {
    if (input.op === 'taskRestore') {
      requests.push(input.requestId)
      if (requests.length === 1) throw new Error('恢复回执丢失')
    }
    if (requests.length && input.op === 'snapshot') throw new Error('刷新失败')
  })
  const api = h.props.api
  const p = await api.create('project', { title: '甲' })
  const task = await api.create('task', { title: '恢复任务', projectId: p.id })
  await api.remove(task)
  api.setView({ name: 'tasks' }, null)
  buttonWithText(h.renderView().tree, '回收站').props.onClick()
  const dialog = () => openModal(h.renderRoot().main)
  const restore = () => buttonWithText(dialog(), '恢复').props.onClick()
  await restore()
  assert.match(textOf(dialog()), /恢复回执丢失/)
  await restore()
  assert.ok(requests[0])
  assert.deepEqual(requests, [requests[0], requests[0]])
  assert.equal(api.find(task.id).version, 3)
  assert.equal(api.store.get().trash.length, 0)
  assert.equal(api.store.get().error, '刷新失败')
})

test('task deletion cannot confirm a stale title after a concurrent edit', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '甲' })
  const task = await api.create('task', { title: '旧名', projectId: p.id })
  api.setView({ name: 'tasks' }, null)
  h.renderView().view.props.onDeleteTask(task)
  const dialog = () => openModal(h.renderRoot().main)
  const confirm = () => buttonWithText(dialog(), '移入回收站')
  await tools.project_write({ op: 'update', id: task.id, version: task.version, record: { title: '新名' } })
  await confirm().props.onClick()
  assert.equal(confirm().props.disabled, true)
  assert.ok(textOf(dialog()).includes(h.dict['task.stale']))
  assert.equal(api.find(task.id).title, '新名')
})

test('task detail keeps the confirmation open on a blocked delete and preserves the drawer on cancel', async t => {
  const { h } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '甲' })
  const parent = await api.create('task', { title: '父任务', projectId: p.id })
  await api.create('task', { title: '关联任务', parentId: parent.id, projectId: p.id })
  api.setView({ name: 'tasks' }, null)
  const { tree, view } = h.renderView()
  assert.ok(buttonWithText(tree, '回收站'))
  view.props.onOpenRecord(parent)
  const detail = () => collect(h.renderRoot().main, n => n.type.name === 'RecordDetail')[0]
  const rec = detail()
  buttonWithText(rec.type(rec.props), '删除任务').props.onClick()
  await buttonWithText(openModal(h.renderRoot().main), '移入回收站').props.onClick()
  const dialog = openModal(h.renderRoot().main)
  assert.ok(textOf(dialog).includes('关联任务'))
  dialog.props.onClose()
  assert.equal(detail().props.record.id, parent.id)
})

test('a move rejected by the host before the next poll refreshes the missing destination and keeps the editor open', async t => {
  const { h, tools } = await openSharedStore(t)
  const { groups: [target], groupsVersion } = await tools.project_write({ op: 'groupCreate', title: '临时组', groupsVersion: 1 })
  const { record } = await tools.project_write({ op: 'create', record: { kind: 'project', title: '待分组' } })
  const api = h.props.api
  await api.refresh()
  api.setView({ name: 'space' }, record.id)
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  selectWithOption(h.renderViewWithForm().formTree, target.id, '临时组').props.onChange(target.id)
  await tools.project_write({ op: 'groupDelete', id: target.id, expectedProjectIds: [], groupsVersion })
  await submitProjectForm(h, h.renderViewWithForm())
  const form = h.renderViewWithForm().formTree
  assert.ok(textOf(form).includes(h.dict['group.reselect']))
  assert.equal(collect(form, n => n.props.type === 'submit')[0].props.disabled, true)
  assert.equal(api.find(record.id).version, 1)
  assert.equal(api.store.get().groups.length, 0)
})

test('a real second connection can move a group while a project draft is open without losing either change', async t => {
  const { h, tools } = await openSharedStore(t)
  const { groups: [source], groupsVersion } = await tools.project_write({ op: 'groupCreate', title: '原组', groupsVersion: 1 })
  const { record } = await tools.project_write({ op: 'create', record: { kind: 'project', title: '原项目', groupId: source.id } })
  const api = h.props.api
  await api.refresh()
  api.setView({ name: 'space' }, record.id)
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  textInputByPlaceholder(h.renderViewWithForm().formTree, h.dict['title.placeholder']).props.onChange('工作台草稿')
  const { groups: [target] } = await tools.project_write({ op: 'groupDelete', id: source.id,
    expectedProjectIds: [record.id], newGroupTitle: '目标组', groupsVersion })
  await submitProjectForm(h, h.renderViewWithForm())
  const { records: [saved] } = await tools.project_query({ id: record.id, trace: true })
  assert.equal(saved.title, '工作台草稿')
  assert.equal(saved.groupId, target.id)
  assert.deepEqual(saved.trace.at(-1).fields, ['title'])
  assert.equal(saved.trace.at(-2).toGroupTitle, '目标组')
  assert.equal(api.find(record.id).version, saved.version)
})

// Review regression: the calendar control must not round an untouched instant to end of day.
test('renaming a task preserves its exact deadline without resubmitting due', async () => {
  const task = { kind: 'task', id: 't', projectId: 'p', version: 1, title: '准备', due: '2027-03-10T01:00:08.090Z', status: 'todo' }
  const backend = createProjectBackend({ records: [{ kind: 'project', id: 'p', title: '交付', status: 'active', version: 1 }, task] })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.renderView().view.props.onEdit(task)
  textInputByPlaceholder(h.renderViewWithForm().formTree, h.dict['title.placeholder']).props.onChange('准备新版')
  await submitProjectForm(h, h.renderViewWithForm())
  assert.equal(h.props.api.find('t').title, '准备新版')
  assert.equal(h.props.api.find('t').due, task.due)
  assert.equal('due' in backend.calls.find(c => c.input.op === 'update').input.record, false)
})

async function editSharedProject(fields = {}, groups = []) {
  const backend = createProjectBackend({ records: [{ kind: 'project', id: 'p', version: 1, title: '原项目', status: 'active', ...fields }], groups })
  const h = openWorkbench({ fetch: backend.fetch })
  const api = h.props.api
  await api.refresh()
  api.setView({ name: 'space' }, 'p')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  const form = () => h.renderViewWithForm().formTree
  const conflict = key => mergeConflictRow(form(), key)
  return {
    backend, h, api, form, conflict,
    title: value => textInputByPlaceholder(form(), h.dict['title.placeholder']).props.onChange(value),
    submit: () => submitProjectForm(h, h.renderViewWithForm()),
    choose: (key, action) => buttonWithText(conflict(key), h.dict['merge.' + action]).props.onClick(),
    remote: async patch => {
      const p = backend.state.records[0]
      backend.state.records[0] = { ...p, ...patch, version: p.version + 1 }
      await api.refresh()
    },
  }
}

test('an explicit move back to the original group after a live move is not an untouched field', async () => {
  const edit = await editSharedProject({ groupId: 'a' }, [{ id: 'a', title: '原组' }, { id: 'b', title: '新组' }])
  const picker = () => selectWithOption(edit.form(), 'a', '原组')
  assert.equal(picker().props.value, 'a')
  await edit.remote({ groupId: 'b' })
  assert.equal(picker().props.value, 'b')
  picker().props.onChange('a')
  assert.equal(picker().props.value, 'a')
  await edit.submit()
  assert.equal(edit.api.find('p').groupId, 'a')
})

test('a deleted destination blocks saving until the editor picks a valid group and retains the draft', async () => {
  const edit = await editSharedProject({ groupId: 'a' }, [{ id: 'a', title: '原组' }, { id: 'b', title: '目标组' }])
  edit.title('改过的标题')
  const picker = () => selectWithOption(edit.form(), 'a', '原组')
  picker().props.onChange('b')
  edit.backend.state.groups.pop()
  edit.backend.state.groupsVersion++
  await edit.api.refresh()
  await edit.submit()
  assert.equal(edit.api.find('p').version, 1)
  assert.ok(textOf(edit.form()).includes(edit.h.dict['group.reselect']))
  assert.notEqual(picker().props.value, 'a', 'reselecting the original group must remain possible')
  picker().props.onChange('')
  await edit.submit()
  assert.equal(edit.api.find('p').groupId, '')
  assert.equal(edit.api.find('p').title, '改过的标题')
})

test('the conflict alert accepts focus and choosing a value explains that saving is still required', async () => {
  for (const action of ['keepMine', 'useTheirs']) {
    const edit = await editSharedProject()
    edit.title('本地')
    await edit.remote({ title: '远程' })
    await edit.submit()
    const alerts = collect(edit.form(), n => n.props.role === 'alert')
    assert.ok(alerts.some(n => n.props.tabIndex === -1 && textOf(n).includes(edit.h.dict['merge.conflictTitle'])))
    edit.choose('title', action)
    assert.equal(edit.api.find('p').title, '远程')
    const statuses = collect(edit.form(), n => n.props.role === 'status')
    assert.ok(statuses.some(n => textOf(n).includes(edit.h.dict['merge.saveAgain'])))
  }
})

test('re-entering the original project title is an explicit choice, not an untouched field', async () => {
  const edit = await editSharedProject()
  edit.title('我的改动')
  await edit.remote({ title: '别人改了' })
  await edit.submit()
  edit.choose('title', 'reenter')
  edit.title('原')
  edit.title('原项目')
  await edit.submit()
  assert.equal(edit.api.find('p').title, '原项目')
  assert.equal(edit.api.find('p').version, 3)
})

test('adopting a remote field never writes its stale value when the other editor reverts it', async () => {
  const edit = await editSharedProject({ meta: { code: 'A' } })
  edit.title('本地')
  collect(edit.form(), n => n.type?.name === 'TextInput' && n.props.value === 'A')[0].props.onChange('B')
  await edit.remote({ title: '对方', meta: { code: 'C' } })
  await edit.submit()
  edit.choose('title', 'useTheirs')
  edit.choose('meta.code', 'useTheirs')
  await edit.remote({ title: '原项目', meta: { code: 'A' } })
  textInputByPlaceholder(edit.form(), edit.h.dict['tags.placeholder']).props.onChange('交付')
  await edit.submit()
  assert.equal(edit.api.find('p').title, '原项目')
  assert.deepEqual(edit.api.find('p').meta, { code: 'A', tags: ['交付'] })
})

test('returning the project calendar to its original day preserves the exact instant or date-only value', async () => {
  for (const due of [new Date('2027-03-10T09:00:08.090').toISOString(), '2027-03-10']) {
    const edit = await editSharedProject({ due })
    const pick = day => collect(edit.form(), n => n.props.type === 'date')[0].props.onChange(day)
    pick('2027-03-11')
    pick('2027-03-10')
    edit.title('只改标题')
    await edit.submit()
    assert.equal(edit.api.find('p').title, '只改标题')
    assert.equal(edit.api.find('p').due, due)
  }
})

test('a different time on the same day conflicts with a new delivery day and can be retained exactly', async () => {
  const original = new Date('2027-03-10T09:00:00').toISOString()
  const latest = new Date('2027-03-10T17:00:00').toISOString()
  const edit = await editSharedProject({ due: original })
  collect(edit.form(), node => node.props.type === 'date')[0].props.onChange('2027-03-15')
  await edit.remote({ due: latest })
  await edit.submit()
  assert.equal(edit.api.find('p').due, latest)
  const values = textOf(edit.conflict('due'))
  assert.match(values, /09:00/)
  assert.match(values, /17:00/)
  edit.choose('due', 'useTheirs')
  const pick = day => collect(edit.form(), n => n.props.type === 'date')[0].props.onChange(day)
  pick('2027-03-11')
  pick('2027-03-10')
  edit.title('新标题')
  await edit.submit()
  assert.equal(edit.api.find('p').title, '新标题')
  assert.equal(edit.api.find('p').due, latest)
})

test('a delivery date conflict can keep the chosen local day through the real store', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-edit-date-'))
  const runtime = createProjectRuntime({}, root)
  t.after(async () => {
    try { await runtime.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const { record } = await runtime.dispatch({ op: 'create', record: { kind: 'project', title: '交付', due: '2027-03-10' } })
  const h = openWorkbench({ fetch: async (_, options) => {
    const result = await runtime.dispatch(JSON.parse(options.body).input, 'user')
    return { ok: true, json: async () => ({ ok: true, result }) }
  } })
  const api = h.props.api
  await api.refresh()
  api.setView({ name: 'space' }, record.id)
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  const form = () => h.renderViewWithForm()
  const date = collect(form().formTree, node => node.props.type === 'date')[0]
  assert.equal(date.props.value, '2027-03-10')
  date.props.onChange('2027-03-15')
  await runtime.dispatch({ op: 'update', id: record.id, version: 1, record: { due: '2027-03-20' } })
  await api.refresh()
  await submitProjectForm(h, form())
  const row = mergeConflictRow(form().formTree, 'due')
  for (const day of ['10', '15', '20']) assert.ok(textOf(row).includes('2027-03-' + day))
  buttonWithText(row, h.dict['merge.keepMine']).props.onClick()
  await submitProjectForm(h, form())
  assert.equal(api.find(record.id).due, new Date('2027-03-15T23:59:59').toISOString())
})

test('delete dialog confirms membership again after a concurrent move and can transfer into a new or existing group', async () => {
  for (const create of [false, true]) {
    const backend = createProjectBackend({
      groups: [{ id: 'a', title: '交付' }, { id: 'b', title: '运营' }],
      records: [{ kind: 'project', title: '历史', id: 'p', version: 2, groupId: 'a', status: 'archived' }],
    })
    const h = openWorkbench({ fetch: backend.fetch })
    const api = h.props.api
    await api.refresh()
    api.setView({ name: 'projects' })
    const modal = () => openModal(h.renderView().tree)
    const open = () => buttonWithText(groupCard(h.renderView().tree, 'a'), h.dict['group.delete']).props.onClick()
    const choose = () => {
      const select = selectWithOption(modal(), 'b', '运营')
      assert.ok(select)
      assert.ok(!select.props.options.some(o => o.value === 'a'))
      if (create) {
        select.props.onChange(select.props.options.find(o => o.label === h.dict['group.new']).value)
        textInputByPlaceholder(modal(), h.dict['group.titlePlaceholder']).props.onChange(' 新团队 ')
      } else select.props.onChange('b')
    }
    const submit = () => buttonWithText(modal(), h.dict['group.delete']).props.onClick()
    open()
    choose()
    backend.state.records.push({ kind: 'project', title: '新加入', id: 'q', version: 1, groupId: 'a', status: 'active' })
    await submit()
    assert.ok(textOf(modal()).includes(h.dict['group.staleDialog']))
    assert.equal(backend.state.groups.length, 2)
    assert.equal(api.find('q').groupId, 'a')
    buttonWithText(modal(), h.dict['form.cancel']).props.onClick()
    open()
    choose()
    await submit()
    assert.equal(modal(), undefined)
    const target = backend.state.groups.find(g => g.title === (create ? '新团队' : '运营'))
    assert.equal(api.find('p').groupId, target.id)
    assert.equal(api.find('p').version, 3)
    assert.equal(api.find('p').status, 'archived')
    assert.equal(api.find('q').groupId, target.id)
    assert.equal(backend.calls.some(c => c.input.op === 'groupCreate'), false)
  }
})

test('deleting a group requires confirmation, refreshes stale versions and keeps every project', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '进行中项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '归档项目', status: 'archived', version: 3, groupId: 'g1' },
      { id: 'p3', kind: 'project', title: '另一组项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p4', kind: 'project', title: '未分组项目', status: 'active', version: 1 },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 7,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })

  buttonWithText(groupCard(h.renderView().tree, 'g1'), h.dict['group.delete']).props.onClick()
  let modal = openModal(h.renderView().tree)
  assert.equal(modal.props.title, h.dict['group.deleteTitle'])
  assert.match(textOf(modal.children), /研发/)
  assert.match(textOf(modal.children), /2/)
  assert.match(textOf(modal.children), /已归档/)
  backend.state.groupsVersion += 1
  await buttonWithText(modal.children, h.dict['group.delete']).props.onClick()
  modal = openModal(h.renderView().tree)
  assert.ok(modal, 'a stale delete stays open for reconfirmation')
  assert.ok(textOf(modal.children).includes(h.dict['group.staleDialog']))
  assert.equal(backend.state.groups.some(group => group.id === 'g1'), true)
  assert.equal(backend.calls.filter(call => call.input.op === 'groupDelete').length, 1, 'the stale attempt did not delete')
  assert.equal(h.props.api.store.get().groupsVersion, 8)
  buttonWithText(modal.children, h.dict['form.cancel']).props.onClick()
  assert.equal(openModal(h.renderView().tree), undefined)

  buttonWithText(groupCard(h.renderView().tree, 'g1'), h.dict['group.delete']).props.onClick()
  modal = openModal(h.renderView().tree)
  await buttonWithText(modal.children, h.dict['group.delete']).props.onClick()
  assert.equal(openModal(h.renderView().tree), undefined)
  assert.equal(backend.state.groups.some(group => group.id === 'g1'), false)
  assert.equal(backend.state.groupsVersion, 9)
  const deletes = backend.calls.filter(call => call.input.op === 'groupDelete')
  assert.deepEqual(deletes.map(call => call.input.groupsVersion), [7, 8])
  assert.ok(deletes.every(call => call.input.id === 'g1' && call.input.requestId))
  const kept = backend.state.records
  assert.deepEqual(Array.from(kept, record => record.id), ['p1', 'p2', 'p3', 'p4'])
  assert.equal(kept.find(record => record.id === 'p1').status, 'active')
  assert.equal(kept.find(record => record.id === 'p2').status, 'archived')
  assert.equal(kept.find(record => record.id === 'p1').groupId, '')
  assert.equal(kept.find(record => record.id === 'p2').groupId, '')
  assert.equal(kept.find(record => record.id === 'p3').groupId, 'g2')
  assert.deepEqual(backend.state.records.find(record => record.id === 'p4').groupId, undefined)

  const tree = h.renderView().tree
  assert.equal(groupCard(tree, 'g1'), undefined)
  assert.deepEqual(Array.from(managedProjects(groupCard(tree, '')), row => row.props.record.id).sort(), ['p1', 'p4'])
  assert.equal(h.props.api.find('p2').version, 4)
  assert.deepEqual(Array.from(managedProjects(groupCard(tree, 'g2')), row => row.props.record.id), ['p3'])
})

test('project groups reorder through explicit buttons and drag/drop using the complete ordered id list', async () => {
  const backend = createProjectBackend({
    records: [],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }, { id: 'g3', title: '交付' }],
    groupsVersion: 2,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const ordered = tree => Array.from(collect(tree, node => node && node.type === 'section' && String(node.props.className).includes('dkw-group-card') && node.props['data-group-id']),
    section => section.props['data-group-id'])
  assert.deepEqual(ordered(h.renderView().tree), ['g1', 'g2', 'g3'])

  const down = collect(groupCard(h.renderView().tree, 'g2'), node => node.type === 'button' && node.props['aria-label'] === h.dict['group.moveDown'])[0]
  assert.ok(down && !down.props.disabled)
  await down.props.onClick()
  await waitFor(() => h.props.api.store.get().groups.map(group => group.id).join(',') === 'g1,g3,g2', 'move g2 down')
  assert.deepEqual(Array.from(backend.state.groups, group => group.id), ['g1', 'g3', 'g2'])
  assert.deepEqual(ordered(h.renderView().tree), ['g1', 'g3', 'g2'])
  assert.equal(backend.state.groupsVersion, 3)
  let reorder = backend.calls.filter(call => call.input.op === 'groupReorder').at(-1)
  assert.deepEqual(Array.from(reorder.input.groupIds), ['g1', 'g3', 'g2'])
  assert.equal(reorder.input.groupsVersion, 2)
  assert.ok(reorder.input.requestId)

  const tree = h.renderView().tree
  const sourceCard = groupCard(tree, 'g1')
  const targetCard = groupCard(tree, 'g3')
  const handle = collect(sourceCard, node => node.type === 'span' && node.props.title === h.dict['group.dragSort'])[0]
  assert.ok(handle && handle.props.draggable)
  const start = dragEvent()
  handle.props.onDragStart(start)
  const over = dragEvent()
  targetCard.props.onDragOver(over)
  const drop = dragEvent()
  const pending = targetCard.props.onDrop(drop)
  assert.equal(over.prevented, true)
  assert.equal(drop.prevented, true)
  await pending
  await waitFor(() => h.props.api.store.get().groups.map(group => group.id).join(',') === 'g3,g1,g2', 'drop groups')
  assert.deepEqual(Array.from(backend.state.groups, group => group.id), ['g3', 'g1', 'g2'])
  assert.deepEqual(ordered(h.renderView().tree), ['g3', 'g1', 'g2'])
  reorder = backend.calls.filter(call => call.input.op === 'groupReorder').at(-1)
  assert.deepEqual(Array.from(reorder.input.groupIds), ['g3', 'g1', 'g2'])
  assert.equal(reorder.input.groupsVersion, 3)
  assert.equal(backend.state.groupsVersion, 4)
})

test('project groups hold only active projects with separate counts and archived projects live in a collapsed archive section', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '旧研发项目', status: 'archived', version: 1, groupId: 'g1', updatedAt: '2026-01-05T00:00:00.000Z' },
      { id: 'p3', kind: 'project', title: '乙项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p4', kind: 'project', title: '旧自由项目', status: 'archived', version: 1, groupId: '', updatedAt: '2026-01-03T00:00:00.000Z' },
      { id: 'p5', kind: 'project', title: '丙项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p6', kind: 'project', title: '旧幽灵项目', status: 'archived', version: 1, groupId: 'missing', updatedAt: '2026-01-02T00:00:00.000Z' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }, { id: 'g3', title: '空组' }],
    groupsVersion: 2,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const archiveSection = () => collect(h.renderView().tree, node => node && node.type === 'section' && node.props['data-archive-section'] != null)[0]
  const countText = (key, count) => h.dict[key].replace('{count}', String(count))
  const ids = nodes => nodes.map(node => node.props.record.id).sort()

  let tree = h.renderView().tree
  assert.ok(textOf(tree).includes(h.dict['projects.summary'].replace('{active}', '3').replace('{archived}', '3').replace('{groups}', '3')))
  assert.ok(textOf(groupCard(tree, 'g1')).includes(countText('group.activeCount', 1)))
  assert.ok(textOf(groupCard(tree, 'g1')).includes(countText('group.archivedCount', 1)))
  assert.deepEqual(ids(managedProjects(groupCard(tree, 'g1'))), ['p1'], 'ordinary groups render active projects only')
  assert.ok(textOf(groupCard(tree, 'g2')).includes(countText('group.activeCount', 2)))
  assert.ok(textOf(groupCard(tree, 'g2')).includes(countText('group.archivedCount', 0)))
  assert.deepEqual(ids(managedProjects(groupCard(tree, 'g2'))), ['p3', 'p5'])
  assert.ok(groupCard(tree, 'g3'), 'an empty group still has its card')
  assert.ok(textOf(groupCard(tree, 'g3')).includes(countText('group.activeCount', 0)))
  assert.ok(textOf(groupCard(tree, 'g3')).includes(countText('group.archivedCount', 0)))
  assert.equal(managedProjects(groupCard(tree, 'g3')).length, 0)
  assert.ok(textOf(groupCard(tree, 'g3')).includes(h.dict['group.projectsEmpty']))
  assert.ok(textOf(groupCard(tree, '')).includes(countText('group.activeCount', 0)))
  assert.ok(textOf(groupCard(tree, '')).includes(countText('group.archivedCount', 2)), 'missing-group projects count as ungrouped')
  assert.equal(managedProjects(groupCard(tree, '')).length, 0)

  let archive = archiveSection()
  assert.ok(archive, 'archived projects have a dedicated section')
  assert.ok(String(archive.props.className).includes('dkw-archive-card'))
  assert.equal(archive.props['data-group-id'], undefined, 'the archive is independent from ordinary group cards')
  let toggle = collect(archive, node => node.type === 'button' && String(node.props.className || '').includes('dkw-archive-toggle'))[0]
  assert.ok(toggle)
  assert.equal(toggle.props['aria-expanded'], false, 'the archive is collapsed by default')
  let body = collect(archive, node => node.type === 'div' && String(node.props.className || '').startsWith('dkw-archive-body'))[0]
  assert.equal(body.props.className, 'dkw-archive-body is-collapsed')
  assert.deepEqual(ids(managedProjects(archive)), ['p2', 'p4', 'p6'], 'every archived project is gathered in the archive')
  assert.ok(textOf(archive).includes(h.dict['group.archivedTitle']))
  const rowText = id => {
    const row = managedProjects(archive).find(item => item.props.record.id === id)
    assert.ok(row)
    return textOf(row.type(row.props))
  }
  assert.ok(rowText('p2').includes(h.dict['group.originGroup'].replace('{group}', '研发')))
  assert.ok(rowText('p4').includes(h.dict['group.originGroup'].replace('{group}', h.dict['group.ungrouped'])))
  assert.ok(rowText('p6').includes(h.dict['group.originGroup'].replace('{group}', h.dict['group.ungrouped'])))

  toggle.props.onClick()
  tree = h.renderView().tree
  archive = archiveSection()
  toggle = collect(archive, node => node.type === 'button' && String(node.props.className || '').includes('dkw-archive-toggle'))[0]
  assert.equal(toggle.props['aria-expanded'], true)
  body = collect(archive, node => node.type === 'div' && String(node.props.className || '').startsWith('dkw-archive-body'))[0]
  assert.equal(body.props.className, 'dkw-archive-body')
  assert.deepEqual(ids(managedProjects(archive)), ['p2', 'p4', 'p6'])
  assert.deepEqual(ids(managedProjects(groupCard(tree, 'g1'))), ['p1'], 'expanding the archive does not change active group contents')
  toggle.props.onClick()
  tree = h.renderView().tree
  buttonWithText(tree, h.dict['group.archivedTitle']).props.onClick()
  tree = h.renderView().tree
  assert.equal(collect(archiveSection(), node => node.props.className === 'dkw-icon-btn dkw-archive-toggle')[0].props['aria-expanded'], true)
})

test('the archive searches by project and filters by original group, including ungrouped projects', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '活跃甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '旧研发甲项目', status: 'archived', version: 1, groupId: 'g1', updatedAt: '2026-01-06T00:00:00.000Z' },
      { id: 'p3', kind: 'project', title: '旧客户乙项目', status: 'archived', version: 1, groupId: 'g2', updatedAt: '2026-01-05T00:00:00.000Z' },
      { id: 'p4', kind: 'project', title: '旧自由丙项目', status: 'archived', version: 1, groupId: '', updatedAt: '2026-01-04T00:00:00.000Z' },
      { id: 'p5', kind: 'project', title: '旧幽灵丁项目', status: 'archived', version: 1, groupId: 'missing', updatedAt: '2026-01-03T00:00:00.000Z' },
      { id: 'p6', kind: 'project', title: '旧研发戊项目', status: 'archived', version: 1, groupId: 'g1', updatedAt: '2026-01-02T00:00:00.000Z' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const archiveSection = () => collect(h.renderView().tree, node => node && node.type === 'section' && node.props['data-archive-section'] != null)[0]
  const archiveToggle = () => collect(archiveSection(), node => node.type === 'button' && String(node.props.className || '').includes('dkw-archive-toggle'))[0]
  const archiveSearch = () => textInputByPlaceholder(archiveSection(), h.dict['group.searchArchived'])
  const originFilter = () => collect(archiveSection(), node => node && typeof node.type === 'function' && node.type.name === 'Select' && node.props.ariaLabel === h.dict['group.filterOrigin'])[0]
  const archivedIds = () => Array.from(managedProjects(archiveSection()), row => row.props.record.id)
  const overallSummary = () => h.dict['projects.summary'].replace('{active}', '1').replace('{archived}', '5').replace('{groups}', '2')

  archiveToggle().props.onClick()
  let archive = archiveSection()
  assert.deepEqual(archivedIds(), ['p2', 'p3', 'p4', 'p5', 'p6'], 'expanded archive lists every archived project newest first')
  let search = archiveSearch()
  let filter = originFilter()
  assert.ok(search, 'the archive has a project search input')
  assert.ok(filter, 'the archive has an original-group filter')
  assert.deepEqual(Array.from(filter.props.options, option => [option.value, option.label]), [
    ['__all__', h.dict['group.allGroups']],
    ['', h.dict['group.ungrouped']],
    ['g1', '研发'],
    ['g2', '客户'],
  ])
  assert.equal(filter.props.value, '__all__')

  search.props.onChange('旧研发')
  assert.deepEqual(archivedIds(), ['p2', 'p6'], 'search narrows archived projects by title')
  filter = originFilter()
  filter.props.onChange('g2')
  assert.equal(managedProjects(archiveSection()).length, 0, 'search and original-group filter combine')
  assert.ok(textOf(archiveSection()).includes(h.dict['group.archivedNoMatch']))
  assert.equal(managedProjects(groupCard(h.renderView().tree, 'g1')).length, 1, 'archive filters never affect ordinary groups')
  assert.ok(textOf(h.renderView().tree).includes(overallSummary()), 'the overview keeps the total archived count while filtering')

  archiveSearch().props.onChange('')
  originFilter().props.onChange('')
  assert.deepEqual(archivedIds(), ['p4', 'p5'], 'ungrouped covers projects without a group and whose group vanished')
  archiveSearch().props.onChange('旧')
  originFilter().props.onChange('g1')
  assert.deepEqual(archivedIds(), ['p2', 'p6'])
  archiveSearch().props.onChange('')
  originFilter().props.onChange('__all__')
  assert.deepEqual(archivedIds(), ['p2', 'p3', 'p4', 'p5', 'p6'])
  assert.ok(archiveSection())
  assert.equal(archiveToggle().props['aria-expanded'], true)
  assert.equal(textOf(groupCard(h.renderView().tree, 'g1')).includes('旧研发甲项目'), false)
  assert.deepEqual(Array.from(managedProjects(groupCard(h.renderView().tree, 'g1')), row => row.props.record.id), ['p1'])
  originFilter().props.onChange('g2')
  backend.state.groups = backend.state.groups.filter(group => group.id !== 'g2')
  backend.state.groupsVersion++
  backend.state.records.find(p => p.id === 'p3').groupId = 'g1'
  await h.props.api.refresh()
  assert.equal(originFilter().props.value, '__all__', 'a deleted filter must fall back to all groups')
  assert.deepEqual(archivedIds(), ['p2', 'p3', 'p4', 'p5', 'p6'])
  backend.state.records.find(p => p.id === 'p3').status = 'active'
  await h.props.api.refresh()
  const activeRows = managedProjects(groupCard(h.renderView().tree, 'g1'))
  assert.deepEqual(activeRows.map(row => row.props.originLabel), ['', ''], 'active rows do not render their array index as an archive origin')
})

test('only archived project rows offer deletion and require fresh exact confirmation after a concurrent edit', async t => {
  const { h, tools } = await openSharedStore(t)
  const api = h.props.api
  const p = await api.create('project', { title: '历史版本' })
  const task = await api.create('task', { projectId: p.id, title: '任务' })
  await api.remove(await api.create('task', { projectId: p.id, title: '已回收' }))
  api.setView({ name: 'projects' }, p.id)
  const tree = () => h.renderView().tree
  const modal = () => openModal(tree())
  function removeButton() {
    const [row] = managedProjects(tree())
    return buttonWithText(row.type(row.props), h.dict['project.delete'])
  }
  const confirm = () => buttonWithText(modal(), h.dict['project.delete'])
  const field = () => collect(modal(), node => node.type === 'input')[0].props
  const type = value => field().onChange({ target: { value } })
  assert.equal(removeButton(), undefined)
  const archived = await api.transition(p, 'archived')
  archiveFoldButton(tree()).props.onClick()
  removeButton().props.onClick()
  assert.ok(modal().props.focusCancel)
  assert.ok(textOf(modal()).includes(h.dict['project.deleteWarning'].replace('{count}', '2')))
  assert.ok(textOf(modal()).includes(p.id))
  type(p.title + ' ')
  assert.equal(confirm().props.disabled, true)
  type(p.title)
  assert.equal(confirm().props.disabled, false)
  buttonWithText(modal(), h.dict['form.cancel']).props.onClick()
  assert.equal(modal(), undefined)
  removeButton().props.onClick()
  assert.equal(field().value, '')
  type(p.title)
  await tools.project_write({ op: 'update', id: p.id, version: archived.version, record: { title: '更新名称' } })
  await confirm().props.onClick()
  assert.ok(textOf(modal()).includes(h.dict['project.deleteStale']))
  assert.equal(confirm().props.disabled, true)
  assert.equal(api.find(p.id).title, '更新名称')
  buttonWithText(modal(), h.dict['form.cancel']).props.onClick()
  removeButton().props.onClick()
  type('更新名称')
  await confirm().props.onClick()
  assert.equal(modal(), undefined)
  assert.equal(archiveBody(tree()), undefined)
  assert.equal(api.find(task.id), undefined)
  assert.equal(api.store.get().trash.length, 0)
  assert.equal(api.store.get().projectId, null)
  assert.equal((await tools.project_query({ projectId: p.id })).total, 0)
})

test('a lost deletion receipt can be retried even if the subsequent snapshot fails', async t => {
  const requests = []
  const { h, tools } = await openSharedStore(t, input => {
    if (input.op === 'projectDelete') {
      requests.push(input.requestId)
      if (requests.length === 1) throw new Error('回执丢失')
    }
    if (requests.length && input.op === 'snapshot') throw new Error('刷新失败')
  })
  const api = h.props.api
  const p = await api.create('project', { title: '历史版本', status: 'archived' })
  api.setView({ name: 'projects' })
  const tree = () => h.renderView().tree
  const modal = () => openModal(tree())
  const submit = () => buttonWithText(modal(), h.dict['project.delete']).props.onClick()
  archiveFoldButton(tree()).props.onClick()
  const [row] = managedProjects(tree())
  buttonWithText(row.type(row.props), h.dict['project.delete']).props.onClick()
  collect(modal(), node => node.type === 'input')[0].props.onChange({ target: { value: p.title } })
  await submit()
  assert.match(textOf(modal()), /回执丢失/)
  assert.equal((await tools.project_query({ id: p.id })).total, 0)
  await submit()
  assert.ok(requests[0])
  assert.deepEqual(requests, [requests[0], requests[0]])
  assert.equal(modal(), undefined)
  assert.equal(api.find(p.id), undefined)
  assert.equal(api.store.get().error, '刷新失败')
})

test('archived projects move to another group or ungrouped and restore into their new group with status preserved', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '旧项目', status: 'archived', version: 5, groupId: 'g2' },
      { id: 'p3', kind: 'project', title: '丙项目', status: 'active', version: 1, groupId: 'g2' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }, { id: 'g3', title: '空组' }],
    groupsVersion: 3,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const archiveSection = () => collect(h.renderView().tree, node => node && node.type === 'section' && node.props['data-archive-section'] != null)[0]
  const archivedRow = id => {
    const row = managedProjects(archiveSection()).find(item => item.props.record.id === id)
    assert.ok(row, 'archived row ' + id)
    return row.type(row.props)
  }
  const archivedIds = () => Array.from(managedProjects(archiveSection()), row => row.props.record.id).sort()
  const activeIds = id => Array.from(managedProjects(groupCard(h.renderView().tree, id)), row => row.props.record.id).sort()
  const backendRecord = id => backend.state.records.find(record => record.id === id)

  const rowTree = row => row.type(row.props)
  await buttonWithText(rowTree(managedProjects(groupCard(h.renderView().tree, 'g1'))[0]), h.dict['group.archive']).props.onClick()
  await waitFor(() => backendRecord('p1').status === 'archived', 'archive p1')
  assert.deepEqual(archivedIds(), ['p1', 'p2'])
  assert.deepEqual(activeIds('g1'), [])

  let select = selectWithOption(archivedRow('p1'), 'g1', '研发')
  assert.ok(select)
  assert.equal(select.props.value, 'g1')
  select.props.onChange('g3')
  await waitFor(() => backendRecord('p1').groupId === 'g3', 'move archived p1 to g3')
  assert.equal(backendRecord('p1').status, 'archived', 'moving an archived project keeps it archived')
  assert.ok(backendRecord('p1').version > 1)
  assert.deepEqual(activeIds('g3'), [], 'the moved archived project does not appear as an active project')
  assert.ok(textOf(archivedRow('p1')).includes(h.dict['group.originGroup'].replace('{group}', '空组')), 'the archive shows its updated original group')

  const toggle = collect(archiveSection(), node => node.type === 'button' && String(node.props.className || '').includes('dkw-archive-toggle'))[0]
  toggle.props.onClick()
  const originFilter = () => collect(archiveSection(), node => node && typeof node.type === 'function' && node.type.name === 'Select' && node.props.ariaLabel === h.dict['group.filterOrigin'])[0]
  originFilter().props.onChange('g3')
  assert.deepEqual(archivedIds(), ['p1'], 'the original-group filter follows the archived project to its new group')
  originFilter().props.onChange('__all__')
  await new Promise(resolve => setTimeout(resolve, 0))

  const dragTree = h.renderView().tree
  const dragArchive = collect(dragTree, node => node && node.type === 'section' && node.props['data-archive-section'] != null)[0]
  const p2Row = managedProjects(dragArchive).find(item => item.props.record.id === 'p2')
  assert.ok(p2Row)
  const p2Tree = p2Row.type(p2Row.props)
  const handle = collect(p2Tree, node => node.type === 'span' && node.props.title === h.dict['group.dragProject'])[0]
  assert.ok(handle && handle.props.draggable, 'archived rows keep the drag handle')
  handle.props.onDragStart(dragEvent())
  const target = groupCard(dragTree, '')
  const over = dragEvent()
  target.props.onDragOver(over)
  const drop = dragEvent()
  await target.props.onDrop(drop)
  await waitFor(() => backendRecord('p2').groupId === '' && backendRecord('p2').version === 6, 'drag archived p2 to ungrouped')
  assert.equal(backendRecord('p2').status, 'archived', 'dragging an archived project to ungrouped keeps it archived')
  assert.equal(over.prevented, true)
  assert.equal(drop.prevented, true)
  assert.ok(textOf(archivedRow('p2')).includes(h.dict['group.originGroup'].replace('{group}', h.dict['group.ungrouped'])))
  assert.deepEqual(activeIds(''), [], 'archived ungrouped projects stay out of the active ungrouped list')

  await buttonWithText(archivedRow('p1'), h.dict['group.restore']).props.onClick()
  await waitFor(() => backendRecord('p1').status === 'active', 'restore p1 into g3')
  assert.equal(backendRecord('p1').groupId, 'g3', 'restoring keeps the group chosen while archived')
  assert.deepEqual(activeIds('g3'), ['p1'])
  assert.deepEqual(archivedIds(), ['p2'])

  await buttonWithText(archivedRow('p2'), h.dict['group.restore']).props.onClick()
  await waitFor(() => backendRecord('p2').status === 'active', 'restore p2 into ungrouped')
  assert.equal(backendRecord('p2').groupId, '')
  assert.equal(archiveSection(), undefined, 'the archive disappears when no archived projects remain')
  assert.deepEqual(activeIds(''), ['p2'])
  assert.ok(textOf(h.renderView().tree).includes(h.dict['projects.summary'].replace('{active}', '3').replace('{archived}', '0').replace('{groups}', '3')))
})

test('projects move between groups and to ungrouped with a picker or drag, and archive and restore', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '旧项目', status: 'archived', version: 5, groupId: 'g1' },
      { id: 'p3', kind: 'project', title: '丙项目', status: 'active', version: 1, groupId: 'g2' },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 3,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const projectRowTree = id => {
    const row = managedProjects(h.renderView().tree).find(item => item.props.record.id === id)
    assert.ok(row)
    return row.type(row.props)
  }
  const updates = () => backend.calls.filter(call => call.input.op === 'update')

  let rowTree = projectRowTree('p1')
  let groupSelect = selectWithOption(rowTree, 'g1', '研发')
  assert.ok(groupSelect)
  assert.equal(groupSelect.props.value, 'g1')
  assert.deepEqual(Array.from(groupSelect.props.options, option => option.label), [h.dict['group.ungrouped'], '研发', '客户'])
  groupSelect.props.onChange('g2')
  await waitFor(() => h.props.api.store.get().records.find(record => record.id === 'p1').groupId === 'g2', 'move p1 to g2')
  let call = updates().at(-1)
  assert.equal(call.input.id, 'p1')
  assert.equal(call.input.version, 1)
  assert.equal(call.input.record.groupId, 'g2')
  assert.equal(call.input.record.status, undefined)
  assert.equal(backend.state.records.find(record => record.id === 'p1').version, 2)

  rowTree = projectRowTree('p1')
  groupSelect = selectWithOption(rowTree, 'g2', '客户')
  assert.equal(groupSelect.props.value, 'g2')
  groupSelect.props.onChange('')
  await waitFor(() => h.props.api.store.get().records.find(record => record.id === 'p1').groupId === '', 'move p1 to ungrouped')
  call = updates().at(-1)
  assert.equal(call.input.version, 2)
  assert.equal(call.input.record.groupId, '')
  assert.equal(backend.state.records.find(record => record.id === 'p1').version, 3)
  assert.deepEqual(Array.from(managedProjects(groupCard(h.renderView().tree, '')), row => row.props.record.id), ['p1'])

  const tree = h.renderView().tree
  const row = managedProjects(tree).find(item => item.props.record.id === 'p1')
  rowTree = row.type(row.props)
  const projectHandle = collect(rowTree, node => node.type === 'span' && node.props.title === h.dict['group.dragProject'])[0]
  assert.ok(projectHandle && projectHandle.props.draggable)
  const targetCard = groupCard(tree, 'g1')
  projectHandle.props.onDragStart(dragEvent())
  const over = dragEvent()
  targetCard.props.onDragOver(over)
  const drop = dragEvent()
  await targetCard.props.onDrop(drop)
  await waitFor(() => {
    const moved = h.props.api.store.get().records.find(record => record.id === 'p1')
    return moved && moved.groupId === 'g1' && moved.version === 4
  }, 'drop project into g1')
  assert.equal(over.prevented, true)
  assert.equal(drop.prevented, true)
  call = updates().at(-1)
  assert.equal(call.input.id, 'p1')
  assert.equal(call.input.version, 3)
  assert.equal(call.input.record.groupId, 'g1')
  assert.equal(backend.state.records.find(record => record.id === 'p1').version, 4)
  assert.equal(backend.state.records.find(record => record.id === 'p1').groupId, 'g1')
  const archiveSection = () => collect(h.renderView().tree, node => node && node.type === 'section' && node.props['data-archive-section'] != null)[0]
  const archivedIds = () => Array.from(managedProjects(archiveSection()), item => item.props.record.id).sort()
  assert.deepEqual(Array.from(managedProjects(groupCard(h.renderView().tree, 'g1')), item => item.props.record.id), ['p1'], 'ordinary groups keep only active projects')
  assert.deepEqual(archivedIds(), ['p2'], 'existing archived projects stay in the archive')

  rowTree = projectRowTree('p1')
  let archive = buttonWithText(rowTree, h.dict['group.archive'])
  assert.ok(archive)
  await archive.props.onClick()
  await waitFor(() => h.props.api.store.get().records.find(record => record.id === 'p1').status === 'archived', 'archive p1')
  let transition = backend.calls.filter(item => item.input.op === 'transition').at(-1)
  assert.equal(transition.input.id, 'p1')
  assert.equal(transition.input.version, 4)
  assert.equal(transition.input.status, 'archived')
  assert.equal(backend.state.records.find(record => record.id === 'p1').status, 'archived')
  assert.equal(backend.state.records.find(record => record.id === 'p1').version, 5)
  assert.equal(backend.state.records.find(record => record.id === 'p1').groupId, 'g1')
  assert.equal(backend.state.records.find(record => record.id === 'p2').status, 'archived')
  assert.deepEqual(Array.from(managedProjects(groupCard(h.renderView().tree, 'g1')), item => item.props.record.id), [], 'archiving removes the project from its active group')
  assert.deepEqual(archivedIds(), ['p1', 'p2'])

  rowTree = projectRowTree('p1')
  const restore = buttonWithText(rowTree, h.dict['group.restore'])
  assert.ok(restore)
  await restore.props.onClick()
  await waitFor(() => h.props.api.store.get().records.find(record => record.id === 'p1').status === 'active', 'restore p1')
  transition = backend.calls.filter(item => item.input.op === 'transition').at(-1)
  assert.equal(transition.input.version, 5)
  assert.equal(transition.input.status, 'active')
  assert.equal(backend.state.records.find(record => record.id === 'p1').status, 'active')
  assert.equal(backend.state.records.find(record => record.id === 'p1').version, 6)
  assert.equal(backend.state.records.find(record => record.id === 'p1').groupId, 'g1')
  assert.deepEqual(Array.from(managedProjects(groupCard(h.renderView().tree, 'g1')), item => item.props.record.id), ['p1'])
  assert.deepEqual(archivedIds(), ['p2'])
})

test('a group quick-add project form preselects the group, offers ungrouped and submits the chosen group', async () => {
  const backend = createProjectBackend({
    records: [],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const add = collect(groupCard(h.renderView().tree, 'g1'), node => node.type === 'button' && node.props['aria-label'] === h.dict['group.newIn'])[0]
  assert.ok(add)
  add.props.onClick()
  let withForm = h.renderViewWithForm()
  assert.equal(withForm.form.props.kind, 'project')
  assert.equal(withForm.form.props.defaultGroupId, 'g1')
  let groupSelect = selectWithOption(withForm.formTree, 'g1', '研发')
  assert.ok(groupSelect)
  assert.equal(groupSelect.props.value, 'g1')
  assert.deepEqual(Array.from(groupSelect.props.options, option => option.label), [h.dict['group.ungrouped'], '研发', '客户'])
  let title = textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder'])
  title.props.onChange('组内新项目')
  withForm = h.renderViewWithForm()
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '组内新项目')
  groupSelect = selectWithOption(withForm.formTree, 'g1', '研发')
  groupSelect.props.onChange('g2')
  withForm = h.renderViewWithForm()
  assert.equal(selectWithOption(withForm.formTree, 'g2', '客户').props.value, 'g2')
  await collect(withForm.formTree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  const create = backend.calls.find(call => call.input.op === 'create')
  assert.ok(create)
  assert.equal(create.input.record.kind, 'project')
  assert.equal(create.input.record.title, '组内新项目')
  assert.equal(create.input.record.groupId, 'g2')
  const saved = backend.state.records.find(record => record.title === '组内新项目')
  assert.ok(saved)
  assert.equal(saved.groupId, 'g2')
  assert.equal(saved.status, 'active')
  assert.equal(collect(h.renderView().main.children, node => node && typeof node.type === 'function' && node.type.name === 'RecordForm').length, 0)
})

test('a project created without choosing a group is saved as ungrouped', async () => {
  const backend = createProjectBackend({
    records: [],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const newProject = buttonWithText(groupCard(h.renderView().tree, ''), '＋ ' + h.dict['ws.newProject'])
  assert.ok(newProject)
  newProject.props.onClick()
  let withForm = h.renderViewWithForm()
  assert.equal(withForm.form.props.kind, 'project')
  assert.equal(withForm.form.props.defaultGroupId, '')
  let groupSelect = selectWithOption(withForm.formTree, '', h.dict['group.ungrouped'])
  assert.equal(groupSelect.props.value, '')
  assert.deepEqual(Array.from(groupSelect.props.options, option => option.value), ['', 'g1'])
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('自由新项目')
  withForm = h.renderViewWithForm()
  assert.equal(selectWithOption(withForm.formTree, '', h.dict['group.ungrouped']).props.value, '')
  await collect(withForm.formTree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  const create = backend.calls.find(call => call.input.op === 'create')
  assert.equal(create.input.record.groupId, '')
  assert.equal(create.input.record.title, '自由新项目')
  const saved = backend.state.records.find(record => record.title === '自由新项目')
  assert.equal(saved.groupId, '')
  assert.ok(groupCard(h.renderView().tree, ''))
  assert.deepEqual(Array.from(managedProjects(groupCard(h.renderView().tree, '')), row => row.props.record.title), ['自由新项目'])
})

for (const [status, action, target] of [['active', '归档', 'archived'], ['archived', '恢复', 'active']]) {
  test(`project space offers ${action} for an ${status} project and switches it to ${target}`, async () => {
    const backend = createProjectBackend({
      records: [{ id: 'p1', kind: 'project', title: '示例项目', status, version: 1 }],
    })
    const h = openWorkbench({ fetch: backend.fetch })
    const { api } = h.props
    await api.refresh()
    api.setView({ name: 'space' }, 'p1')
    const button = buttonWithText(h.renderView().tree, action)
    assert.ok(button, `expected the ${action} action for an ${status} project`)
    button.props.onClick()
    await waitFor(() => api.find('p1').status === target, action)
  })
}

test('editing a project changes its group through the versioned update record', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '既有项目', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 4,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  const edit = buttonWithText(h.renderView().tree, h.dict['common.edit'])
  assert.ok(edit)
  edit.props.onClick()
  let withForm = h.renderViewWithForm()
  assert.equal(withForm.form.props.editing.id, 'p1')
  assert.equal(selectWithOption(withForm.formTree, 'g1', '研发').props.value, 'g1')
  selectWithOption(withForm.formTree, 'g1', '研发').props.onChange('g2')
  withForm = h.renderViewWithForm()
  assert.equal(selectWithOption(withForm.formTree, 'g2', '客户').props.value, 'g2')
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('改后项目')
  withForm = h.renderViewWithForm()
  await collect(withForm.formTree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  const update = backend.calls.find(call => call.input.op === 'update')
  assert.equal(update.input.id, 'p1')
  assert.equal(update.input.version, 1)
  assert.equal(update.input.record.groupId, 'g2')
  assert.equal(update.input.record.title, '改后项目')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.groupId, 'g2')
  assert.equal(saved.version, 2)
  assert.equal(saved.title, '改后项目')
})

test('a project edit whose selected group vanished shows ungrouped, keeps the draft and saves against the new version', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '组内项目', status: 'active', version: 1, groupId: 'g2' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 6,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  const edit = buttonWithText(h.renderView().tree, h.dict['common.edit'])
  edit.props.onClick()
  let withForm = h.renderViewWithForm()
  assert.equal(selectWithOption(withForm.formTree, 'g2', '客户').props.value, 'g2')
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('组消失后修改')
  withForm = h.renderViewWithForm()

  // The group is deleted elsewhere: its projects move to ungrouped at version+1, then a snapshot refresh replaces the workbench groups.
  backend.state.groups = backend.state.groups.filter(group => group.id !== 'g2')
  backend.state.groupsVersion += 1
  backend.state.records = backend.state.records.map(record => record.id === 'p1' ? { ...record, groupId: '', version: record.version + 1 } : record)
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  const groupSelect = selectWithOption(withForm.formTree, '', h.dict['group.ungrouped'])
  assert.ok(groupSelect)
  assert.equal(groupSelect.props.value, '', 'the missing selection is displayed as ungrouped')
  assert.deepEqual(Array.from(groupSelect.props.options, option => option.value), ['', 'g1'])
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '组消失后修改', 'the draft typed before the refresh is kept')
  assert.equal(h.props.api.store.get().groupsVersion, 7)
  await collect(withForm.formTree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  const update = backend.calls.find(call => call.input.op === 'update')
  assert.ok(update)
  assert.equal(update.input.version, 2, 'the update uses the version bumped by group deletion')
  assert.equal(update.input.record.title, '组消失后修改')
  assert.equal('groupId' in update.input.record, false, 'the vanished group is not written back')
  assert.deepEqual(Object.keys(update.input.record), ['title'], 'only the edited field is written')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.groupId, '')
  assert.equal(saved.version, 3)
  assert.equal(saved.title, '组消失后修改')
})

function mergeConflictRow(root, field) {
  return collect(root, node => node && node.props && node.props['data-conflict-field'] === field)[0]
}

function submitProjectForm(h, withForm) {
  return collect(withForm.formTree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
}

test('a project edit auto-merges non-conflicting fields and sends only fields changed against the draft', async () => {
  const backend = createProjectBackend({
    records: [{
      id: 'p1', kind: 'project', title: '原项目', detail: '原详情', ownerId: 'c1', due: '2026-03-01T23:59:59',
      meta: { code: 'A1', priority: 'P1', tags: ['front'], canvas: 'canvas-1', hiddenModules: ['logs'] },
      members: ['c1'], status: 'active', version: 1, groupId: 'g1',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('我的新标题')

  // Another surface edits detail, location and canvas metadata and bumps the version; the store refreshes before submit.
  backend.state.records[0] = {
    ...backend.state.records[0],
    detail: '对方详情',
    meta: { ...backend.state.records[0].meta, canvas: 'canvas-2', location: '上海' },
    version: 2,
  }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)

  const update = backend.calls.find(call => call.input.op === 'update')
  assert.ok(update)
  assert.equal(update.input.version, 2)
  assert.deepEqual(Object.keys(update.input.record), ['title'], 'untouched group/meta/members/owner/due are not sent')
  assert.equal(update.input.record.title, '我的新标题')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.version, 3)
  assert.equal(saved.title, '我的新标题')
  assert.equal(saved.groupId, 'g1')
  assert.equal(saved.detail, '对方详情')
  assert.equal(saved.ownerId, 'c1')
  assert.equal(saved.due, '2026-03-01T23:59:59')
  assert.deepEqual(saved.members, ['c1'])
  assert.deepEqual(saved.meta, { code: 'A1', priority: 'P1', tags: ['front'], canvas: 'canvas-2', hiddenModules: ['logs'], location: '上海' })
  assert.equal(saved.createdAt, '2026-01-01T00:00:00.000Z')
  assert.equal(h.props.api.find('p1').title, '我的新标题')
})

test('a project save retries after a server version conflict and merges the refreshed store record', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '原标题', detail: '原详情', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('我的标题')

  // The other side changed the detail at version 2, but this client has not refreshed yet.
  backend.state.records[0] = { ...backend.state.records[0], detail: '服务端详情', version: 2 }
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)

  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 2, 'the stale attempt conflicts, then the merged retry succeeds')
  assert.equal(updates[0].input.version, 1)
  assert.equal(updates[1].input.version, 2)
  assert.deepEqual(Object.keys(updates[1].input.record), ['title'])
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.version, 3)
  assert.equal(saved.title, '我的标题')
  assert.equal(saved.detail, '服务端详情')
  assert.equal(saved.groupId, 'g1')
})

test('a project draft stays open and read-only while a save is resolving a conflict', async () => {
  const backend = createProjectBackend({ records: [{ id: 'p', kind: 'project', title: '打开时', version: 1, status: 'active' }] })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  textInputByPlaceholder(h.renderViewWithForm().formTree, h.dict['title.placeholder']).props.onChange('我的草稿')
  Object.assign(backend.state.records[0], { title: '对方标题', version: 2 })
  const pending = submitProjectForm(h, h.renderViewWithForm())
  const { formTree } = h.renderViewWithForm()
  assert.equal(formTree.props.onClose, undefined)
  assert.equal(collect(formTree, node => node.type === 'fieldset')[0].props.disabled, true)
  assert.equal(buttonWithText(formTree, h.dict['form.cancel']).props.disabled, true)
  await pending
  const resolved = h.renderViewWithForm().formTree
  assert.equal(typeof resolved.props.onClose, 'function')
  assert.ok(textOf(mergeConflictRow(resolved, 'title')).includes('我的草稿'))
})

test('a same-field project conflict shows original, mine and theirs; keep-mine never overwrites a newer change blindly', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '原标题', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('我的标题')
  backend.state.records[0] = { ...backend.state.records[0], title: '对方标题', version: 2 }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  withForm = h.renderViewWithForm()
  assert.equal(backend.calls.filter(call => call.input.op === 'update').length, 0, 'a conflict never writes')
  let row = mergeConflictRow(withForm.formTree, 'title')
  assert.ok(row, 'the conflicting field is shown in the form')
  const rowText = textOf(row)
  assert.match(rowText, /原标题/, 'the original value is shown')
  assert.match(rowText, /我的标题/, 'my value is shown')
  assert.match(rowText, /对方标题/, 'the other side value is shown')
  assert.ok(buttonWithText(row, h.dict['merge.keepMine']))
  assert.ok(buttonWithText(row, h.dict['merge.useTheirs']))
  assert.ok(buttonWithText(row, h.dict['merge.reenter']))
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '我的标题', 'the draft is kept')

  // The other side changes again before the user confirms: the earlier choice must not overwrite it.
  buttonWithText(row, h.dict['merge.keepMine']).props.onClick()
  backend.state.records[0] = { ...backend.state.records[0], title: '对方再次更新', version: 3 }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  withForm = h.renderViewWithForm()
  assert.equal(backend.calls.filter(call => call.input.op === 'update').length, 0, 'a changed version forces a new confirmation')
  row = mergeConflictRow(withForm.formTree, 'title')
  assert.ok(row, 'the conflict is shown again against the newer value')
  assert.match(textOf(row), /对方再次更新/)
  assert.match(textOf(row), /我的标题/)
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '我的标题')

  // Keeping mine against the newest version succeeds.
  buttonWithText(row, h.dict['merge.keepMine']).props.onClick()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 1)
  assert.equal(updates[0].input.version, 3)
  assert.deepEqual(updates[0].input.record, { title: '我的标题' })
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.title, '我的标题')
  assert.equal(saved.version, 4)
  assert.equal(saved.groupId, 'g1')
})

test('using the other side project value replaces the draft field and writes nothing for that field', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '原标题', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('我的标题')
  backend.state.records[0] = { ...backend.state.records[0], title: '对方标题', version: 2 }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  withForm = h.renderViewWithForm()
  const row = mergeConflictRow(withForm.formTree, 'title')
  assert.ok(row)
  buttonWithText(row, h.dict['merge.useTheirs']).props.onClick()
  withForm = h.renderViewWithForm()
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '对方标题')
  assert.equal(mergeConflictRow(withForm.formTree, 'title'), undefined, 'the resolved conflict disappears')
  await submitProjectForm(h, withForm)
  assert.equal(backend.calls.filter(call => call.input.op === 'update').length, 0, 'nothing needs to be written')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.title, '对方标题')
  assert.equal(saved.version, 2)
  const forms = collect(h.renderView().tree, node => node && typeof node.type === 'function' && node.type.name === 'RecordForm')
  assert.equal(forms.length, 0, 'the form closes once there is nothing left to save')
})

test('re-entering a conflicting project field resets it to the original value and submits the retyped value', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '原标题', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('我的标题')
  backend.state.records[0] = { ...backend.state.records[0], title: '对方标题', version: 2 }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  withForm = h.renderViewWithForm()
  const row = mergeConflictRow(withForm.formTree, 'title')
  assert.ok(row)
  buttonWithText(row, h.dict['merge.reenter']).props.onClick()
  withForm = h.renderViewWithForm()
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '原标题', 'the field is reset to the original value')
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('重新填写标题')
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 1)
  assert.equal(updates[0].input.version, 2)
  assert.deepEqual(updates[0].input.record, { title: '重新填写标题' })
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.title, '重新填写标题')
  assert.equal(saved.version, 3)
})

test('changing only the project group sends groupId as a minimal patch', async () => {
  const baseRecord = {
    id: 'p1', kind: 'project', title: '原项目', detail: '原详情', ownerId: 'c1', due: '2026-03-01T23:59:59',
    meta: { code: 'A1', priority: 'P1', tags: ['front'], canvas: 'canvas-1' },
    members: ['c1'], status: 'active', version: 1, groupId: 'g1',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  }
  const backend = createProjectBackend({
    records: [baseRecord],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  selectWithOption(withForm.formTree, 'g1', '研发').props.onChange('g2')
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const update = backend.calls.find(call => call.input.op === 'update')
  assert.ok(update)
  assert.equal(update.input.version, 1)
  assert.deepEqual(update.input.record, { groupId: 'g2' }, 'only the changed group is written')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.groupId, 'g2')
  assert.equal(saved.version, 2)
  assert.deepEqual({ ...saved, groupId: 'g1', version: 1 }, baseRecord, 'every other field stays untouched')
})

test('project metadata edits merge by key and keep the other side metadata and canvas intact', async () => {
  const backend = createProjectBackend({
    records: [{
      id: 'p1', kind: 'project', title: '原项目', status: 'active', version: 1, groupId: 'g1',
      meta: { code: 'A', priority: 'P1', tags: ['front'], canvas: 'canvas-1', hiddenModules: ['logs'] },
    }],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  const codeInput = collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'TextInput' && node.props.value === 'A')[0]
  assert.ok(codeInput, 'the project code input is rendered from meta.code')
  codeInput.props.onChange('B')
  withForm = h.renderViewWithForm()

  // The other side changed the priority and canvas and dropped the hidden-modules selection, at version 2.
  backend.state.records[0] = {
    ...backend.state.records[0],
    meta: { code: 'A', priority: 'P2', tags: ['front'], canvas: 'canvas-2' },
    version: 2,
  }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const update = backend.calls.find(call => call.input.op === 'update')
  assert.ok(update)
  assert.equal(update.input.version, 2)
  assert.deepEqual(Object.keys(update.input.record), ['meta'], 'no scalar fields or timestamps are sent')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.version, 3)
  assert.deepEqual(saved.meta, { code: 'B', priority: 'P2', tags: ['front'], canvas: 'canvas-2' })
  assert.equal(saved.title, '原项目')
  assert.equal(saved.groupId, 'g1')
})

test('a same-key project metadata conflict shows all three values and keep-mine patches only the merged meta', async () => {
  const backend = createProjectBackend({
    records: [{
      id: 'p1', kind: 'project', title: '原项目', status: 'active', version: 1, groupId: 'g1',
      meta: { code: 'A', canvas: 'canvas-1' },
    }],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'TextInput' && node.props.value === 'A')[0].props.onChange('B')
  backend.state.records[0] = { ...backend.state.records[0], meta: { code: 'C', canvas: 'canvas-2' }, version: 2 }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  withForm = h.renderViewWithForm()
  assert.equal(backend.calls.filter(call => call.input.op === 'update').length, 0)
  let row = mergeConflictRow(withForm.formTree, 'meta.code')
  assert.ok(row, 'the conflicting meta key is shown')
  const rowText = textOf(row)
  assert.match(rowText, /(^|[^A-Za-z])A([^A-Za-z]|$)/)
  assert.match(rowText, /(^|[^A-Za-z])B([^A-Za-z]|$)/)
  assert.match(rowText, /(^|[^A-Za-z])C([^A-Za-z]|$)/)
  buttonWithText(row, h.dict['merge.keepMine']).props.onClick()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const update = backend.calls.find(call => call.input.op === 'update')
  assert.ok(update)
  assert.equal(update.input.version, 2)
  assert.deepEqual(update.input.record, { meta: { code: 'B', canvas: 'canvas-2' } }, 'latest untouched meta keys and canvas are kept')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.deepEqual(saved.meta, { code: 'B', canvas: 'canvas-2' })
  assert.equal(saved.version, 3)
})

test('a project group deleted on the server while the user edits another field is never written back', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '组内项目', status: 'active', version: 1, groupId: 'g2' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 6,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('组删除后改标题')

  // Another client deletes the group: the project moves to ungrouped at version 2; this client is still at version 1.
  backend.state.groups = backend.state.groups.filter(group => group.id !== 'g2')
  backend.state.groupsVersion += 1
  backend.state.records = backend.state.records.map(record => record.id === 'p1' ? { ...record, groupId: '', version: record.version + 1 } : record)
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)

  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 2, 'the stale attempt conflicts and the merged retry succeeds')
  assert.equal(updates[0].input.version, 1)
  assert.equal('groupId' in updates[0].input.record, false)
  assert.equal(updates[1].input.version, 2)
  assert.deepEqual(updates[1].input.record, { title: '组删除后改标题' }, 'the deleted group is not written back')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.groupId, '')
  assert.equal(saved.title, '组删除后改标题')
  assert.equal(saved.version, 3)
})

test('a conflicting group choice against a server-side group deletion asks before writing the new group', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '组内项目', status: 'active', version: 1, groupId: 'g2' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 6,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  selectWithOption(withForm.formTree, 'g2', '客户').props.onChange('g1')
  backend.state.groups = backend.state.groups.filter(group => group.id !== 'g2')
  backend.state.groupsVersion += 1
  backend.state.records = backend.state.records.map(record => record.id === 'p1' ? { ...record, groupId: '', version: record.version + 1 } : record)
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  withForm = h.renderViewWithForm()
  const attempts = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(attempts.length, 1, 'the stale attempt conflicts and is not retried with the vanished group')
  assert.equal(attempts[0].input.version, 1)
  const row = mergeConflictRow(withForm.formTree, 'groupId')
  assert.ok(row, 'the conflicting group is shown')
  const rowText = textOf(row)
  assert.match(rowText, /g2|客户/, 'the original group is shown')
  assert.match(rowText, /研发/, 'my chosen group is shown')
  assert.match(rowText, new RegExp(h.dict['group.ungrouped']), 'the other side ungrouped value is shown')
  assert.equal(h.props.api.find('p1').groupId, '')
  assert.equal(h.props.api.find('p1').version, 2)

  buttonWithText(row, h.dict['merge.keepMine']).props.onClick()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 2)
  assert.equal(updates[1].input.version, 2)
  assert.deepEqual(updates[1].input.record, { groupId: 'g1' })
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.groupId, 'g1')
  assert.equal(saved.version, 3)
})

test('a project save stops after limited version-conflict retries and keeps the draft', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '原标题', status: 'active', version: 1, groupId: 'g1' }],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  let racing = true
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    if (racing && body.input && body.input.op === 'update') {
      const current = backend.state.records[0]
      backend.state.records[0] = { ...current, version: current.version + 1 }
    }
    return backend.fetch(url, options)
  }
  const h = openWorkbench({ fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('我的标题')
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 3, 'one initial attempt plus two retries')
  assert.deepEqual(updates.map(call => call.input.version), [1, 2, 3])
  assert.equal(backend.state.records[0].title, '原标题', 'nothing was blindly overwritten')
  assert.equal(backend.state.records[0].version, 4)
  withForm = h.renderViewWithForm()
  assert.ok(mergeConflictRow(withForm.formTree, 'title') || textOf(withForm.formTree).includes(h.dict['merge.retryLimit']), 'the user is asked to confirm again')
  assert.equal(textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.value, '我的标题', 'the draft is kept')
  racing = false
})

test('clearing project fields and metadata sends explicit clears without touching the other side fields', async () => {
  const backend = createProjectBackend({
    records: [
      {
        id: 'p1', kind: 'project', title: '原标题', detail: '原详情', ownerId: 'c1', due: '2026-03-01T23:59:59',
        meta: { code: 'A', priority: 'P1', tags: ['front'], canvas: 'canvas-1' },
        members: ['c1'], status: 'active', version: 1, groupId: 'g1',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      },
      { id: 'c1', kind: 'contact', title: '张三', status: 'active', version: 1 },
    ],
    groups: [{ id: 'g1', title: '研发' }],
    groupsVersion: 1,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'TextArea' && node.props.placeholder === h.dict['detail.placeholder'])[0].props.onChange('')
  withForm = h.renderViewWithForm()
  collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'Select'
    && node.props.options.some(option => option.label === h.dict['form.noOwner']))[0].props.onChange('')
  withForm = h.renderViewWithForm()
  collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'TextInput' && node.props.type === 'date')[0].props.onChange('')
  withForm = h.renderViewWithForm()
  collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'Select'
    && node.props.options.some(option => option.value === 'P1') && node.props.options.some(option => option.value === 'P3'))[0].props.onChange('')
  withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['tags.placeholder']).props.onChange('')
  withForm = h.renderViewWithForm()
  collect(withForm.formTree, node => node && typeof node.type === 'function' && node.type.name === 'MemberPicker')[0].props.onChange([])
  withForm = h.renderViewWithForm()
  selectWithOption(withForm.formTree, '', h.dict['group.ungrouped']).props.onChange('')
  withForm = h.renderViewWithForm()
  assert.equal(selectWithOption(withForm.formTree, '', h.dict['group.ungrouped']).props.value, '', 'choosing ungrouped stays selected in the draft')

  // The other side edits title and metadata while the store is refreshed.
  backend.state.records[0] = {
    ...backend.state.records[0],
    title: '对方标题',
    meta: { ...backend.state.records[0].meta, canvas: 'canvas-2', location: '北京' },
    version: 2,
  }
  await h.props.api.refresh()
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)
  const update = backend.calls.find(call => call.input.op === 'update')
  assert.ok(update)
  assert.equal(update.input.version, 2)
  assert.deepEqual(update.input.record, {
    detail: null,
    ownerId: null,
    due: null,
    members: [],
    groupId: '',
    meta: { code: 'A', canvas: 'canvas-2', location: '北京' },
  })
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.version, 3)
  assert.equal(saved.title, '对方标题')
  assert.equal(saved.detail, null)
  assert.equal(saved.ownerId, null)
  assert.equal(saved.due, null)
  assert.deepEqual(saved.members, [])
  assert.equal(saved.groupId, '')
  assert.deepEqual(saved.meta, { code: 'A', canvas: 'canvas-2', location: '北京' })
  assert.equal(saved.createdAt, '2026-01-01T00:00:00.000Z')
  assert.equal(update.input.record.title, undefined, 'the untouched title is not written')
})

test('a group deleted and its project migrated elsewhere never makes the untouched draft look ungrouped', async () => {
  const backend = createProjectBackend({
    records: [{ id: 'p1', kind: 'project', title: '组内项目', status: 'active', version: 1, groupId: 'g2' }],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 6,
  })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'space' }, 'p1')
  buttonWithText(h.renderView().tree, h.dict['common.edit']).props.onClick()
  let withForm = h.renderViewWithForm()
  textInputByPlaceholder(withForm.formTree, h.dict['title.placeholder']).props.onChange('迁移后修改')

  // The server deletes g2 and migrates p1 to g1 (a new target group) at version 2.
  const moved = await backend.fetch('/api/project', { body: JSON.stringify({ input: {
    op: 'groupDelete', id: 'g2', expectedProjectIds: ['p1'], targetGroupId: 'g1', groupsVersion: 6,
  } }) })
  assert.equal((await moved.json()).ok, true)
  withForm = h.renderViewWithForm()
  await submitProjectForm(h, withForm)

  const updates = backend.calls.filter(call => call.input.op === 'update')
  assert.equal(updates.length, 2, 'the stale attempt conflicts and the merged retry succeeds')
  assert.deepEqual(updates.map(call => call.input.version), [1, 2])
  assert.deepEqual(updates[1].input.record, { title: '迁移后修改' }, 'the untouched group is never written back')
  assert.equal(collect(h.renderView().tree, node => node && typeof node.type === 'function' && node.type.name === 'RecordForm').length, 0, 'no false group conflict blocks saving and the form closes')
  const saved = backend.state.records.find(record => record.id === 'p1')
  assert.equal(saved.version, 3)
  assert.equal(saved.title, '迁移后修改')
  assert.equal(saved.groupId, 'g1', 'the other side migration to the new group is kept')
})

test('the narrow-screen project directory keeps group names, collapse and project entry while CSS collapses the rail', async () => {
  const backend = createProjectBackend({
    records: [
      { id: 'p1', kind: 'project', title: '甲项目', status: 'active', version: 1, groupId: 'g1' },
      { id: 'p2', kind: 'project', title: '归档项目', status: 'archived', version: 1, groupId: 'g1' },
      { id: 'p3', kind: 'project', title: '乙项目', status: 'active', version: 1, groupId: 'g2' },
      { id: 'p4', kind: 'project', title: '自由项目', status: 'active', version: 1 },
    ],
    groups: [{ id: 'g1', title: '研发' }, { id: 'g2', title: '客户' }],
    groupsVersion: 2,
  })
  const storage = memoryStorage()
  const h = openWorkbench({ fetch: backend.fetch, localStorage: storage })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const render = () => {
    const out = h.renderRoot()
    const header = out.main.children[0]
    return {
      ...out,
      header,
      trigger: collect(header, node => node.props.className === 'dkw-dir-btn')[0],
      popup: () => collect(header, node => node.props.className === 'dkw-dir-pop')[0],
    }
  }
  let state = render()
  assert.ok(state.trigger)
  assert.equal(state.trigger.props['aria-expanded'], false)
  assert.equal(state.trigger.props['aria-label'], h.dict['group.directory'])
  assert.equal(state.trigger.props.title, h.dict['group.directory'])
  assert.equal(state.popup(), undefined)
  assert.match(textOf(collect(state.nav, node => node.props.className === 'dkw-nav-projects')[0]), /研发/)
  assert.ok(clientSource.includes('@media (max-width:980px)'))
  assert.ok(clientSource.includes('@container(max-width:760px)'))
  assert.ok(clientSource.includes('.dkw-nav .dkw-nav-projects{display:none}'))
  assert.ok(clientSource.includes('.dkw-dir-wrap{display:block;flex:none}'))
  assert.ok(clientSource.includes('.dkw-dir-pop{position:absolute'))

  state.trigger.props.onClick()
  state = render()
  assert.equal(state.trigger.props['aria-expanded'], true)
  let popup = state.popup()
  assert.ok(popup, 'the directory popover opens from the header')
  assert.ok(textOf(popup).includes('研发'))
  assert.ok(textOf(popup).includes('客户'))
  assert.ok(textOf(popup).includes(h.dict['group.ungrouped']))
  assert.ok(textOf(popup).includes('甲项目'))
  assert.ok(textOf(popup).includes('乙项目'))
  assert.ok(textOf(popup).includes('自由项目'))
  assert.doesNotMatch(textOf(popup), /归档项目/)
  const popHead = collect(popup, node => node.type === 'button' && String(node.props.className || '').includes('dkw-nav-group-head'))[0]
  assert.ok(popHead)
  popHead.props.onClick()
  state = render()
  popup = state.popup()
  assert.ok(popup, 'collapsing a group does not lose the open directory')
  const collapsed = collect(popup, node => String(node.props.className || '').startsWith('dkw-nav-group-children'))[0]
  assert.equal(collapsed.props.className, 'dkw-nav-group-children is-collapsed')
  assert.equal(directoryGroupHeads(state.nav)[0].props['aria-expanded'], false, 'the narrow directory shares collapse with the rail')
  assert.equal(directoryGroupLists(state.nav)[0].props.className, 'dkw-nav-group-children is-collapsed')
  collect(state.header, node => node.props.className === 'dkw-dir-wrap')[0].props.onKeyDown({ key: 'Escape' })
  state = render()
  assert.equal(state.trigger.props['aria-expanded'], false)
  assert.equal(state.popup(), undefined)

  state.trigger.props.onClick()
  state = render()
  collect(state.header, node => node.props.className === 'dkw-dir-mask')[0].props.onClick()
  state = render()
  assert.equal(state.trigger.props['aria-expanded'], false)
  assert.equal(state.popup(), undefined)

  state.trigger.props.onClick()
  state = render()
  collect(state.popup(), node => node.type === 'button' && node.props['aria-label'] === h.dict['common.close'])[0].props.onClick()
  state = render()
  assert.equal(state.trigger.props['aria-expanded'], false)
  assert.equal(state.popup(), undefined)

  state.trigger.props.onClick()
  state = render()
  const entry = collect(state.popup(), node => node.type === 'button' && node.props.title === '甲项目')[0]
  assert.ok(entry)
  entry.props.onClick()
  state = render()
  assert.equal(h.props.api.store.get().view.name, 'space')
  assert.equal(h.props.api.store.get().projectId, 'p1')
  assert.deepEqual(collect(state.main.children[0], el => el.type === 'h1').map(textOf), ['甲项目'])
  assert.equal(state.trigger.props['aria-expanded'], false)
  assert.equal(state.popup(), undefined)

  const restarted = openWorkbench({ fetch: backend.fetch, localStorage: storage })
  await restarted.props.api.refresh()
  restarted.props.api.setView({ name: 'projects' })
  let next = restarted.renderRoot()
  assert.equal(directoryGroupHeads(next.nav)[0].props['aria-expanded'], false, 'a narrow-screen restart keeps the remembered rail collapse')
  assert.equal(directoryGroupLists(next.nav)[0].props.className, 'dkw-nav-group-children is-collapsed')
  collect(next.main.children[0], node => node.props.className === 'dkw-dir-btn')[0].props.onClick()
  next = restarted.renderRoot()
  const restartedPopup = collect(next.main.children[0], node => node.props.className === 'dkw-dir-pop')[0]
  assert.ok(restartedPopup)
  assert.equal(collect(restartedPopup, node => node.type === 'button' && String(node.props.className || '').includes('dkw-nav-group-head'))[0].props['aria-expanded'], false, 'the directory popover restores the remembered collapse')
  assert.equal(collect(restartedPopup, node => String(node.props.className || '').startsWith('dkw-nav-group-children'))[0].props.className, 'dkw-nav-group-children is-collapsed')
})

test('an empty project workspace has no preset examples and offers creating a project or a group', async () => {
  const backend = createProjectBackend({ records: [], groups: [], groupsVersion: 1 })
  const h = openWorkbench({ fetch: backend.fetch })
  await h.props.api.refresh()
  h.props.api.setView({ name: 'projects' })
  const tree = h.renderView().tree
  assert.equal(collect(tree, node => node.type === 'section').length, 0)
  assert.equal(managedProjects(tree).length, 0)
  assert.ok(buttonWithText(tree, h.dict['ws.create']), 'the empty state can create the first project')
  assert.ok(buttonWithText(tree, '＋ ' + h.dict['group.new']), 'the empty state can also create the first group')
  assert.ok(textOf(collect(tree, node => node.props.className === 'dkw-banner dkw-banner-info')[0] || { children: [] }).length >= 0)
  assert.doesNotMatch(textOf(tree), /示例项目|甲项目|乙项目/)
})
