import test from 'node:test'
import assert from 'node:assert/strict'
import { installOnDemand } from '../on-demand.js'

const OPENER = 'open_project'
const MARKER = `${OPENER}: enabled`
const BUSINESS_TOOLS = ['project_query', 'project_write', 'project_collect', 'project_report']
const GUIDE = 'PROJECT GUIDE INSTRUCTIONS'

function createHarness({ guided = true, existingAgents = [], withAgentsService = true } = {}) {
  const tools = new Map()
  const sources = []
  const sections = []
  const listeners = new Map()
  const agentMap = new Map(existingAgents.map(agent => [agent.session.id, agent]))
  const disposers = []

  const registry = {
    register(definition) {
      tools.set(definition.name, definition)
      return () => { if (tools.get(definition.name) === definition) tools.delete(definition.name) }
    },
    include(source) {
      sources.push(source)
      return () => { const at = sources.indexOf(source); if (at >= 0) sources.splice(at, 1) }
    },
    get(name, agent) {
      if (tools.has(name)) return tools.get(name)
      for (const source of sources) {
        const entry = source.get(name, agent)
        if (entry) return entry
      }
      return undefined
    },
    getAll(agent) {
      if (agent === undefined) {
        const all = [...tools.values()]
        for (const source of sources) all.push(...source.getAll())
        return all
      }
      const scoped = []
      for (const source of sources) scoped.push(...source.getAll(agent))
      return scoped
    },
  }

  const services = { tools: registry }
  if (guided) {
    services.systemPrompt = {
      section(definition) {
        sections.push(definition)
        return () => { const at = sections.indexOf(definition); if (at >= 0) sections.splice(at, 1) }
      },
    }
  }
  if (withAgentsService) {
    services.agents = {
      get: id => agentMap.get(id),
      list: () => [...agentMap.values()],
    }
  }

  const ctx = {
    tools: registry,
    get: key => services[key],
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
    },
  }

  const definitions = BUSINESS_TOOLS.map(name => ({
    name,
    description: name,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() { return `${name}:ok` },
  }))

  installOnDemand(ctx, { name: OPENER, description: 'open', tools: definitions, instructions: GUIDE })

  async function emit(name, ...args) {
    const fns = listeners.get(name) ?? []
    let last
    for (const fn of fns) last = await fn(...args)
    return last
  }
  function emitSync(name, ...args) {
    const fns = listeners.get(name) ?? []
    for (const fn of fns) fn(...args)
  }
  async function preStep(agent, next) {
    const fns = listeners.get('agent/pre-step') ?? []
    let idx = 0
    const run = async () => {
      if (idx < fns.length) return fns[idx++]({ agent }, run)
      return next ? next() : undefined
    }
    return run()
  }

  return {
    ctx,
    registry,
    sections,
    listeners,
    agentMap,
    emit,
    emitSync,
    preStep,
    names: agent => registry.getAll(agent).map(tool => tool.name).sort(),
    prompt: agent => sections[0]?.text({ scope: agent }) ?? '',
    open: async agent => registry.get(OPENER, agent).execute({}, { agent, signal: new AbortController().signal }),
    cachedTool: name => registry.getAll().find(tool => tool.name === name),
    close: () => { for (const fn of disposers.splice(0).reverse()) fn() },
  }
}

function createSession({ id = 's-1', inheritedEventCount = 0, mode = 'snapshot', readEventsImpl } = {}) {
  const events = []
  const session = {
    id,
    inheritedEventCount,
    get seq() { return events.length },
    push(ev) {
      const entry = { seq: events.length, ...ev }
      events.push(entry)
      return entry
    },
    events,
  }
  if (mode === 'snapshot') {
    session.snapshotEvents = () => [...events]
  }
  if (mode === 'async' || mode === 'both') {
    session.readEvents = readEventsImpl
      ? start => readEventsImpl(start, events)
      : async start => events.slice(start)
  }
  return session
}

const sysMsg = (text = 'sys') => ({
  type: 'system/message',
  surfaceOp: 'append',
  data: { message: { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text }] } },
})
const userMsg = (text, extra = {}) => ({
  type: 'user/message',
  surfaceOp: 'append',
  data: { role: 'user', content: [{ type: 'text', text }], ...extra },
})
const assistantMsg = (text = 'ok') => ({
  type: 'assistant/message',
  surfaceOp: 'append',
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})
const openerCall = (callId, name = OPENER) => ({
  type: 'tool/call',
  data: { callId, name, arguments: {} },
})
const openerResult = (callId, text = MARKER, extra = {}) => ({
  type: 'tool/result',
  surfaceOp: 'append',
  data: { message: { toolCallId: callId, role: 'tool', content: [{ type: 'text', text }], ...extra } },
})
const rewindUser = (startSeq, endSeq, sourceEventSeqs) => ({
  type: 'user/message',
  surfaceOp: { op: 'replace', startSeq, endSeq },
  ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }),
  data: { role: 'user', content: [{ type: 'text', text: 'rewind' }], source: { kind: 'context-tree-rewind' } },
})
const rewindDev = (startSeq, endSeq, sourceEventSeqs, content = []) => ({
  type: 'developer/message',
  surfaceOp: { op: 'replace', startSeq, endSeq },
  ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }),
  data: { message: { role: 'developer', content, source: { kind: 'context-tree-rewind' } } },
})
const compactReplace = (startSeq, endSeq, sourceEventSeqs, kind = 'compact-checkpoint') => ({
  type: 'developer/message',
  surfaceOp: { op: 'replace', startSeq, endSeq },
  ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }),
  data: { message: { role: 'developer', content: [{ type: 'text', text: 'summary' }], source: { kind } } },
})
const prunerReplace = (startSeq, endSeq, callId = 'pruned', text = 'pruned') => ({
  type: 'tool/result',
  surfaceOp: { op: 'replace', startSeq, endSeq },
  sourceEventSeqs: [startSeq],
  data: { message: { toolCallId: callId, role: 'tool', content: [{ type: 'text', text }], source: { kind: 'tool-result-pruner' } } },
})

test('real-time user/message rewind from seq 0 with surfaceOp append unloads tools synchronously', async () => {
  const h = createHarness()
  const session = createSession({ id: 'sync-user' })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const u0 = session.push(userMsg('turn 1'))
  assert.equal(u0.seq, 0)
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  const a1 = session.push(assistantMsg('done'))
  assert.equal(await h.open(agent), MARKER)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(agent), GUIDE)
  const cachedQuery = h.cachedTool('project_query')
  assert.equal(await cachedQuery.execute({}, { agent }), 'project_query:ok')

  // Emit rewind before snapshot includes it; withTriggerEvent must still fold it.
  const rw = { seq: session.seq, ...rewindUser(u0.seq, a1.seq, [u0.seq, r1.seq, a1.seq]) }
  h.emitSync('session/event', session, rw)

  assert.deepEqual(h.names(agent), [])
  assert.equal(h.registry.get('project_query', agent), undefined)
  assert.equal(h.prompt(agent), '')
  await assert.rejects(() => cachedQuery.execute({}, { agent }), /Call open_project first/)

  // Also verify cold reload ignores the rewound seq-0 activation.
  session.events.push(rw)
  const cold = { session }
  await h.emit('agent/created', { agent: cold, source: 'resume' })
  assert.deepEqual(h.names(cold), [])
  assert.equal(h.prompt(cold), '')
})

test('real-time empty developer/message rewind unloads tools via session WeakMap fallback without agents service', async () => {
  const h = createHarness({ withAgentsService: false })
  const session = createSession({ id: 'weakmap-dev' })
  const agent = { session }

  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  assert.equal(await h.open(agent), MARKER)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(agent), GUIDE)

  const rw = session.push(rewindDev(u0.seq, r1.seq, [u0.seq, r1.seq]))
  h.emitSync('session/event', session, rw)

  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')
})

test('async readEvents fallback hides tools immediately while pending and settles before next()', async () => {
  const h = createHarness({ existingAgents: [] })
  assert.equal(h.listeners.get('agent/pre-step')?.length, 1)

  let releaseRead
  let gate = new Promise(resolve => { releaseRead = resolve })
  const session = createSession({
    id: 'async-rewind',
    mode: 'async',
    readEventsImpl: async (start, all) => {
      await gate
      return all.slice(start)
    },
  })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  const u1 = session.push(userMsg('turn 2'))
  const a1 = session.push(assistantMsg('reply 2'))
  assert.equal(await h.open(agent), MARKER)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())

  // Partial async rewind: tools collapse to [] while in flight, then recover after pre-step.
  const rwLater = session.push(rewindUser(u1.seq, a1.seq, [u1.seq, a1.seq]))
  h.emitSync('session/event', session, rwLater)
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')
  let laterNextRan = false
  const laterStep = h.preStep(agent, () => {
    laterNextRan = true
    assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
    assert.equal(h.prompt(agent), GUIDE)
  })
  await Promise.resolve()
  assert.equal(laterNextRan, false)
  releaseRead()
  await laterStep
  assert.equal(laterNextRan, true)

  // Full async rewind (after an un-emitted event forces a seq gap): collapsed immediately, stays unloaded after pre-step.
  gate = new Promise(resolve => { releaseRead = resolve })
  const missed = session.push(userMsg('missed'))
  const rwAll = session.push(rewindUser(u0.seq, missed.seq, [u0.seq, r1.seq, rwLater.seq, missed.seq]))
  h.emitSync('session/event', session, rwAll)
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')

  let sawBeforeRelease = false
  let namesInNext
  let promptInNext
  const stepPromise = h.preStep(agent, () => {
    sawBeforeRelease = true
    namesInNext = h.names(agent)
    promptInNext = h.prompt(agent)
  })
  await Promise.resolve()
  assert.equal(sawBeforeRelease, false)
  releaseRead()
  await stepPromise

  assert.deepEqual(namesInNext, [])
  assert.equal(promptInNext, '')
})

test('non-guided host retains activation on partial rewind and unloads when opener turn is rewound', async () => {
  const h = createHarness({ guided: false })
  const session = createSession({ id: 'unguided' })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  assert.equal(await h.open(agent), GUIDE)
  const r1 = session.push(openerResult('c1', GUIDE))
  const u1 = session.push(userMsg('turn 2'))
  const a1 = session.push(assistantMsg('reply 2'))

  // Partial rewind keeps activation because initial opener returned GUIDE (altText).
  const rwLater = session.push(rewindUser(u1.seq, a1.seq, [u1.seq, a1.seq]))
  h.emitSync('session/event', session, rwLater)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())

  // Rewinding the initial opener turn unloads tools.
  const rwAll = session.push(rewindUser(u0.seq, rwLater.seq, [u0.seq, r1.seq, rwLater.seq]))
  h.emitSync('session/event', session, rwAll)
  assert.deepEqual(h.names(agent), [])

  // Cold restore stays closed on non-guided hosts even with an active opener log.
  const coldSession = createSession({ id: 'unguided-cold' })
  coldSession.push(userMsg('turn 1'))
  coldSession.push(openerCall('c2'))
  coldSession.push(openerResult('c2', GUIDE))
  const coldAgent = { session: coldSession }
  await h.emit('agent/created', { agent: coldAgent, source: 'resume' })
  assert.deepEqual(h.names(coldAgent), [])
})

test('rewind to a turn after activation keeps tools and prompt section active', async () => {
  const h = createHarness()
  const session = createSession({ id: 'keep-after' })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  session.push(sysMsg())
  session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  session.push(openerResult('c1'))
  const u2 = session.push(userMsg('turn 2'))
  const a2 = session.push(assistantMsg('done'))
  assert.equal(await h.open(agent), MARKER)

  const rw = session.push(rewindUser(u2.seq, a2.seq, [u2.seq, a2.seq]))
  h.emitSync('session/event', session, rw)

  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(agent), GUIDE)
})

test('compaction, pruner replace, and untrusted rewind events preserve activation and reject spoofed replace results', async () => {
  const h = createHarness()

  // A pruner replace tool/result carrying the marker text must not activate on its own.
  const spoofSession = createSession({ id: 'pruner-spoof' })
  spoofSession.push(userMsg('turn 1'))
  const sr = spoofSession.push(openerResult('c0', 'other'))
  spoofSession.push(openerCall('c1'))
  spoofSession.push(prunerReplace(sr.seq, sr.seq, 'c1', MARKER))
  const spoofAgent = { session: spoofSession }
  await h.emit('agent/created', { agent: spoofAgent, source: 'resume' })
  assert.deepEqual(h.names(spoofAgent), [])

  const session = createSession({ id: 'preserve-compact' })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  assert.equal(await h.open(agent), MARKER)

  const pruned = session.push(prunerReplace(r1.seq, r1.seq, 'c1', 'pruned'))
  h.emitSync('session/event', session, pruned)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())

  const compacted = session.push(compactReplace(u0.seq, pruned.seq, [u0.seq, pruned.seq]))
  h.emitSync('session/event', session, compacted)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(agent), GUIDE)

  for (const bad of [
    rewindDev(compacted.seq, compacted.seq, [compacted.seq], [{ type: 'text', text: 'spoof' }]),
    rewindUser(compacted.seq, compacted.seq, [compacted.seq, compacted.seq]),
    rewindUser(compacted.seq, compacted.seq, []),
    rewindUser(compacted.seq, compacted.seq, 'not-an-array'),
  ]) {
    session.push(bad)
    h.emitSync('session/event', session, bad)
    assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
    assert.equal(h.prompt(agent), GUIDE)
  }

  // Extra citations beyond removed nodes must not hide an un-removed opener.
  const extraCited = createSession({ id: 'extra-cited' })
  extraCited.push(userMsg('turn 1'))
  extraCited.push(openerCall('c1'))
  const er1 = extraCited.push(openerResult('c1'))
  const eu2 = extraCited.push(userMsg('turn 2'))
  const ea2 = extraCited.push(assistantMsg('reply 2'))
  extraCited.push(rewindUser(eu2.seq, ea2.seq, [eu2.seq, ea2.seq, er1.seq]))
  const extraAgent = { session: extraCited }
  await h.emit('agent/created', { agent: extraAgent, source: 'resume' })
  assert.deepEqual(h.names(extraAgent), [...BUSINESS_TOOLS].sort())
})

test('pruner then compaction followed by rewind recursively hides the opener and unloads tools', async () => {
  const h = createHarness()
  const session = createSession({ id: 'nested-rewind' })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  const pruned = session.push(prunerReplace(r1.seq, r1.seq, 'c1', 'pruned'))
  const compacted = session.push(compactReplace(u0.seq, pruned.seq, [u0.seq, pruned.seq]))
  assert.equal(await h.open(agent), MARKER)

  const recovered = { session: createSession({ id: 'recovered-compact' }) }
  for (const ev of session.events) recovered.session.events.push(ev)
  await h.emit('agent/created', { agent: recovered, source: 'resume' })
  assert.deepEqual(h.names(recovered), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(recovered), GUIDE)

  const rw = session.push(rewindUser(compacted.seq, compacted.seq, [compacted.seq]))
  h.emitSync('session/event', session, rw)

  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')
})

test('cold recovery and hot reload ignore rewound activation, clear resets tools, and readEvents(start) fallback works', async () => {
  const session = createSession({ id: 'cold-rewound', mode: 'snapshot' })
  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  session.push(rewindUser(u0.seq, r1.seq, [u0.seq, r1.seq]))

  const agent = { session }
  const h = createHarness({ existingAgents: [agent] })
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')

  const asyncSession = createSession({ id: 'cold-async', mode: 'async' })
  const au0 = asyncSession.push(userMsg('turn 1'))
  asyncSession.push(openerCall('c1'))
  const ar1 = asyncSession.push(openerResult('c1'))
  asyncSession.push(rewindUser(au0.seq, ar1.seq, [au0.seq, ar1.seq]))
  const asyncAgent = { session: asyncSession }
  await h.emit('agent/created', { agent: asyncAgent, source: 'resume' })
  assert.deepEqual(h.names(asyncAgent), [])

  // source === 'clear' clears an active agent and skips restore.
  const clearSession = createSession({ id: 'clear-session', mode: 'snapshot' })
  clearSession.push(userMsg('turn 1'))
  clearSession.push(openerCall('c1'))
  clearSession.push(openerResult('c1'))
  const clearAgent = { session: clearSession }
  assert.equal(await h.open(clearAgent), MARKER)
  assert.deepEqual(h.names(clearAgent), [...BUSINESS_TOOLS].sort())
  await h.emit('agent/created', { agent: clearAgent, source: 'clear' })
  assert.deepEqual(h.names(clearAgent), [])
  assert.equal(h.prompt(clearAgent), '')
})

test('re-activating after rewind restores tools, prompt section, and survives cold recovery', async () => {
  const h = createHarness()
  const session = createSession({ id: 'reactivate' })
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const u0 = session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  assert.equal(await h.open(agent), MARKER)

  const rw = session.push(rewindUser(u0.seq, r1.seq, [u0.seq, r1.seq]))
  h.emitSync('session/event', session, rw)
  assert.deepEqual(h.names(agent), [])

  session.push(userMsg('turn 2'))
  session.push(openerCall('c2'))
  session.push(openerResult('c2'))
  assert.equal(await h.open(agent), MARKER)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(agent), GUIDE)
  assert.equal(await h.registry.get('project_query', agent).execute({}, { agent }), 'project_query:ok')

  const cold = { session }
  await h.emit('agent/created', { agent: cold, source: 'resume' })
  assert.deepEqual(h.names(cold), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(cold), GUIDE)
})

test('fork inheritedEventCount boundary ignores inherited activations and resolves cross-boundary rewinds', async () => {
  const h = createHarness()

  const inheritedOnly = createSession({ id: 'fork-1', inheritedEventCount: 3 })
  inheritedOnly.push(userMsg('parent turn'))
  inheritedOnly.push(openerCall('pc1'))
  inheritedOnly.push(openerResult('pc1'))
  inheritedOnly.push(userMsg('child turn'))
  const child1 = { session: inheritedOnly }
  await h.emit('agent/created', { agent: child1, source: 'fork' })
  assert.deepEqual(h.names(child1), [])

  const splitPair = createSession({ id: 'fork-2', inheritedEventCount: 2 })
  splitPair.push(userMsg('parent turn'))
  splitPair.push(openerCall('pc2'))
  splitPair.push(openerResult('pc2'))
  const child2 = { session: splitPair }
  await h.emit('agent/created', { agent: child2, source: 'fork' })
  assert.deepEqual(h.names(child2), [])

  const crossRewind = createSession({ id: 'fork-3', inheritedEventCount: 1 })
  const p0 = crossRewind.push(userMsg('parent turn'))
  crossRewind.push(openerCall('cc1'))
  const cr1 = crossRewind.push(openerResult('cc1'))
  const child3 = { session: crossRewind }
  h.agentMap.set(crossRewind.id, child3)
  await h.emit('agent/created', { agent: child3, source: 'fork' })
  assert.deepEqual(h.names(child3), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(child3), GUIDE)

  const rw = crossRewind.push(rewindUser(p0.seq, cr1.seq, [p0.seq, cr1.seq]))
  h.emitSync('session/event', crossRewind, rw)
  assert.deepEqual(h.names(child3), [])
  assert.equal(h.prompt(child3), '')
})

test('disposed agent ignores late rewind and stale async readEvents even when still in agents map', async () => {
  const h = createHarness()
  let resolveRead
  let markStarted
  const started = new Promise(resolve => { markStarted = resolve })
  const session = createSession({
    id: 'disposed-race',
    mode: 'async',
    readEventsImpl: async (start, all) => {
      markStarted()
      return new Promise(resolve => {
        resolveRead = () => resolve(all.slice(start))
      })
    },
  })
  session.push(userMsg('turn 1'))
  session.push(openerCall('c1'))
  session.push(openerResult('c1'))
  const agent = { session }
  h.agentMap.set(session.id, agent)

  const created = h.emit('agent/created', { agent, source: 'resume' })
  await started
  h.emitSync('agent/disposed', { agent })
  resolveRead()
  await created
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')

  // Even while agentMap still holds the disposed agent, session/event must not re-sync it.
  const rw = session.push(rewindUser(0, 2, [0, 2]))
  h.emitSync('session/event', session, rw)
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')
})

test('Medium 9a: forked async session never activates from partial suffix when readEvents(0) fails', async () => {
  const h = createHarness()
  const calls = []
  const session = createSession({
    id: 'fork-suffix-only',
    inheritedEventCount: 1,
    mode: 'async',
    readEventsImpl: async (start, all) => {
      calls.push(start)
      if (start === 0) throw new Error('prefix unavailable')
      return all.slice(start)
    },
  })
  const p0 = session.push(userMsg('parent'))
  session.push(openerCall('c1'))
  const r1 = session.push(openerResult('c1'))
  session.push(rewindUser(p0.seq, r1.seq, [p0.seq, r1.seq]))

  const child = { session }
  await h.emit('agent/created', { agent: child, source: 'fork' })
  assert.deepEqual(calls, [0])
  assert.deepEqual(h.names(child), [])
  assert.equal(h.prompt(child), '')
})

test('Medium 9b: snapshotEvents throwing or returning non-array during rewind collapses tools to []', async () => {
  const h = createHarness()
  let mode = 'throw'
  const session = {
    id: 'snapshot-error',
    inheritedEventCount: 0,
    get seq() { return 4 },
    snapshotEvents() {
      if (mode === 'throw') throw new Error('corrupt log')
      return null
    },
  }
  const agent = { session }
  h.agentMap.set(session.id, agent)

  assert.equal(await h.open(agent), MARKER)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())

  // seq 3 without prior contiguous events forces snapshotEvents() path.
  h.emitSync('session/event', session, { seq: 3, ...rewindUser(0, 2, [0, 2]) })
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')

  // Fresh opener call still works after conservative collapse.
  assert.equal(await h.open(agent), MARKER)
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())

  mode = 'non-array'
  h.emitSync('session/event', session, { seq: 4, ...rewindUser(0, 3, [0, 3]) })
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')
})

test('Medium 12: async-only host folds contiguous session/event synchronously with zero drop before ToolStep capture', async () => {
  const h = createHarness()
  const readCalls = []
  const session = createSession({
    id: 'async-contiguous',
    mode: 'async',
    readEventsImpl: async (start, all) => {
      readCalls.push(start)
      return all.slice(start)
    },
  })
  const agent = { session }
  h.agentMap.set(session.id, agent)
  await h.emit('agent/created', { agent, source: 'new' })

  const u0 = session.push(userMsg('turn 1'))
  h.emitSync('session/event', session, u0)
  const c1 = session.push(openerCall('c1'))
  h.emitSync('session/event', session, c1)
  assert.equal(await h.open(agent), MARKER)
  const r1 = session.push(openerResult('c1'))
  h.emitSync('session/event', session, r1)
  const u1 = session.push(userMsg('turn 2'))
  h.emitSync('session/event', session, u1)
  const a1 = session.push(assistantMsg('reply 2'))
  h.emitSync('session/event', session, a1)

  const rwLater = session.push(rewindUser(u1.seq, a1.seq, [u1.seq, a1.seq]))
  h.emitSync('session/event', session, rwLater)
  // Checked immediately before any await or agent/pre-step (ToolStep.capture time).
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.equal(h.prompt(agent), GUIDE)
  assert.deepEqual(readCalls, [])

  const rwAll = session.push(rewindUser(u0.seq, rwLater.seq, [u0.seq, r1.seq, rwLater.seq]))
  h.emitSync('session/event', session, rwAll)
  assert.deepEqual(h.names(agent), [])
  assert.equal(h.prompt(agent), '')
  assert.deepEqual(readCalls, [])
})

test('Item 7a: non-guided forked async session seeds fold on agent/created without activating cold start', async () => {
  const h = createHarness({ guided: false })
  const readCalls = []
  const session = createSession({
    id: 'unguided-fork-async',
    inheritedEventCount: 1,
    mode: 'async',
    readEventsImpl: async (start, all) => {
      readCalls.push(start)
      return all.slice(start)
    },
  })
  // Parent event seq 0 is already present before agent/created (so session.seq === 1 === inheritedEventCount).
  const p0 = session.push(userMsg('parent turn'))
  const agent = { session }
  h.agentMap.set(session.id, agent)

  await h.emit('agent/created', { agent, source: 'fork' })
  assert.deepEqual(readCalls, [0])
  assert.deepEqual(h.names(agent), [])

  const c1 = session.push(openerCall('c1'))
  h.emitSync('session/event', session, c1)
  assert.equal(await h.open(agent), GUIDE)
  const r1 = session.push(openerResult('c1', GUIDE))
  h.emitSync('session/event', session, r1)
  const u1 = session.push(userMsg('turn 2'))
  h.emitSync('session/event', session, u1)
  const a1 = session.push(assistantMsg('reply 2'))
  h.emitSync('session/event', session, a1)

  const rwLater = session.push(rewindUser(u1.seq, a1.seq, [u1.seq, a1.seq]))
  h.emitSync('session/event', session, rwLater)
  // Checked synchronously before agent/pre-step: zero 2 -> 0 -> 2 drop and no extra readEvents.
  assert.deepEqual(h.names(agent), [...BUSINESS_TOOLS].sort())
  assert.deepEqual(readCalls, [0])

  const rwAll = session.push(rewindUser(p0.seq, rwLater.seq, [p0.seq, r1.seq, rwLater.seq]))
  h.emitSync('session/event', session, rwAll)
  assert.deepEqual(h.names(agent), [])
  assert.deepEqual(readCalls, [0])
})

test('Item 7b: disposed session and cross-object session ID collisions never activate replacement agent', async () => {
  const h = createHarness()
  const session1 = createSession({ id: 'same-id' })
  session1.push(userMsg('turn 1'))
  session1.push(openerCall('c1'))
  session1.push(openerResult('c1'))
  const u2 = session1.push(userMsg('turn 2'))
  const a2 = session1.push(assistantMsg('reply 2'))
  const agent1 = { session: session1 }
  h.agentMap.set('same-id', agent1)
  await h.emit('agent/created', { agent: agent1, source: 'new' })
  assert.equal(await h.open(agent1), MARKER)
  assert.deepEqual(h.names(agent1), [...BUSINESS_TOOLS].sort())

  h.emitSync('agent/disposed', { agent: agent1 })

  const session2 = createSession({ id: 'same-id' })
  const agent2 = { session: session2 }
  h.agentMap.set('same-id', agent2)
  await h.emit('agent/created', { agent: agent2, source: 'clear' })
  assert.deepEqual(h.names(agent2), [])

  // Late partial-rewind event on disposed session1 must not activate agent2.
  const rwOld = session1.push(rewindUser(u2.seq, a2.seq, [u2.seq, a2.seq]))
  h.emitSync('session/event', session1, rwOld)
  assert.deepEqual(h.names(agent2), [])
  assert.equal(h.prompt(agent2), '')

  // Even a never-disposed foreign session sharing id 'same-id' must not resolve to agent2.
  const foreignSession = createSession({ id: 'same-id' })
  foreignSession.push(userMsg('foreign turn 1'))
  foreignSession.push(openerCall('fc1'))
  foreignSession.push(openerResult('fc1'))
  const fu2 = foreignSession.push(userMsg('foreign turn 2'))
  const fa2 = foreignSession.push(assistantMsg('foreign reply 2'))
  const rwForeign = foreignSession.push(rewindUser(fu2.seq, fa2.seq, [fu2.seq, fa2.seq]))
  h.emitSync('session/event', foreignSession, rwForeign)
  assert.deepEqual(h.names(agent2), [])
  assert.equal(h.prompt(agent2), '')
})
