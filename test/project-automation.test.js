import test from 'node:test'
import assert from 'node:assert/strict'
import { createProjectAutomation, occurrenceKey, normalizeRule } from '../src/project-automation.js'

/** In-memory store matching the shared project store contract. */
function memoryStore(seed = []) {
  const records = new Map(seed.map(r => [r.id, { version: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...r }]))
  let seq = 0
  const clone = r => JSON.parse(JSON.stringify(r))
  const dispatch = input => {
    const { op } = input
    switch (op) {
      case 'snapshot': return { records: [...records.values()].map(clone) }
      case 'create': {
        const id = `${input.record.kind}-${++seq}`
        const now = '2026-06-01T00:00:00.000Z'
        const defaults = { rule: 'active', project: 'active', followup: 'open', task: 'todo', decision: 'pending', change: 'pending' }
        const rec = { ...clone(input.record), id, version: 1, createdAt: now, updatedAt: now, status: input.status || input.record.status || defaults[input.record.kind] || 'open' }
        records.set(id, rec)
        return { record: clone(rec) }
      }
      case 'update': {
        const cur = records.get(input.id)
        if (!cur) throw new Error('not found')
        if (input.version !== undefined && input.version !== cur.version) throw new Error('version conflict')
        const patch = clone(input.record || {})
        const next = { ...cur, ...patch, id: cur.id, version: cur.version + 1 }
        if (patch.meta && cur.meta) next.meta = { ...cur.meta, ...patch.meta }
        records.set(cur.id, next)
        return { record: clone(next) }
      }
      case 'transition': {
        const cur = records.get(input.id)
        if (!cur) throw new Error('not found')
        const next = { ...cur, status: input.status, version: cur.version + 1 }
        records.set(cur.id, next)
        return { record: clone(next) }
      }
      default: throw new Error(`unsupported op ${op}`)
    }
  }
  return { dispatch, records, put: r => { records.set(r.id, clone(r)); return r } }
}

const T0 = Date.parse('2026-06-01T09:00:00.000Z')
const iso = ms => new Date(ms).toISOString()

function rule(id, meta, extra = {}) {
  return { id, kind: 'rule', title: `Rule ${id}`, projectId: 'p1', status: 'active', meta, ...extra }
}

test('exports the required surface and validates store', () => {
  assert.throws(() => createProjectAutomation({}), /store/)
  const store = memoryStore()
  const auto = createProjectAutomation({ store })
  assert.deepEqual(Object.keys(auto).sort(), ['close', 'run', 'start', 'tick'])
})

test('schedule fires once at the due time and is idempotent across ticks and restarts', async () => {
  const store = memoryStore([rule('r1', { trigger: { type: 'schedule', at: iso(T0 + 60_000) }, action: { type: 'notify', to: 'c1', title: 'Hi', body: 'Body' } })])
  const sent = []
  const auto = createProjectAutomation({ store, clock: () => T0, send: msg => { sent.push(msg); return { ok: true, messageId: 'm1' } } })
  let out = await auto.tick(T0 + 30_000)
  assert.equal(out.results.length, 0)
  assert.equal(sent.length, 0)
  out = await auto.tick(T0 + 60_000)
  assert.equal(out.results[0].status, 'ok')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, 'c1')
  assert.equal(sent[0].requestId, occurrenceKey('r1', { type: 'schedule', at: T0 + 60_000 }))
  assert.equal(sent[0].projectId, 'p1')
  // Another tick and a fresh instance (restart) never resend.
  await auto.tick(T0 + 120_000)
  const auto2 = createProjectAutomation({ store, clock: () => T0 + 120_000, send: msg => { sent.push(msg); return { ok: true } } })
  out = await auto2.tick(T0 + 120_000)
  assert.equal(out.results[0].status, 'duplicate')
  assert.equal(sent.length, 1)
  const logs = [...store.records.values()].filter(r => r.kind === 'log')
  assert.equal(logs.length, 1)
  assert.equal(logs[0].meta.ruleId, 'r1')
  assert.equal(logs[0].meta.status, 'ok')
  assert.equal(logs[0].meta.trigger, 'schedule')
  assert.equal(logs[0].status, 'closed')
})

test('paused rules and disabled rules do not fire', async () => {
  const store = memoryStore([
    rule('paused', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'notify' } }, { status: 'paused' }),
    rule('off', { enabled: false, trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'notify' } }),
  ])
  const sent = []
  const auto = createProjectAutomation({ store, clock: () => T0 + 1000, send: m => { sent.push(m) } })
  const out = await auto.tick(T0 + 1000)
  assert.equal(out.results.length, 0)
  assert.equal(sent.length, 0)
})

test('periodic fires once per slot, honours everyMs and quietMinutes aliases', async () => {
  const store = memoryStore([
    rule('every', { trigger: { type: 'periodic', everyMs: 3_600_000, at: iso(T0) }, action: { type: 'notify' } }),
    rule('quiet', { trigger: { type: 'silent', quietMinutes: 60 }, action: { type: 'notify' } }, { createdAt: iso(T0) }),
  ])
  const sent = []
  const auto = createProjectAutomation({ store, send: m => { sent.push(m); return { ok: true } } })
  await auto.tick(T0 + 10 * 60_000) // periodic slot 0; quiet not yet (10min < 60min)
  assert.deepEqual(sent.map(m => m.ruleId), ['every'])
  await auto.tick(T0 + 20 * 60_000) // same periodic slot -> no repeat
  assert.equal(sent.length, 1)
  await auto.tick(T0 + 3_600_000) // slot 1; quiet (since T0) has now been silent 60min -> fires once
  assert.deepEqual(sent.map(m => m.ruleId), ['every', 'every', 'quiet'])
  await auto.tick(T0 + 2 * 3_600_000) // slot 2; quiet does not repeat
  assert.deepEqual(sent.map(m => m.ruleId), ['every', 'every', 'quiet', 'every'])
  // quiet rule fires once the silence window elapses (record created at T0)
  const quietOnly = createProjectAutomation({ store: memoryStore([rule('q', { trigger: { type: 'silent', quietMinutes: 60 }, action: { type: 'notify' } }, { createdAt: iso(T0) })]), send: m => { sent.push(m) } })
  const q = await quietOnly.tick(T0 + 60 * 60_000)
  assert.equal(q.results[0].status, 'ok')
  assert.equal(q.results[0].ruleId, 'q')
})

test('event trigger fires when a record reports a matching lastEvent and status', async () => {
  const matter = { id: 'm1', kind: 'matter', title: 'Matter', projectId: 'p1', status: 'open', meta: { lastEvent: { type: 'reply', at: iso(T0 + 5_000) } } }
  const store = memoryStore([matter,
    rule('ev', { trigger: { type: 'event', recordId: 'm1', event: 'reply', onStatus: 'open' }, action: { type: 'notify', to: 'owner' } }),
    rule('other', { trigger: { type: 'event', recordId: 'm1', event: 'closed' }, action: { type: 'notify' } }),
  ])
  const sent = []
  const auto = createProjectAutomation({ store, send: m => { sent.push(m); return { ok: true } } })
  let out = await auto.tick(T0 + 1_000)
  assert.equal(out.results.find(r => r.ruleId === 'ev'), undefined)
  out = await auto.tick(T0 + 10_000)
  assert.deepEqual(out.results.map(r => r.ruleId), ['ev'])
  assert.equal(out.results[0].status, 'ok')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].matterId, 'm1')
})

test('promise fires only after due while pending; skipped once fulfilled', async () => {
  const promise = { id: 'pr1', kind: 'promise', title: 'Deliver', projectId: 'p1', status: 'open', ownerId: 'u1', due: iso(T0 + 1000) }
  const store = memoryStore([promise, rule('rm', { trigger: { type: 'promise', recordId: 'pr1' }, action: { type: 'notify' } })])
  const sent = []
  const auto = createProjectAutomation({ store, send: m => { sent.push(m) } })
  await auto.tick(T0 + 500)
  assert.equal(sent.length, 0)
  store.put({ ...store.records.get('pr1'), status: 'closed', version: 9 })
  const done = await auto.tick(T0 + 2000)
  assert.equal(done.results.length, 0)
  store.put({ ...store.records.get('pr1'), status: 'open', version: 10 })
  const out = await auto.tick(T0 + 2000)
  assert.equal(out.results[0].status, 'ok')
  assert.equal(sent.length, 1)
})

test('timeout escalates: sends escalation, marks watched record escalated, creates followup and log', async () => {
  const followup = { id: 'f1', kind: 'followup', title: 'Waiting on client', projectId: 'p1', ownerId: 'u1', status: 'waiting', createdAt: iso(T0), meta: { level: 0 } }
  const store = memoryStore([followup,
    rule('to', { trigger: { type: 'timeout', recordId: 'f1', afterMs: 3_600_000, onStatus: ['waiting'] }, action: { type: 'escalate', to: 'manager', ownerId: 'u2', body: 'No reply for an hour', level: 1 } }),
  ])
  const sent = []
  const auto = createProjectAutomation({ store, clock: () => T0 + 3_600_000, send: m => { sent.push(m); return { ok: true } } })
  let out = await auto.tick(T0 + 1_800_000)
  assert.equal(out.results.length, 0)
  out = await auto.tick(T0 + 3_600_000)
  assert.equal(out.results[0].status, 'escalated')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].kind, 'escalation')
  assert.equal(sent[0].escalation.level, 1)
  assert.equal(sent[0].escalation.reason, 'timeout')
  const updated = store.records.get('f1')
  assert.equal(updated.status, 'escalated')
  assert.equal(updated.meta.level, 1)
  assert.equal(updated.meta.escalatedBy, 'to')
  const created = [...store.records.values()].find(r => r.kind === 'followup' && r.id !== 'f1')
  assert.ok(created)
  assert.equal(created.status, 'open')
  assert.equal(created.ownerId, 'u2')
  const log = [...store.records.values()].find(r => r.kind === 'log')
  assert.equal(log.meta.status, 'escalated')
  const createdLog = created
  // No repeat on later ticks: the record is escalated now, so onStatus no longer matches and
  // the same timeout occurrence key would be blocked as a duplicate even if it did.
  out = await auto.tick(T0 + 7_200_000)
  assert.equal(sent.length, 1)
  assert.equal(out.results.length, 0)
})

test('failed send is logged and retried with backoff up to maxAttempts', async () => {
  const store = memoryStore([rule('rp', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'notify' } })])
  let calls = 0
  const auto = createProjectAutomation({
    store, clock: () => T0 + 10 * 60_000, intervalMs: 1, maxAttempts: 3, retryBaseMs: 1000,
    send: () => { calls++; throw new Error('bot down') },
  })
  let out = await auto.tick(T0 + 10 * 60_000)
  assert.equal(out.results[0].status, 'failed')
  assert.equal(calls, 1)
  const log = [...store.records.values()].find(r => r.kind === 'log')
  assert.equal(log.meta.status, 'failed')
  assert.equal(log.status, 'open') // non-terminal until a retry succeeds
  assert.match(log.meta.error, /bot down/)
  // Immediate retry is in backoff.
  out = await auto.tick(T0 + 10_000)
  assert.equal(out.results[0].status, 'backoff')
  assert.equal(calls, 1)
  // After the backoff delay it retries (still failing) and counts the attempt.
  out = await auto.tick(T0 + 1_000_000)
  assert.equal(out.results[0].status, 'failed')
  assert.equal(calls, 2)
  // Exhausted after maxAttempts.
  out = await auto.tick(T0 + 10_000_000)
  assert.equal(out.results[0].status, 'failed')
  assert.equal(calls, 3)
  out = await auto.tick(T0 + 100_000_000)
  assert.equal(out.results[0].status, 'exhausted')
  assert.equal(calls, 3)
})

test('without send/report callbacks nothing is sent and failure is recorded, not thrown', async () => {
  const store = memoryStore([
    rule('n', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'notify' } }),
    rule('r', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'report', period: 'daily' } }),
    rule('u', { trigger: { type: 'unknown' }, action: { type: 'notify' } }),
  ])
  const auto = createProjectAutomation({ store, clock: () => T0 })
  const out = await auto.tick(T0)
  assert.deepEqual(out.results.map(r => [r.ruleId, r.status]), [['n', 'failed'], ['r', 'failed']])
  assert.match(out.results[0].error, /send callback not configured/)
  assert.match(out.results[1].error, /report callback not configured/)
})

test('report action passes the agreed report contract and records report id', async () => {
  const store = memoryStore([rule('rep', { trigger: { type: 'periodic', everyMs: 86_400_000, at: iso(T0) }, action: { type: 'report', period: 'weekly', title: '周报' } })])
  const calls = []
  const report = async input => {
    calls.push(input)
    // Simulate the idempotent report module: same requestId returns the same record.
    const existing = [...store.records.values()].find(r => r.kind === 'report' && r.meta?.requestId === input.requestId)
    const record = existing || store.dispatch({ op: 'create', record: { kind: 'report', title: input.title || 'Report', projectId: input.projectId, meta: { requestId: input.requestId } } }).record
    return { ok: true, report: { id: record.id, title: record.title }, record }
  }
  const auto = createProjectAutomation({ store, report })
  const out = await auto.tick(T0 + 1000)
  assert.equal(out.results[0].status, 'ok')
  assert.equal(calls.length, 1)
  assert.deepEqual(
    { op: calls[0].op, projectId: calls[0].projectId, period: calls[0].period, source: calls[0].source, requestId: calls[0].requestId, actor: calls[0].actor },
    { op: 'report', projectId: 'p1', period: 'week', source: 'auto', requestId: occurrenceKey('rep', { type: 'periodic', at: T0, period: 'weekly' }), actor: 'automation' },
  )
  assert.equal(calls[0].trigger.ruleId, 'rep')
  const log = [...store.records.values()].find(r => r.kind === 'log')
  assert.equal(log.meta.reportRecordId, [...store.records.values()].find(r => r.kind === 'report').id)
  // action.to pushes the generated report through send; a rejected push fails the run.
  const pushStore = memoryStore([rule('rp2', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'report', period: 'day', title: '日报', to: 'c1' } })])
  const pushes = []
  const autoPush = createProjectAutomation({ store: pushStore, send: m => { pushes.push(m); return { ok: true, id: 'm1' } }, report: async () => ({ ok: true, report: { id: 'rr1', title: '日报', markdown: '# 日报' } }) })
  const pushed = await autoPush.tick(T0 + 1000)
  assert.equal(pushed.results[0].status, 'ok')
  assert.equal(pushes.length, 1)
  assert.equal(pushes[0].kind, 'report')
  assert.equal(pushes[0].to, 'c1')
  assert.match(pushes[0].body, /日报|#/)
  const rejectStore = memoryStore([rule('rp3', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'report', period: 'day', to: 'c1' } })])
  const autoReject = createProjectAutomation({ store: rejectStore, send: () => ({ ok: false, error: { code: 'BOT_NOT_CONFIGURED', message: 'no adapter' } }), report: async () => ({ ok: true, report: { id: 'rr2', title: '日报' } }) })
  const rejected = await autoReject.tick(T0 + 1000)
  assert.equal(rejected.results[0].status, 'failed')
  assert.match(rejected.results[0].error, /no adapter|BOT_NOT_CONFIGURED/)
  // Same slot does not call report again.
  const again = await auto.tick(T0 + 2000)
  assert.equal(again.results.length, 0)
  assert.equal(calls.length, 1)
  // A manual run in the same slot hits the idempotency log instead of re-reporting.
  const manual = await auto.run('rep', T0 + 2000)
  assert.equal(manual.results[0].status, 'duplicate')
  assert.equal(calls.length, 1)
})

test('create-followup and transition actions mutate the store', async () => {
  const task = { id: 't1', kind: 'task', title: 'Task', projectId: 'p1', status: 'open' }
  const store = memoryStore([task,
    rule('f', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'create-followup', title: 'Call back', ownerId: 'u1' } }),
    rule('t', { trigger: { type: 'schedule', at: iso(T0 + 1000) }, action: { type: 'transition', target: 't1', to: 'closed' } }),
  ])
  const auto = createProjectAutomation({ store, clock: () => T0 })
  let out = await auto.tick(T0)
  assert.equal(out.results.find(r => r.ruleId === 'f').status, 'ok')
  const fu = [...store.records.values()].find(r => r.kind === 'followup')
  assert.equal(fu.title, 'Call back')
  assert.equal(fu.meta.ruleId, 'f')
  assert.equal(out.results.some(r => r.ruleId === 't'), false)
  out = await auto.tick(T0 + 1000)
  assert.equal(out.results.find(r => r.ruleId === 't').status, 'ok')
  assert.equal(store.records.get('t1').status, 'closed')
})

test('run(id) executes a rule on demand and reports unknown ids', async () => {
  const store = memoryStore([rule('manual', { trigger: { type: 'schedule', at: iso(T0 + 86_400_000) }, action: { type: 'notify' } })])
  const sent = []
  const auto = createProjectAutomation({ store, clock: () => T0, send: m => { sent.push(m) } })
  let out = await auto.run('manual')
  assert.equal(out.results[0].status, 'ok')
  assert.equal(sent.length, 1)
  assert.equal(out.results[0].requestId, occurrenceKey('manual', { type: 'schedule', manual: true }))
  out = await auto.run('manual')
  assert.equal(out.results[0].status, 'duplicate')
  assert.equal(sent.length, 1)
  out = await auto.run('nope')
  assert.equal(out.results[0].status, 'missing')
})

test('tick after close is a no-op and a store error does not crash the engine', async () => {
  const store = memoryStore([rule('r', { trigger: { type: 'schedule', at: iso(T0) }, action: { type: 'notify' } })])
  const auto = createProjectAutomation({ store, clock: () => T0, send: () => ({ ok: true }) })
  auto.close()
  const out = await auto.tick(T0)
  assert.equal(out.closed, true)
  const broken = { dispatch: () => { throw new Error('disk gone') } }
  const auto2 = createProjectAutomation({ store: broken, clock: () => T0 })
  await assert.rejects(() => auto2.tick(T0), /disk gone/)
})

test('normalizeRule accepts aliases and occurrenceKey is stable', () => {
  const info = normalizeRule({ id: 'x', kind: 'rule', status: 'active', meta: { trigger: { type: 'timeout', afterMs: '1h' }, action: { type: 'notify' } } })
  assert.equal(info.trigger.type, 'timeout')
  assert.equal(info.action.type, 'notify')
  assert.equal(occurrenceKey('x', { a: 1, b: 2 }), occurrenceKey('x', { b: 2, a: 1 }))
  assert.notEqual(occurrenceKey('x', { a: 1 }), occurrenceKey('x', { a: 2 }))
})

test('start/close schedule periodic ticks that stop cleanly', async () => {
  const store = memoryStore([rule('p', { trigger: { type: 'periodic', everyMs: 1_000 }, action: { type: 'notify' } })])
  let now = T0
  const sent = []
  const auto = createProjectAutomation({ store, clock: () => now, intervalMs: 5, send: m => { sent.push(m); return { ok: true } } })
  auto.start()
  await new Promise(r => setTimeout(r, 40))
  auto.close()
  const count = sent.length
  assert.ok(count >= 1)
  now = T0 + 10_000
  await auto.tick(now)
  assert.equal(sent.length, count)
})

test('moving projects and deleting groups neither replay business notifications nor postpone quiet reminders', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createProjectStore } = await import('../src/project-store.js')
  const root = await mkdtemp(join(tmpdir(), 'project-group-rule-'))
  let store, auto
  t.after(async () => {
    try { await auto?.close() } finally {
      store?.close()
      await rm(root, { recursive: true, force: true })
    }
  })
  t.mock.timers.enable({ apis: ['Date'], now: T0 })
  store = createProjectStore({ root })
  const sent = []
  auto = createProjectAutomation({ store, send: msg => { sent.push(msg.title); return { ok: true } } })
  const create = record => store.dispatch({ op: 'create', record }).record
  const p = create({ kind: 'project', title: 'P', meta: { lastEvent: 'ready' } })
  for (const trigger of [{ type: 'event', event: 'ready' }, { type: 'silent', quietMinutes: 60 }]) {
    create({ kind: 'rule', projectId: p.id, title: trigger.type, status: 'active',
      meta: { trigger: { ...trigger, recordId: p.id }, action: { type: 'notify', to: 'local-test' } } })
  }
  await auto.tick(T0)
  assert.deepEqual(sent, ['event'])
  const { groups: [group], groupsVersion } = store.dispatch({ op: 'groupCreate', title: 'A', groupsVersion: 1 })
  t.mock.timers.setTime(T0 + 600_000)
  store.dispatch({ op: 'update', id: p.id, version: p.version, record: { groupId: group.id } })
  await auto.tick(Date.now())
  assert.deepEqual(sent, ['event'])
  t.mock.timers.setTime(T0 + 1_200_000)
  store.dispatch({ op: 'groupDelete', id: group.id, expectedProjectIds: [p.id], groupsVersion })
  await auto.tick(T0 + 3_600_000)
  assert.deepEqual(sent, ['event', 'silent'])
})

test('real project store: periodic report, notify, escalation and restart idempotency', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createProjectStore } = await import('../src/project-store.js')
  const { projectReport } = await import('../src/project-reports.js')
  const root = await mkdtemp(join(tmpdir(), 'project-automation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = createProjectStore({ root })
  const proj = store.dispatch({ op: 'create', record: { kind: 'project', title: 'P' } }).record
  const owner = store.dispatch({ op: 'create', record: { kind: 'contact', title: 'Owner' } }).record
  const boss = store.dispatch({ op: 'create', record: { kind: 'contact', title: 'Boss' } }).record
  const fu = store.dispatch({ op: 'create', record: { kind: 'followup', title: 'Waiting', projectId: proj.id, ownerId: owner.id, meta: { level: 0 } } }).record
  store.dispatch({ op: 'transition', id: fu.id, status: 'waiting' })
  // The real store stamps createdAt with the wall clock, so the wall clock is "now" here.
  const now = () => Date.now()
  const T = now()
  store.dispatch({ op: 'create', record: { kind: 'rule', title: 'Escalate', projectId: proj.id, status: 'active', meta: { trigger: { type: 'timeout', recordId: fu.id, afterMs: 3_600_000, onStatus: 'waiting' }, action: { type: 'escalate', to: boss.id, ownerId: boss.id, body: 'No reply' } } } })
  store.dispatch({ op: 'create', record: { kind: 'rule', title: 'Notify', projectId: proj.id, status: 'active', meta: { trigger: { type: 'schedule', at: new Date(T - 1000).toISOString() }, action: { type: 'notify', to: owner.id, body: 'ping' } } } })
  store.dispatch({ op: 'create', record: { kind: 'rule', title: 'Report', projectId: proj.id, status: 'active', meta: { trigger: { type: 'schedule', at: new Date(T - 500).toISOString() }, action: { type: 'report', period: 'daily', title: '日报' } } } })
  const sent = []
  const deps = { store, send: m => { sent.push(m); return { ok: true } }, report: input => projectReport(store, input), clock: now }
  const auto = createProjectAutomation(deps)
  const out = await auto.tick(T)
  assert.equal(out.results.filter(r => r.status === 'ok').length, 2) // notify + report
  assert.equal(out.results.find(r => r.status === 'escalated'), undefined) // not yet an hour
  assert.equal(sent.length, 1)
  assert.equal(sent[0].kind, 'reminder')
  const out2 = await auto.tick(T + 3_600_000)
  assert.equal(out2.results.find(r => r.status === 'escalated').ruleId !== undefined, true)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].kind, 'escalation')
  assert.equal(sent[1].escalation.level, 1)
  const after = store.dispatch({ op: 'snapshot', kind: 'followup' }).records
  const fuNow = after.find(r => r.id === fu.id)
  assert.equal(fuNow.status, 'escalated')
  assert.equal(fuNow.meta.level, 1)
  const escFollowup = after.find(r => r.id !== fu.id)
  assert.ok(escFollowup)
  assert.equal(escFollowup.ownerId, boss.id)
  assert.equal(escFollowup.status, 'open')
  const reports = store.dispatch({ op: 'snapshot', kind: 'report' }).records
  assert.equal(reports.length, 1)
  assert.equal(reports[0].title, '日报')
  const logs = store.dispatch({ op: 'snapshot', kind: 'log' }).records
  assert.equal(logs.length, 3)
  assert.deepEqual(logs.map(l => [l.meta.action, l.meta.status]).sort(), [['escalate', 'escalated'], ['notify', 'ok'], ['report', 'ok']].sort())
  // A restarted process on the same root does not repeat any completed side effect.
  store.close()
  const store2 = createProjectStore({ root })
  const sent2 = []
  const auto2 = createProjectAutomation({ store: store2, send: m => { sent2.push(m); return { ok: true } }, report: input => projectReport(store2, input), clock: now })
  const out3 = await auto2.tick(T + 3_600_000)
  assert.equal(sent2.length, 0)
  assert.equal(out3.results.filter(r => r.status === 'ok' || r.status === 'escalated').length, 0)
  assert.equal(store2.dispatch({ op: 'snapshot', kind: 'report' }).records.length, 1)
  store2.close()
})

test('archived project, paused rules, cross-project targets and clock rollback are all blocked', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createProjectStore } = await import('../src/project-store.js')
  const { projectReport } = await import('../src/project-reports.js')
  const root = await mkdtemp(join(tmpdir(), 'project-automation-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = createProjectStore({ root })
  const p1 = store.dispatch({ op: 'create', record: { kind: 'project', title: 'A' } }).record
  const p2 = store.dispatch({ op: 'create', record: { kind: 'project', title: 'B' } }).record
  const owner = store.dispatch({ op: 'create', record: { kind: 'contact', title: 'Owner' } }).record
  const task2 = store.dispatch({ op: 'create', record: { kind: 'task', title: 'T2', projectId: p2.id, ownerId: owner.id } }).record
  const fu = store.dispatch({ op: 'create', record: { kind: 'followup', title: 'Wait', projectId: p1.id, ownerId: owner.id } }).record
  store.dispatch({ op: 'transition', id: fu.id, status: 'waiting' })
  const T = Date.now()
  const rule = (title, meta, projectId = p1.id) => store.dispatch({ op: 'create', record: { kind: 'rule', title, projectId, status: 'active', meta } }).record
  const rA = rule('A notify', { trigger: { type: 'schedule', at: new Date(T - 1000).toISOString() }, action: { type: 'notify', to: owner.id } })
  const rB = rule('B cross', { trigger: { type: 'timeout', recordId: fu.id, afterMs: 0 }, action: { type: 'transition', target: task2.id, to: 'done' } }, p2.id)
  const rP = rule('Paused', { trigger: { type: 'schedule', at: new Date(T - 1000).toISOString() }, action: { type: 'notify', to: owner.id } })
  store.dispatch({ op: 'transition', id: rP.id, status: 'paused' })
  const rRep = rule('Report+push', { trigger: { type: 'schedule', at: new Date(T - 1000).toISOString() }, action: { type: 'report', period: 'day', title: '日报', to: owner.id } })
  const sent = []
  const deps = { store, clock: () => T, send: m => { sent.push(m); return { ok: true } }, report: input => projectReport(store, input) }
  const auto = createProjectAutomation(deps)
  // Archive project A: its rules must not fire.
  store.dispatch({ op: 'transition', id: p1.id, status: 'archived' })
  let out = await auto.tick(T + 10)
  assert.equal(out.results.find(r => r.ruleId === rA.id), undefined)
  assert.equal(out.results.find(r => r.ruleId === rP.id), undefined)
  // An explicit run of a paused rule must not fire either.
  const ran = await auto.run(rP.id, T + 10)
  assert.equal(ran.results[0].status, 'skipped')
  assert.equal(sent.filter(m => m.ruleId === rP.id).length, 0)
  // Reopen A. A rule in B pointing at project A's followup must not watch it.
  store.dispatch({ op: 'transition', id: p1.id, status: 'active' })
  store.dispatch({ op: 'transition', id: fu.id, status: 'open' })
  store.dispatch({ op: 'transition', id: fu.id, status: 'waiting' })
  out = await auto.tick(T + 20)
  assert.equal(out.results.find(r => r.ruleId === rB.id), undefined)
  // Schedule rule was suppressed while archived; it fires once after reopen and never again.
  assert.equal(sent.filter(m => m.ruleId === rA.id).length, 1)
  out = await auto.tick(T + 30)
  assert.equal(out.results.find(r => r.ruleId === rA.id).status, 'duplicate')
  assert.equal(sent.filter(m => m.ruleId === rA.id).length, 1)
  // A clock rollback must not fire a future rule early (the logical clock never moves back).
  const future = rule('Future', { trigger: { type: 'schedule', at: new Date(T + 5000).toISOString() }, action: { type: 'notify', to: owner.id } })
  out = await auto.tick(T - 10_000)
  assert.equal(out.results.find(r => r.ruleId === future.id), undefined)
  out = await auto.tick(T + 4000)
  assert.equal(out.results.find(r => r.ruleId === future.id), undefined)
  out = await auto.tick(T + 5000)
  assert.equal(out.results.find(r => r.ruleId === future.id).status, 'ok')
  // Report rule pushes its generated report when action.to is set.
  assert.ok(sent.some(m => m.ruleId === rRep.id && m.kind === 'report' && m.to === owner.id))
  assert.equal(store.dispatch({ op: 'snapshot', kind: 'report' }).records.length, 1)
  // A rejecting send makes the report run fail and gets logged.
  store.close()
  const store2 = createProjectStore({ root })
  const rRep2 = store2.dispatch({ op: 'create', record: { kind: 'rule', title: 'Report reject', projectId: p2.id, status: 'active', meta: { trigger: { type: 'schedule', at: new Date(T - 1000).toISOString() }, action: { type: 'report', period: 'day', to: owner.id } } } }).record
  const auto2 = createProjectAutomation({ store: store2, clock: () => T, send: () => ({ ok: false, error: { code: 'BOT_NOT_CONFIGURED' } }), report: input => projectReport(store2, input) })
  const out2 = await auto2.tick(T + 50)
  assert.equal(out2.results.find(r => r.ruleId === rRep2.id).status, 'failed')
  assert.match(out2.results.find(r => r.ruleId === rRep2.id).error, /BOT_NOT_CONFIGURED|send failed/)
  const logs2 = store2.dispatch({ op: 'snapshot', kind: 'log' }).records
  assert.equal(logs2.find(l => l.meta.ruleId === rRep2.id).meta.status, 'failed')
  store2.close()
})
