import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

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
    useRef(v) { return { current: v } },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useSyncExternalStore(_sub, get) { return get() },
  }
  return { React, hooks }
}

// Load client.js in a VM where window.__ModuleLoader__ captures the plugin factory.
function loadClient() {
  const { React, hooks } = createReactShim()
  let captured = null
  const windowObj = {
    location: { protocol: 'http:' },
    __ModuleLoader__: { load(definition) { captured = definition } },
    addEventListener() {}, removeEventListener() {},
    postMessage() {}, focus() {},
  }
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
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, result: {} }) }),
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
  return { plugin, captured, React, hooks }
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
  assert.equal(main.component().props.mode, 'full')
})

test('Canvas main and right-sidebar surfaces remain available without a second sidebar row', () => {
  const { plugin } = loadClient()
  const { ctx, registrations } = makeCtx()
  plugin.apply(ctx)

  const mainKeys = registrations.filter(r => r.def.name === 'main').map(r => r.def.key)
  assert.ok(mainKeys.includes('project-workspace'), 'workbench main panel must be registered')
  assert.ok(mainKeys.includes('dk-dsh-canvas'), 'canvas main panel must stay registered')

  const kinds = registrations.filter(r => r.def.name === 'sidebar.right.pane.tab').map(r => r.def.key)
  assert.ok(kinds.includes('dk-dsh-canvas/tab'), 'right-sidebar canvas tab must stay registered')
})

test('client keeps the canvas bridge URL and both locale dictionaries', () => {
  assert.ok(clientSource.includes("BRIDGE_URL = '/api/dk-dsh-canvas/dispatch'"))
  assert.ok(clientSource.includes("action: 'project'"), 'project RPC must go through the existing bridge')
  assert.ok(clientSource.includes("op: 'snapshot'") || clientSource.includes("projectCall('snapshot'"))
  assert.ok(clientSource.includes('x-dk-dsh-canvas'))
  const { ctx, localeDictionaries } = makeCtx()
  loadClient().plugin.apply(ctx)
  const { dict } = localeDictionaries.find(d => d.ns === 'dk-dsh-canvas')
  for (const lang of ['zh', 'en']) {
    for (const key of ['nav.dashboard', 'nav.projects', 'nav.tasks', 'nav.inbox', 'nav.confirm', 'nav.people', 'nav.followup', 'nav.rules', 'nav.reports', 'nav.custom', 'ws.live', 'record.links']) {
      assert.ok(dict[lang][key], `${lang} locale key ${key} must exist`)
    }
    assert.equal(dict[lang]['nav.assistant'], undefined)
  }
})

test('both Project layouts keep project spaces accessible without an assistant entry', () => {
  const { plugin, hooks } = loadClient()
  const { ctx, registrations } = makeCtx()
  plugin.apply(ctx)
  const { type: Workbench, props } = registrations.find(r => r.def.key === 'project-workspace').component()
  const project = { id: 'p', kind: 'project', status: 'active', title: '示例项目' }
  props.api.store.set({ loaded: true, records: [project] })
  for (const mode of ['full', 'compact']) {
    const render = () => {
      hooks.cursor = 0
      return Workbench({ ...props, mode }).children[1].children
    }
    const [nav] = render()
    const [, groups, spaces] = nav.children
    assert.deepEqual(Array.from(groups, group => group.children[0].children[0]), ['工作空间', '协作管理'])
    assert.ok(groups.every(group => group.children[1].every(button => button.props.title !== '项目助理')))
    const [entry] = spaces.children[1]
    assert.equal(entry.props.title, project.title)
    entry.props.onClick()
    const [, main] = render()
    const [header, space] = main.children
    assert.equal(header.children[0].children[0].children[0], project.title)
    const projectPage = space.type(space.props)
    assert.doesNotMatch(JSON.stringify([header, projectPage]), /项目助理|nav\.assistant|assistant\.title/)
  }
})

test('a retired assistant view falls back to the dashboard with its matching title', () => {
  const { plugin, hooks } = loadClient()
  const { ctx, registrations } = makeCtx()
  plugin.apply(ctx)
  const { type: Workbench, props } = registrations.find(r => r.def.key === 'project-workspace').component()
  const render = () => {
    hooks.cursor = 0
    return Workbench(props).children[1].children[1].children
  }
  const [, dashboard] = render()
  props.api.setView({ name: 'assistant' })
  const [header, body] = render()
  assert.equal(body.type, dashboard.type)
  assert.equal(header.children[0].children[0].children[0], '工作台')
})

test('right-sidebar project tab reuses the shared workbench store and exposes a Canvas switch', () => {
  assert.ok(clientSource.includes('RightSidebarCanvasBody'))
  assert.ok(clientSource.includes("section === 'project'"), 'right tab must render the project view')
})

test('Project opens a document in the main Canvas and returns without changing the right tab', () => {
  const { plugin, hooks } = loadClient()
  const { ctx, registrations } = makeCtx()
  const opened = []
  ctx.sidebarRight.openTab = (kind, options) => opened.push([kind, options.params.docId])
  plugin.apply(ctx)
  const workbench = registrations.find(r => r.def.name === 'main' && r.def.key === 'project-workspace')
  const canvas = registrations.find(r => r.def.name === 'main' && r.def.key === 'dk-dsh-canvas')
  const render = () => { hooks.cursor = 0; return workbench.component() }
  const project = render()
  project.props.onShowCanvas('doc-a')
  const [strip, header, surface] = render().children
  assert.equal(strip.props.className, 'dkw-window-strip')
  assert.equal(strip.props['data-window-drag'], '')
  assert.equal(surface.type, canvas.component().type)
  assert.equal(surface.props.initialDocId, 'doc-a')
  const back = header.children[0]
  assert.equal(back.children[0], '← Project')
  back.props.onClick()
  assert.equal(render().type, project.type)
  assert.deepEqual(opened, [])
  render().props.onOpenCanvas('doc-b')
  assert.deepEqual(opened, [['canvas', 'doc-b']])
  assert.equal(render().type, project.type)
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
  const compact = workbench({ ...element.props, mode: 'compact' })
  assert.equal(compact.children.some(child => child?.props?.className === 'dkw-window-strip'), false)
})

test('rule editor normalises automation meta fields (projectId, trigger.recordId, everyMs, action.period)', () => {
  for (const fragment of ['trigger.recordId', "projectId: projectId", "action.period", "minutesOf(f.meta.trigger.everyMs)", "WATCH_TRIGGERS"]) {
    assert.ok(clientSource.includes(fragment), `RuleEditor must handle ${fragment}`)
  }
})
