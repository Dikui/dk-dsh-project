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

const REWIND_SOURCE_KIND = 'context-tree-rewind'
const SURFACE_TYPES = new Set(['user/message', 'assistant/message', 'tool/result', 'system/message', 'developer/message'])
const isAppend = event => event?.surfaceOp === undefined || event?.surfaceOp === 'append' || event?.surfaceOp?.op === 'append'

function isRewindMarkerCandidate(event) {
  if (!event || typeof event !== 'object' || event.surfaceOp?.op !== 'replace') return false
  const message = event.type === 'user/message' ? event.data : event.data?.message
  const userMarker = event.type === 'user/message' && message?.role === 'user'
  const legacyDeveloper = event.type === 'developer/message' && message?.role === 'developer'
    && Array.isArray(message.content) && message.content.length === 0
  return (userMarker || legacyDeveloper) && message?.source?.kind === REWIND_SOURCE_KIND
}

function withTriggerEvent(events, trigger) {
  if (!trigger || !Array.isArray(events)) return events
  if (events.some(ev => ev === trigger || (Number.isSafeInteger(trigger.seq) && ev?.seq === trigger.seq))) return events
  return [...events, trigger]
}

function createFold(start) {
  return {
    start,
    lastSeq: -1,
    nodes: [],
    posBySeq: new Map(),
    children: new Map(),
    hidden: new Set(),
    calls: new Set(),
    activations: [],
  }
}

function stepFold(fold, ev, fallbackSeq, name, marker, altText) {
  if (!ev || typeof ev !== 'object') return
  const seq = Number.isSafeInteger(ev.seq) ? ev.seq : fallbackSeq
  fold.lastSeq = seq
  if (seq >= fold.start) {
    if (ev.type === 'tool/call' && ev.data?.name === name && ev.data?.callId != null) {
      fold.calls.add(ev.data.callId)
    } else if (ev.type === 'tool/result' && isAppend(ev) && ev.data?.message?.toolCallId != null && fold.calls.delete(ev.data.message.toolCallId)) {
      const text = ev.data?.message?.content?.[0]?.text
      if (!ev.data?.error && !ev.data?.message?.isError && (text === marker || (altText !== undefined && text === altText))) {
        fold.activations.push(seq)
      }
    }
  }
  if (!SURFACE_TYPES.has(ev.type)) return
  if (isAppend(ev)) {
    fold.nodes.push(seq)
    fold.posBySeq.set(seq, fold.nodes.length - 1)
    return
  }
  const op = ev.surfaceOp
  if (op?.op !== 'replace' || !Number.isSafeInteger(op.startSeq) || !Number.isSafeInteger(op.endSeq)) return
  const from = fold.posBySeq.get(op.startSeq)
  const to = fold.posBySeq.get(op.endSeq)
  if (from === undefined || to === undefined || to < from) return
  const removed = fold.nodes.splice(from, to - from + 1, seq)
  for (const r of removed) fold.posBySeq.delete(r)
  for (let k = from; k < fold.nodes.length; k++) fold.posBySeq.set(fold.nodes[k], k)
  fold.children.set(seq, removed)
  if (!isRewindMarkerCandidate(ev)) return
  const sources = ev.sourceEventSeqs
  if (!Array.isArray(sources) || !sources.every(Number.isSafeInteger)) return
  const sourceSet = new Set(sources)
  if (sourceSet.size !== sources.length || !removed.every(s => sourceSet.has(s))) return
  const work = [...removed]
  while (work.length) {
    const hiddenSeq = work.pop()
    if (fold.hidden.has(hiddenSeq)) continue
    fold.hidden.add(hiddenSeq)
    for (const child of fold.children.get(hiddenSeq) || []) work.push(child)
  }
}

function isFoldActive(fold) {
  return fold.activations.some(seq => !fold.hidden.has(seq))
}

// Fold the full surface from seq 0 so positional replacements match across
// inherited prefixes and compaction chains, while counting only own-session
// opener calls (seq >= start) not shadowed by a verified rewind marker.
function buildFold(events, start, name, marker, altText) {
  const fold = createFold(start)
  for (let i = 0; i < events.length; i++) {
    stepFold(fold, events[i], i, name, marker, altText)
  }
  return fold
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
  const altText = guided ? undefined : instructions
  const enabled = agent => !!agent && !!registry.get(names[0], agent)
  const pending = new WeakMap()
  const pendingEvents = new WeakMap()
  const folds = new WeakMap()
  const generations = new WeakMap()
  const sessionAgents = new WeakMap()
  const disposed = new WeakSet()
  const disposedSessions = new WeakSet()
  const nextGeneration = agent => {
    const next = (generations.get(agent) ?? 0) + 1
    generations.set(agent, next)
    return next
  }
  const trackAgent = (agent, session = agent?.session) => {
    if (agent && !disposed.has(agent) && session && typeof session === 'object' && !disposedSessions.has(session)) {
      sessionAgents.set(session, agent)
    }
  }
  const untrackAgent = agent => {
    if (agent?.session && typeof agent.session === 'object' && sessionAgents.get(agent.session) === agent) {
      sessionAgents.delete(agent.session)
    }
  }
  const resolveAgent = session => {
    if (!session || typeof session !== 'object' || disposedSessions.has(session)) return undefined
    const tracked = sessionAgents.get(session)
    if (tracked && !disposed.has(tracked) && (!tracked.session || tracked.session === session)) return tracked
    const agents = service('agents')
    const id = session.id ?? session.header?.id
    const direct = id !== undefined ? agents?.get?.(id) : undefined
    if (direct && !disposed.has(direct) && (!direct.session || direct.session === session)) {
      trackAgent(direct, session)
      return direct
    }
    const found = agents?.list?.().find(agent => agent && !disposed.has(agent) && agent.session === session)
    if (found) trackAgent(found, session)
    return found
  }
  const syncActivation = (agent, session, triggerEvent, { applyRegistry = true } = {}) => {
    if (!agent || disposed.has(agent) || !session || disposedSessions.has(session)) return
    const hasSnapshot = typeof session.snapshotEvents === 'function'
    const hasRead = typeof session.readEvents === 'function'
    if (!hasSnapshot && !hasRead) return
    const start = session.inheritedEventCount
    if (!Number.isSafeInteger(start) || start < 0 || (!triggerEvent && Number.isSafeInteger(session.seq) && start > session.seq)) {
      folds.delete(session)
      if (applyRegistry) {
        nextGeneration(agent)
        pending.delete(agent)
        pendingEvents.delete(session)
        registry.set(agent, [])
      }
      return
    }
    if (!triggerEvent && start === 0 && session.seq === 0) {
      if (!disposedSessions.has(session) && (applyRegistry || !folds.has(session))) {
        folds.set(session, createFold(0))
      }
      if (applyRegistry) {
        nextGeneration(agent)
        pending.delete(agent)
        pendingEvents.delete(session)
        registry.set(agent, [])
      }
      return
    }
    if (hasSnapshot) {
      if (applyRegistry) {
        nextGeneration(agent)
        pending.delete(agent)
        pendingEvents.delete(session)
      }
      try {
        const raw = session.snapshotEvents()
        if (!Array.isArray(raw)) {
          folds.delete(session)
          if (applyRegistry) registry.set(agent, [])
          return
        }
        const events = withTriggerEvent(raw, triggerEvent)
        const fold = buildFold(events, start, name, marker, altText)
        if (!disposedSessions.has(session) && (applyRegistry || !folds.has(session))) {
          folds.set(session, fold)
        }
        if (applyRegistry) registry.set(agent, isFoldActive(fold) ? names : [])
      } catch {
        // An unreadable log must conservatively hide active tools without blocking a fresh call.
        folds.delete(session)
        if (applyRegistry) registry.set(agent, [])
      }
      return
    }
    let gen
    if (applyRegistry) {
      gen = nextGeneration(agent)
      folds.delete(session)
      // Conservatively hide tools while an async fallback read is in flight so an
      // unawaited ToolStep capture cannot expose rewound tools.
      registry.set(agent, [])
    }
    const buffer = []
    pendingEvents.set(session, buffer)
    const read = Promise.resolve()
      .then(() => session.readEvents(0))
      .then(raw => {
        const ownsBuffer = pendingEvents.get(session) === buffer
        if (ownsBuffer) pendingEvents.delete(session)
        if (disposed.has(agent) || disposedSessions.has(session)) return
        if (applyRegistry ? generations.get(agent) !== gen : !ownsBuffer || folds.has(session)) return
        if (!Array.isArray(raw)) {
          folds.delete(session)
          if (applyRegistry) registry.set(agent, [])
          return
        }
        const events = withTriggerEvent(raw, triggerEvent)
        const fold = buildFold(events, start, name, marker, altText)
        let contiguous = true
        for (const buffered of buffer) {
          if (!Number.isSafeInteger(buffered?.seq) || buffered.seq <= fold.lastSeq) continue
          if (buffered.seq !== fold.lastSeq + 1) { contiguous = false; break }
          stepFold(fold, buffered, buffered.seq, name, marker, altText)
        }
        if (contiguous) folds.set(session, fold)
        else folds.delete(session)
        if (applyRegistry) registry.set(agent, isFoldActive(fold) ? names : [])
      })
      .catch(() => {
        // An unreadable log must keep tools conservatively hidden without blocking a fresh call.
        if (pendingEvents.get(session) === buffer) pendingEvents.delete(session)
        if (applyRegistry && !disposed.has(agent) && !disposedSessions.has(session) && generations.get(agent) === gen) {
          folds.delete(session)
          registry.set(agent, [])
        }
      })
      .finally(() => {
        if (pendingEvents.get(session) === buffer) pendingEvents.delete(session)
        if (pending.get(agent) === read) pending.delete(agent)
      })
    pending.set(agent, read)
    return read
  }
  for (const tool of tools) {
    registry.register({
      ...tool,
      async execute(args, exec) {
        if (!enabled(exec?.agent)) throw new Error(`Call ${name} first`)
        trackAgent(exec.agent)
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
      trackAgent(exec.agent)
      nextGeneration(exec.agent)
      pending.delete(exec.agent)
      if (exec.agent.session && typeof exec.agent.session === 'object') {
        pendingEvents.delete(exec.agent.session)
      }
      if (enabled(exec.agent)) return marker
      registry.set(exec.agent, names)
      return guided ? marker : instructions
    },
  }))
  // Sync lifecycle across four paths:
  // 1. agent/created awaits serial listeners during cold restore (seeding folds,
  //    without activating tools on non-guided hosts).
  // 2. Contiguous session/event updates advance the incremental per-session fold
  //    synchronously (O(1) posBySeq lookup) and settle rewinds before ToolStep.capture.
  // 3. Out-of-sync rewinds use synchronous session.snapshotEvents() when available
  //    (collapsing conservatively to [] on error or non-array).
  // 4. Async session.readEvents(0) fallback collapses registry.set(agent, [])
  //    immediately while pending, buffers live events, and agent/pre-step awaits
  //    pending before next().
  const restore = agent => {
    trackAgent(agent)
    if (!agent?.session || disposed.has(agent) || disposedSessions.has(agent.session) || enabled(agent)) return
    if (guided) {
      if (pending.has(agent)) return pending.get(agent)
      return syncActivation(agent, agent.session)
    }
    if (folds.has(agent.session)) return
    if (pending.has(agent)) return pending.get(agent)
    return syncActivation(agent, agent.session, undefined, { applyRegistry: false })
  }
  ctx.on?.('agent/created', ({ agent, source } = {}) => {
    trackAgent(agent)
    if (source === 'clear') {
      if (agent?.session && typeof agent.session === 'object') {
        pendingEvents.delete(agent.session)
        if (!disposedSessions.has(agent.session) && agent.session.inheritedEventCount === 0 && agent.session.seq === 0) {
          folds.set(agent.session, createFold(0))
        } else {
          folds.delete(agent.session)
        }
      }
      if (agent) {
        nextGeneration(agent)
        pending.delete(agent)
        registry.set(agent, [])
      }
      return
    }
    return restore(agent)
  })
  ctx.on?.('agent/disposed', ({ agent } = {}) => {
    if (!agent) return
    disposed.add(agent)
    nextGeneration(agent)
    pending.delete(agent)
    if (agent.session && typeof agent.session === 'object') {
      disposedSessions.add(agent.session)
      pendingEvents.delete(agent.session)
      folds.delete(agent.session)
    }
    untrackAgent(agent)
    registry.set(agent, [])
  })
  ctx.on?.('session/event', (session, event) => {
    if (!session || typeof session !== 'object' || disposedSessions.has(session)) return
    const buf = pendingEvents.get(session)
    if (buf && event) buf.push(event)
    let fold = folds.get(session)
    if (!buf && !fold && event?.seq === 0 && session.inheritedEventCount === 0) {
      fold = createFold(0)
      folds.set(session, fold)
    }
    if (fold && fold.start === session.inheritedEventCount && Number.isSafeInteger(event?.seq) && event.seq === fold.lastSeq + 1) {
      stepFold(fold, event, event.seq, name, marker, altText)
      if (isRewindMarkerCandidate(event)) {
        const agent = resolveAgent(session)
        if (agent) {
          nextGeneration(agent)
          pending.delete(agent)
          pendingEvents.delete(session)
          registry.set(agent, isFoldActive(fold) ? names : [])
        }
      }
      return
    }
    if (fold) folds.delete(session)
    if (!isRewindMarkerCandidate(event)) return
    const agent = resolveAgent(session)
    if (agent) syncActivation(agent, session, event)
  })
  ctx.on?.('agent/pre-step', async (payload, next) => {
    const agent = payload?.agent
    trackAgent(agent)
    while (agent && pending.has(agent)) await pending.get(agent)
    return next?.()
  })
  for (const agent of service('agents')?.list?.() ?? []) restore(agent)
  return true
}
