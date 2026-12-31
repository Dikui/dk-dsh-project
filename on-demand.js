import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Resolve the host's pipeline, not a second bundled copy of DSH.
async function registryClass() {
  const dir = process.env.DSH_INSTALL_DIR
  const anchor = dir && isAbsolute(dir) ? join(dir, 'package.json') : import.meta.url
  let entry
  try {
    entry = createRequire(anchor).resolve('@deepseek-ai/dsh-tools/pipeline')
  } catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error
    return undefined
  }
  return (await import(pathToFileURL(entry).href)).AgentToolRegistry
}
const AgentRegistry = await registryClass()

// Hosts with scoped include() but no public AgentToolRegistry export.
function scopedRegistry() {
  const definitions = new Map()
  const active = new WeakSet()
  return {
    register(tool) { definitions.set(tool.name, tool) },
    set(agent, names) { if (names.length) active.add(agent); else active.delete(agent) },
    get(name, agent) { return agent === undefined || active.has(agent) ? definitions.get(name) : undefined },
    getAll(agent) { return agent === undefined || active.has(agent) ? [...definitions.values()] : [] },
  }
}

// Only replay a successful call made by this session, never an inherited
// header, a user message, or the old (always visible) business tool list.
async function hasActivation(session, name, marker) {
  const calls = new Set()
  const start = session.inheritedEventCount
  if (!Number.isSafeInteger(start) || start < 0 || start === session.seq) return false
  for (const { type, data } of await session.readEvents(start)) {
    if (type === 'tool/call' && data.name === name) calls.add(data.callId)
    if (type !== 'tool/result' || !calls.delete(data.message.toolCallId)) continue
    if (!data.error && !data.message.isError && data.message.content?.[0]?.text === marker) return true
  }
  return false
}

/** Mount one always-visible opener and an Agent-local group of tools. */
export function installOnDemand(ctx, { name, description, tools, instructions }) {
  if (!tools.length || typeof ctx.tools.include !== 'function') return false
  const registry = AgentRegistry ? new AgentRegistry() : scopedRegistry()
  const names = tools.map(tool => tool.name)
  const marker = `${name}: enabled`
  const service = key => typeof ctx.get === 'function' ? ctx.get(key) : ctx[key]
  const prompt = service('systemPrompt')
  const guided = typeof prompt?.section === 'function'
  const enabled = agent => !!agent && !!registry.get(names[0], agent)
  for (const tool of tools) {
    registry.register({
      ...tool,
      async execute(args, exec) {
        if (!enabled(exec?.agent)) throw new Error(`Call ${name} first`)
        return tool.execute(args, exec)
      },
    })
  }
  ctx.effect(() => ctx.tools.include(registry))
  if (guided) {
    ctx.effect(() => prompt.section({
      name: `on-demand:${name}`, order: 900, interpolate: false,
      text: ({ scope }) => enabled(scope) ? instructions : '',
    }))
  }
  ctx.effect(() => ctx.tools.register({
    name, description,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute(args, exec) {
      if (!exec?.agent) throw new Error('Agent required')
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) throw new Error('No parameters expected')
      exec.signal?.throwIfAborted()
      if (enabled(exec.agent)) return marker
      registry.set(exec.agent, names)
      return guided ? marker : instructions
    },
  }))
  // Agent creation waits for serial listeners. During a plugin reload, also
  // await any in-flight read before the next step captures its tools.
  const pending = new WeakMap()
  const restore = agent => {
    if (!guided || !agent?.session?.readEvents || enabled(agent)) return
    if (pending.has(agent)) return pending.get(agent)
    const read = hasActivation(agent.session, name, marker).then(active => {
      if (active && pending.get(agent) === read) registry.set(agent, names)
    }).catch(() => {
      // An unreadable log must not activate tools or prevent a fresh call.
    }).finally(() => { if (pending.get(agent) === read) pending.delete(agent) })
    pending.set(agent, read)
    return read
  }
  ctx.on?.('agent/created', ({ agent, source }) => source === 'clear' ? undefined : restore(agent))
  ctx.on?.('agent/disposed', ({ agent }) => {
    if (agent) { pending.delete(agent); registry.set(agent, []) }
  })
  const existing = service('agents')?.list?.() ?? []
  if (existing.length) {
    for (const agent of existing) restore(agent)
    ctx.on?.('agent/pre-step', async ({ agent }, next) => {
      if (pending.has(agent)) await pending.get(agent)
      return next()
    })
  }
  return true
}
