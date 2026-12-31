import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { createProjectStore, isProjectStoreError } from '../src/project-store.js'

function tempRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'project-store-test-'))
  const root = join(dir, 'store')
  mkdirSync(root)
  return { dir, root }
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(isProjectStoreError(err), `expected ProjectStoreError, got ${err}`)
    assert.equal(err.code, code, err.message)
    return true
  })
}

function withStore(fn) {
  const { dir, root } = tempRoot()
  const store = createProjectStore({ root })
  try {
    return fn(store, root, dir)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

function project(store, title = 'P') {
  return store.dispatch({ op: 'create', record: { kind: 'project', title } }).record
}
function task(store, projectId, title, extra = {}) {
  return store.dispatch({ op: 'create', record: { kind: 'task', title, projectId, ...extra } }).record
}
function transition(store, id, status, extra = {}) {
  return store.dispatch({ op: 'transition', id, status, ...extra }).record
}

const APPROVAL_KINDS = new Set(['decision', 'change'])

test('a task can only reference an existing milestone in its own project', () => withStore(store => {
  const a = project(store), b = project(store, 'B')
  const milestone = store.dispatch({ op: 'create', record: { kind: 'milestone', projectId: a.id, title: 'M' } }).record
  const link = milestoneId => ({ meta: { milestoneId } })
  expectCode(() => task(store, a.id, 'missing', link('missing')), 'INVALID_REFERENCE')
  expectCode(() => task(store, a.id, 'wrong type', link(a.id)), 'INVALID_REFERENCE')
  expectCode(() => task(store, b.id, 'other project', link(milestone.id)), 'CROSS_PROJECT')
  const linked = task(store, a.id, 'linked', link(milestone.id))
  const move = record => store.dispatch({ op: 'update', id: record.id, version: record.version, record: { projectId: b.id } })
  expectCode(() => move(linked), 'CROSS_PROJECT')
  expectCode(() => move(milestone), 'CROSS_PROJECT')
  const trashed = store.dispatch({ op: 'taskDelete', id: linked.id, version: linked.version }).record
  expectCode(() => move(milestone), 'CROSS_PROJECT')
  const restored = store.dispatch({ op: 'taskRestore', id: linked.id, version: trashed.version }).record
  assert.equal(restored.meta.milestoneId, milestone.id)
  store.dispatch({ op: 'update', id: linked.id, version: restored.version, record: link(null) })
  assert.equal(move(milestone).record.projectId, b.id)
}))

test('milestone trash preserves status and history, with versioned retries and archive protection', () => withStore(store => {
  const p = project(store)
  const m = store.dispatch({ op: 'create', record: { kind: 'milestone', projectId: p.id, title: '发布' } }).record
  const closed = transition(store, m.id, 'closed')
  const del = { op: 'milestoneDelete', id: m.id, version: closed.version, requestId: 'remove-release' }
  expectCode(() => store.dispatch({ ...del, version: undefined }), 'VALIDATION')
  expectCode(() => store.dispatch({ ...del, version: m.version }), 'VERSION_CONFLICT')
  expectCode(() => store.dispatch({ ...del, op: 'taskDelete' }), 'VALIDATION')
  expectCode(() => store.dispatch({ ...del, id: p.id }), 'VALIDATION')
  const receipt = store.dispatch(del)
  assert.deepEqual(store.dispatch(del), receipt)
  expectCode(() => store.dispatch({ ...del, version: 3 }), 'REQUEST_CONFLICT')
  assert.equal(store.dispatch({ op: 'search', query: m.title }).records.length, 0)
  assert.equal(store.dispatch({ op: 'snapshot', kind: 'milestone' }).records.length, 0)
  const [removed] = store.dispatch({ op: 'snapshot', kind: 'milestone', includeDeleted: true }).records
  assert.ok(removed.deletedAt)
  assert.equal(removed.version, 3)
  expectCode(() => task(store, p.id, 'new', { meta: { milestoneId: m.id } }), 'INVALID_REFERENCE')
  const restore = { op: 'milestoneRestore', id: m.id, version: removed.version }
  expectCode(() => store.dispatch({ ...restore, version: closed.version }), 'VERSION_CONFLICT')
  const restored = store.dispatch(restore).record
  assert.equal(restored.status, 'closed')
  assert.equal(restored.version, 4)
  assert.equal(restored.deletedAt, undefined)
  const [row] = store.dispatch({ op: 'snapshot', kind: 'milestone', trace: true }).records
  assert.deepEqual(row.trace.slice(-2).map(e => e.op), ['milestoneDelete', 'milestoneRestore'])
  transition(store, p.id, 'archived')
  expectCode(() => store.dispatch({ op: 'milestoneDelete', id: m.id, version: restored.version }), 'PROJECT_ARCHIVED')
}))

test('milestone deletion protects active references and requires restoring the milestone before its trashed tasks', () => withStore(store => {
  const p = project(store)
  const m = store.dispatch({ op: 'create', record: { kind: 'milestone', projectId: p.id, title: '发布' } }).record
  const t = task(store, p.id, '部署', { meta: { milestoneId: m.id } })
  const remove = () => store.dispatch({ op: 'milestoneDelete', id: m.id, version: m.version })
  expectCode(remove, 'MILESTONE_IN_USE')
  const deleted = store.dispatch({ op: 'taskDelete', id: t.id, version: t.version }).record
  const { record } = remove()
  const restoreTask = () => store.dispatch({ op: 'taskRestore', id: t.id, version: deleted.version })
  assert.throws(restoreTask, /先恢复.*里程碑.*发布/)
  const restored = store.dispatch({ op: 'milestoneRestore', id: m.id, version: record.version }).record
  assert.equal(restoreTask().record.meta.milestoneId, m.id)
  store.dispatch({ op: 'update', id: t.id, version: 3, record: { meta: { milestoneId: null } } })
  store.dispatch({ op: 'create', record: { kind: 'rule', title: '提醒', projectId: p.id, meta: { trigger: { recordId: m.id } } } })
  expectCode(() => store.dispatch({ op: 'milestoneDelete', id: m.id, version: restored.version }), 'MILESTONE_IN_USE')
}))

test('task trash hides records from normal reads and restores the original workflow and history', () => withStore(store => {
  const p = project(store)
  const t = task(store, p.id, 'discardable')
  const current = transition(store, t.id, 'doing')
  const del = { op: 'taskDelete', id: t.id, version: current.version, requestId: 'trash' }
  expectCode(() => store.dispatch({ ...del, version: undefined }), 'VALIDATION')
  expectCode(() => store.dispatch({ ...del, version: 1 }), 'VERSION_CONFLICT')
  expectCode(() => store.dispatch({ ...del, id: p.id, version: 1 }), 'VALIDATION')
  const result = store.dispatch(del)
  assert.deepEqual(store.dispatch(del), result)
  expectCode(() => store.dispatch({ ...del, id: 'other' }), 'REQUEST_CONFLICT')
  assert.equal(store.dispatch({ op: 'snapshot', kind: 'task' }).records.length, 0)
  assert.equal(store.dispatch({ op: 'search', query: t.title }).records.length, 0)
  const [removed] = store.dispatch({ op: 'snapshot', kind: 'task', includeDeleted: true }).records
  assert.ok(removed.deletedAt)
  assert.equal(removed.version, 3)
  expectCode(() => transition(store, t.id, 'review'), 'NOT_FOUND')
  expectCode(() => task(store, p.id, 'new', { dependsOn: [t.id] }), 'INVALID_REFERENCE')
  expectCode(() => store.dispatch({ op: 'taskRestore', id: t.id, version: 2 }), 'VERSION_CONFLICT')
  const restored = store.dispatch({ op: 'taskRestore', id: t.id, version: 3 }).record
  assert.equal(restored.status, 'doing')
  assert.equal(restored.version, 4)
  assert.equal(restored.deletedAt, undefined)
  const [row] = store.dispatch({ op: 'snapshot', kind: 'task', trace: true }).records
  assert.deepEqual(row.trace.slice(-2).map(e => e.op), ['taskDelete', 'taskRestore'])
}))

test('deleting a task never cascades to children, dependents or automation rules', () => withStore(store => {
  const p = project(store)
  const t = task(store, p.id, 'parent')
  const remove = r => store.dispatch({ op: 'taskDelete', id: r.id, version: r.version })
  const child = task(store, p.id, 'child', { parentId: t.id })
  expectCode(() => remove(t), 'TASK_IN_USE')
  remove(child)
  const next = task(store, p.id, 'next', { dependsOn: [t.id] })
  expectCode(() => remove(t), 'TASK_IN_USE')
  remove(next)
  remove(t)
  expectCode(() => store.dispatch({ op: 'taskRestore', id: child.id, version: 2 }), 'INVALID_REFERENCE')
  const parent = store.dispatch({ op: 'taskRestore', id: t.id, version: 2 }).record
  store.dispatch({ op: 'create', record: { kind: 'rule', title: 'watch', projectId: p.id, meta: { trigger: { recordId: t.id } } } })
  expectCode(() => remove(parent), 'TASK_IN_USE')
  toReview(store, t.id)
  accept(store, t.id)
  expectCode(() => store.dispatch({ op: 'taskRestore', id: child.id, version: 2 }), 'INVALID_REFERENCE')
}))

test('project archival freezes trash and permanent deletion includes trashed tasks', () => withStore(store => {
  const p = project(store)
  const a = task(store, p.id, 'old')
  const b = task(store, p.id, 'live')
  const del = { op: 'taskDelete', id: a.id, version: 1, requestId: 'trash' }
  store.dispatch(del)
  const archived = transition(store, p.id, 'archived')
  expectCode(() => store.dispatch({ op: 'taskRestore', id: a.id, version: 2 }), 'PROJECT_ARCHIVED')
  expectCode(() => store.dispatch({ op: 'taskDelete', id: b.id, version: 1 }), 'PROJECT_ARCHIVED')
  store.dispatch({ op: 'projectDelete', actor: 'user', id: p.id, version: archived.version, confirmTitle: p.title, expectedRecordCount: 2 })
  assert.equal(store.dispatch({ op: 'snapshot', includeDeleted: true }).records.length, 0)
  expectCode(() => store.dispatch(del), 'REQUEST_CONFLICT')
}))

/** Human acceptance of a task (review -> done) requires actor=user. */
function accept(store, id) {
  return store.dispatch({ op: 'transition', id, status: 'done', actor: 'user' }).record
}

/** Drive a fresh task through todo -> doing -> review. */
function toReview(store, id) {
  transition(store, id, 'doing')
  return transition(store, id, 'review')
}
const DEFAULT_STATUS = {
  project: 'active', rule: 'active', decision: 'pending', change: 'pending', task: 'todo', followup: 'open',
}

test('createProjectStore validates root and survives persistence round trip', () => {
  expectCode(() => createProjectStore({}), 'INVALID_ROOT')
  expectCode(() => createProjectStore({ root: 'relative/dir' }), 'INVALID_ROOT')
  withStore((store, root) => {
    assert.deepEqual(store.dispatch({ op: 'snapshot' }), { records: [], groups: [], groupsVersion: 1 })
    const p = project(store, '长沙交付项目')
    assert.match(p.id, /^[0-9a-f-]{36}$/)
    assert.equal(p.version, 1)
    assert.equal(p.status, 'active')
    assert.equal(p.createdAt, p.updatedAt)
    const contact = store.dispatch({ op: 'create', record: { kind: 'contact', title: '张三' } }).record
    assert.equal(contact.status, 'open')
    assert.equal('projectId' in contact, false)
    const records = store.dispatch({ op: 'snapshot' }).records
    // Snapshot order is (created_at, id); both inserts can share a millisecond.
    const expected = [p.id, contact.id]
    if (p.createdAt === contact.createdAt) expected.sort()
    assert.deepEqual(records.map(r => r.id), expected)

    store.close()
    store.close() // idempotent
    expectCode(() => store.dispatch({ op: 'snapshot' }), 'STORE_CLOSED')

    const reopened = createProjectStore({ root })
    try {
      assert.deepEqual(reopened.dispatch({ op: 'snapshot' }), { records, groups: [], groupsVersion: 1 })
    } finally {
      reopened.close()
    }
  })
})

test('all kinds accept only their declared statuses and default correctly', () => {
  withStore((store) => {
    const p = project(store)
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', status: 'open' } }), 'INVALID_STATUS')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: 'x', projectId: p.id, status: 'done' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: 'x', projectId: p.id, status: 'bogus' } }), 'INVALID_STATUS')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'decision', title: 'x', projectId: p.id, status: 'approved' } }), 'APPROVAL_REQUIRED')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'change', title: 'x', projectId: p.id, status: 'rejected' } }), 'APPROVAL_REQUIRED')

    const kinds = ['contact', 'milestone', 'matter', 'task', 'activity', 'requirement', 'issue', 'risk', 'decision', 'change', 'asset', 'inbox', 'followup', 'rule', 'log', 'meeting', 'report', 'delivery']
    const expects = {
      task: ['todo', 'doing', 'review', 'done'],
      decision: ['pending', 'approved', 'rejected'],
      change: ['pending', 'approved', 'rejected'],
      rule: ['active', 'paused'],
      followup: ['open', 'waiting', 'escalated', 'closed'],
    }
    for (const kind of kinds) {
      const rec = store.dispatch({ op: 'create', record: { kind, title: kind, ...(kind === 'inbox' || kind === 'contact' ? {} : { projectId: p.id }) } }).record
      const allowed = expects[kind] ?? ['open', 'closed']
      assert.equal(rec.status, DEFAULT_STATUS[kind] ?? 'open', kind)
      for (const s of ['approved', 'done', 'archived', 'bogus']) {
        if (allowed.includes(s)) continue
        assert.throws(() => store.dispatch({ op: 'update', id: rec.id, record: { status: s } }), (err) => {
          assert.ok(isProjectStoreError(err), `expected store error, got ${err}`)
          assert.ok(['VALIDATION', 'INVALID_STATUS', 'APPROVAL_REQUIRED'].includes(err.code), `${kind} -> ${s}: unexpected code ${err.code}`)
          return true
        })
      }
    }
  })
})

test('input validation rejects malformed records and unknown fields', () => {
  withStore((store) => {
    expectCode(() => store.dispatch({ op: 'nope' }), 'VALIDATION')
    expectCode(() => store.dispatch(null), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'nope', title: 'x' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: '   ' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', id: 'forced' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', version: 1 } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', surprise: 1 } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', meta: [1] } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', due: 'tomorrow' } }), 'VALIDATION')
    // calendar/clock semantics, not just shape
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2026-02-29', '2026-12-30T25:00:00Z', '2026-12-30T10:61:00Z', '2026-12-30T10:00:60Z', '2026-12-30T10:00:00', '2026-12-30T10:00:00+25:00', '2026-12-30T10:00:00+08:99', '2026/12/30', '12-30-2026']) {
      expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', due: bad } }), 'VALIDATION')
    }
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', due: 20261230 } }), 'VALIDATION')
    const leap = store.dispatch({ op: 'create', record: { kind: 'project', title: 'y', due: '2028-02-29' } }).record
    assert.equal(leap.due, '2028-02-29')
    const withTz = store.dispatch({ op: 'create', record: { kind: 'project', title: 'z', due: '2026-12-30T10:00:00+08:00' } }).record
    assert.equal(withTz.due, '2026-12-30T02:00:00.000Z')
    const utc = store.dispatch({ op: 'create', record: { kind: 'project', title: 'w', due: '2026-12-30T10:00:00Z' } }).record
    assert.equal(utc.due, '2026-12-30T10:00:00.000Z')
    const space = store.dispatch({ op: 'create', record: { kind: 'project', title: 's', due: '2026-12-30 10:00:00+0800' } }).record
    assert.equal(space.due, '2026-12-30T02:00:00.000Z')
    expectCode(() => store.dispatch({ op: 'update', id: leap.id, record: { due: '2026-02-30' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: leap.id, record: { due: '2026-12-30T24:00:00Z' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', dependsOn: 'a' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', dependsOn: ['a', 'a'] } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'contact', title: '张三', projectId: 'p1' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: '缺项目' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: 't', projectId: 'missing' } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', actor: 'x' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'snapshot', actor: ' ' }), 'VALIDATION')
    assert.equal(store.dispatch({ op: 'snapshot' }).records.length, 4) // the two date-valid projects created above

    const rec = project(store)
    const due = store.dispatch({ op: 'create', record: { kind: 'project', title: 'y', due: '2026-12-30', meta: { a: 1 } } }).record
    assert.equal(due.due, '2026-12-30')
    assert.deepEqual(due.meta, { a: 1 })
    const inbox = store.dispatch({ op: 'create', record: { kind: 'inbox', title: '整理' } }).record
    assert.equal('projectId' in inbox, false)
    assert.equal(inbox.status, 'open')
    void rec
  })
})

test('update is a partial merge with optimistic locking; status and approvals cannot bypass transition', () => {
  withStore((store) => {
    const p = project(store)
    const t = store.dispatch({ op: 'create', record: { kind: 'task', title: '勘察', projectId: p.id, due: '2026-12-30', meta: { priority: 'low', tags: ['a'] } } }).record
    const updated = store.dispatch({ op: 'update', id: t.id, version: 1, record: { title: '现场勘察', meta: { priority: 'high' } } }).record
    assert.equal(updated.version, 2)
    assert.equal(updated.title, '现场勘察')
    assert.equal(updated.due, '2026-12-30')
    assert.equal(updated.projectId, p.id)
    assert.deepEqual(updated.meta, { priority: 'high' }, 'meta is replaced, not merged')
    assert.equal(updated.createdAt, t.createdAt)
    assert.ok(updated.updatedAt >= t.updatedAt)

    assert.throws(() => store.dispatch({ op: 'update', id: t.id, version: 1, record: { title: '过期' } }), (err) => {
      assert.equal(err.code, 'VERSION_CONFLICT')
      assert.equal(err.version, 2)
      return true
    })
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: {} }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { id: 'other' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { createdAt: '2020-01-01' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { due: 'tomorrow' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { dependsOn: ['x'] } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { dependsOn: [t.id] } }), 'CYCLE')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { kind: 'matter' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: 'missing', record: { title: 'x' } }), 'NOT_FOUND')
    for (const s of ['doing', 'done', 'review']) {
      expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { status: s } }), 'VALIDATION')
    }
    // explicit null clears a nullable field
    const cleared = store.dispatch({ op: 'update', id: t.id, record: { due: null } }).record
    assert.equal('due' in cleared, false)
  })
})

test('decisions and changes need actor=user to approve/reject and are then locked', () => {
  withStore((store) => {
    const p = project(store)
    const d = store.dispatch({ op: 'create', record: { kind: 'decision', title: '分批验收', projectId: p.id } }).record
    const c = store.dispatch({ op: 'create', record: { kind: 'change', title: '改期', projectId: p.id } }).record
    expectCode(() => transition(store, d.id, 'approved'), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, d.id, 'approved', { actor: 'agent' }), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, d.id, 'rejected', { actor: 'bot' }), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, d.id, 'approved', { actor: 'user', version: 99 }), 'VERSION_CONFLICT')
    expectCode(() => store.dispatch({ op: 'update', id: d.id, record: { status: 'approved' } }), 'APPROVAL_REQUIRED')
    // agent may edit content while pending
    assert.equal(store.dispatch({ op: 'update', id: d.id, record: { detail: '需确认' } }).record.version, 2)
    // agent cannot force the decision field through another op
    expectCode(() => store.dispatch({ op: 'convert', id: d.id, kind: 'task', projectId: p.id }), 'VALIDATION')

    const approved = transition(store, d.id, 'approved', { actor: 'user', version: 2 })
    assert.equal(approved.status, 'approved')
    assert.equal(approved.version, 3)
    // approved/rejected content is locked for everyone, including the agent
    expectCode(() => store.dispatch({ op: 'update', id: d.id, record: { title: '偷偷改' } }), 'APPROVAL_REQUIRED')
    expectCode(() => store.dispatch({ op: 'update', id: d.id, record: { title: '偷偷改' }, actor: 'user' }), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, d.id, 'rejected', { actor: 'user' }), 'INVALID_TRANSITION')
    expectCode(() => transition(store, d.id, 'approved', { actor: 'user' }), 'INVALID_TRANSITION')

    expectCode(() => transition(store, c.id, 'rejected'), 'APPROVAL_REQUIRED')
    assert.equal(transition(store, c.id, 'rejected', { actor: 'user' }).status, 'rejected')
    expectCode(() => store.dispatch({ op: 'update', id: c.id, record: { detail: 'x' } }), 'APPROVAL_REQUIRED')
  })
})

test('task status flow is enforced through transition', () => {
  withStore((store) => {
    const p = project(store)
    const t = task(store, p.id, 'T')
    expectCode(() => transition(store, t.id, 'bogus'), 'INVALID_STATUS')
    expectCode(() => transition(store, t.id, 'todo'), 'INVALID_TRANSITION')
    expectCode(() => transition(store, t.id, 'review'), 'INVALID_TRANSITION')
    assert.equal(transition(store, t.id, 'doing').status, 'doing')
    assert.equal(transition(store, t.id, 'review').status, 'review')
    expectCode(() => transition(store, t.id, 'doing'), 'INVALID_TRANSITION')
    // acceptance is manual only: agents and bots cannot complete a review
    expectCode(() => transition(store, t.id, 'done'), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, t.id, 'done', { actor: 'agent' }), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, t.id, 'done', { actor: 'automation' }), 'APPROVAL_REQUIRED')
    expectCode(() => transition(store, t.id, 'done', { actor: 'bot' }), 'APPROVAL_REQUIRED')
    assert.equal(store.dispatch({ op: 'snapshot', kind: 'task' }).records[0].status, 'review')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { status: 'done' } }), 'VALIDATION')
    assert.equal(accept(store, t.id).status, 'done')
    // a human accept bumps the version and records the actor
    const tr = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === t.id).trace.at(-1)
    assert.equal(tr.actor, 'user')
    assert.equal(tr.from, 'review')
    assert.equal(tr.to, 'done')
    // reopening is only allowed from done back to todo
    expectCode(() => transition(store, t.id, 'doing'), 'INVALID_TRANSITION')
    expectCode(() => transition(store, t.id, 'review'), 'INVALID_TRANSITION')
    assert.equal(transition(store, t.id, 'todo').status, 'todo')
    expectCode(() => store.dispatch({ op: 'transition', id: t.id }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'transition', id: t.id, status: 1 }), 'VALIDATION')
  })
})

test('references are isolated to the same project and owners/members must be contacts', () => {
  withStore((store) => {
    const p1 = project(store, 'P1')
    const p2 = project(store, 'P2')
    const zhang = store.dispatch({ op: 'create', record: { kind: 'contact', title: '张三' } }).record
    const m1 = store.dispatch({ op: 'create', record: { kind: 'matter', title: 'M1', projectId: p1.id, ownerId: zhang.id, members: [zhang.id] } }).record
    const m2 = store.dispatch({ op: 'create', record: { kind: 'matter', title: 'M2', projectId: p2.id } }).record
    const t1 = task(store, p1.id, 'T1', { matterId: m1.id, ownerId: zhang.id })
    assert.equal(t1.matterId, m1.id)
    assert.equal(t1.ownerId, zhang.id)
    expectCode(() => task(store, p1.id, 'x', { ownerId: p2.id }), 'INVALID_REFERENCE')
    expectCode(() => task(store, p1.id, 'x', { ownerId: m2.id }), 'INVALID_REFERENCE')
    expectCode(() => task(store, p1.id, 'x', { matterId: m2.id }), 'CROSS_PROJECT')
    expectCode(() => task(store, p1.id, 'x', { matterId: t1.id }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'risk', title: 'x', projectId: p1.id, members: [p2.id] } }), 'INVALID_REFERENCE')
    const otherTask = task(store, p2.id, 'other')
    expectCode(() => task(store, p1.id, 'x', { dependsOn: [otherTask.id] }), 'CROSS_PROJECT')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'risk', title: 'x', projectId: p1.id, dependsOn: [t1.id] } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: 'x', projectId: p1.id, dependsOn: [t1.id], parentId: `${t1.id}-missing` } }), 'INVALID_REFERENCE')
  })
})

test('dependency cycles are rejected for chains and diamonds, and done requires predecessors', () => {
  withStore((store) => {
    const p = project(store)
    const a = task(store, p.id, 'A')
    const b = task(store, p.id, 'B', { dependsOn: [a.id] })
    const c = task(store, p.id, 'C', { dependsOn: [b.id] })
    const err = (() => { try { store.dispatch({ op: 'update', id: a.id, record: { dependsOn: [c.id] } }) } catch (e) { return e } })()
    assert.equal(err.code, 'CYCLE')
    assert.equal(err.cycleId, a.id)
    const d = task(store, p.id, 'D', { dependsOn: [a.id, b.id] })
    expectCode(() => store.dispatch({ op: 'update', id: b.id, record: { dependsOn: [d.id] } }), 'CYCLE')
    // diamond without a cycle is fine
    const e = task(store, p.id, 'E', { dependsOn: [a.id, d.id] })
    void e
    // acceptance requires every predecessor done (after the human-only check):
    // a task can sit in review while its predecessor is not done yet
    toReview(store, b.id)
    expectCode(() => accept(store, b.id), 'DEPENDENCY_NOT_DONE')
    toReview(store, d.id)
    expectCode(() => accept(store, d.id), 'DEPENDENCY_NOT_DONE')
    toReview(store, a.id)
    accept(store, a.id)
    assert.equal(accept(store, b.id).status, 'done')
    // d is already in review, so its acceptance is now allowed
    assert.equal(accept(store, d.id).status, 'done')
    const res = store.dispatch({ op: 'update', id: a.id, record: { dependsOn: [] } }).record
    assert.deepEqual(res.dependsOn, [], 'empty dependency list is cleared to []')
    // e depends on a and d, both accepted
    toReview(store, e.id)
    expectCode(() => transition(store, e.id, 'done'), 'APPROVAL_REQUIRED')
    assert.equal(accept(store, e.id).status, 'done')
  })
})

test('subtask hierarchy and self references are validated', () => {
  withStore((store) => {
    const p = project(store)
    const parent = task(store, p.id, 'parent')
    const child = task(store, p.id, 'child', { parentId: parent.id })
    assert.equal(child.parentId, parent.id)
    expectCode(() => task(store, p.id, 'x', { parentId: child.id + '-missing' }), 'INVALID_REFERENCE')
    expectCode(() => task(store, p.id, 'x', { parentId: p.id }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'risk', title: 'x', projectId: p.id, parentId: child.id } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'update', id: parent.id, record: { parentId: parent.id } }), 'CYCLE')
    // an id can never be its own parent
    expectCode(() => store.dispatch({ op: 'update', id: p.id, record: { parentId: p.id } }), 'CYCLE')
    // acceptance order: a parent cannot be accepted before its subtasks are accepted
    toReview(store, parent.id)
    expectCode(() => accept(store, parent.id), 'SUBTASKS_NOT_DONE')
    toReview(store, child.id)
    expectCode(() => accept(store, parent.id), 'SUBTASKS_NOT_DONE')
    expectCode(() => transition(store, parent.id, 'done'), 'APPROVAL_REQUIRED')
    assert.equal(accept(store, child.id).status, 'done')
    // acceptance order is hierarchical: an accepted child with a pending subtask blocks the parent
    assert.equal(transition(store, child.id, 'todo').status, 'todo')
    const grandchild = task(store, p.id, 'grandchild', { parentId: child.id })
    toReview(store, child.id)
    expectCode(() => accept(store, child.id), 'SUBTASKS_NOT_DONE')
    toReview(store, grandchild.id)
    accept(store, grandchild.id)
    assert.equal(accept(store, child.id).status, 'done')
    assert.equal(accept(store, parent.id).status, 'done')
    // reopening a child while its parent is accepted is not allowed
    expectCode(() => transition(store, child.id, 'todo'), 'INVALID_REFERENCE')
    expectCode(() => transition(store, child.id, 'doing'), 'INVALID_TRANSITION')
    // after reopening the parent, children can be reopened too
    assert.equal(transition(store, parent.id, 'todo').status, 'todo')
    assert.equal(transition(store, child.id, 'todo').status, 'todo')
    // a parent chain cycle is rejected: the grandchild cannot become the child's parent
    expectCode(() => store.dispatch({ op: 'update', id: child.id, record: { parentId: grandchild.id } }), 'CYCLE')
    assert.equal(task(store, p.id, 'x2', { parentId: grandchild.id }).parentId, grandchild.id)
    // a project row is the top of the hierarchy: top-level records cannot point at it as a parent
    const top = store.dispatch({ op: 'create', record: { kind: 'milestone', title: 'M', projectId: p.id } }).record
    assert.equal('parentId' in top, false)
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'milestone', title: 'M2', projectId: p.id, parentId: p.id } }), 'CROSS_PROJECT')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, record: { parentId: child.id } }), 'INVALID_REFERENCE')
    // the top-level project row cannot be reached as a parent, so no cycle through it is possible
    assert.equal(store.dispatch({ op: 'update', id: p.id, record: { parentId: null } }).record.version, 2)
    const p2 = project(store, 'P2')
    const other = task(store, p2.id, 'other parent')
    expectCode(() => store.dispatch({ op: 'update', id: child.id, record: { parentId: other.id } }), 'CROSS_PROJECT')
  })
})

test('matter closure is blocked until linked tasks and followups are closed', () => {
  withStore((store) => {
    const p = project(store)
    const m = store.dispatch({ op: 'create', record: { kind: 'matter', title: '首批设备发货', projectId: p.id } }).record
    const t = task(store, p.id, '确认发货', { matterId: m.id })
    const f = store.dispatch({ op: 'create', record: { kind: 'followup', title: '问供应商', projectId: p.id, matterId: m.id } }).record
    const independent = store.dispatch({ op: 'create', record: { kind: 'risk', title: '独立风险', projectId: p.id } }).record
    void independent
    expectCode(() => transition(store, m.id, 'closed'), 'MATTER_BLOCKED')
    toReview(store, t.id)
    accept(store, t.id)
    expectCode(() => transition(store, m.id, 'closed'), 'MATTER_BLOCKED')
    assert.equal(transition(store, f.id, 'waiting').status, 'waiting')
    expectCode(() => transition(store, m.id, 'closed'), 'MATTER_BLOCKED')
    transition(store, f.id, 'closed')
    assert.equal(transition(store, m.id, 'closed').status, 'closed')
    // closed matters are read-only until reopened
    expectCode(() => store.dispatch({ op: 'update', id: m.id, record: { title: 'x' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: m.id, record: { title: 'x' }, actor: 'user' }), 'VALIDATION')
    expectCode(() => task(store, p.id, 'late', { matterId: m.id }), 'INVALID_REFERENCE')
    // children of a closed matter cannot be reopened (the accepted task can only be reopened to todo)
    expectCode(() => transition(store, t.id, 'todo'), 'INVALID_REFERENCE')
    expectCode(() => transition(store, t.id, 'doing'), 'INVALID_TRANSITION')
    // reopening a closed followup is blocked by the closed matter; it cannot go to blocked statuses right now
    expectCode(() => transition(store, f.id, 'open'), 'INVALID_REFERENCE')
    // the matter reopens only while all linked tasks are done and followups closed
    assert.equal(transition(store, m.id, 'open').status, 'open')
    assert.equal(store.dispatch({ op: 'update', id: m.id, record: { title: 'y' } }).record.title, 'y')
    // reopening a closed task blocks closing the matter again
    assert.equal(transition(store, t.id, 'todo').status, 'todo')
    expectCode(() => transition(store, m.id, 'closed'), 'MATTER_BLOCKED')
  })
})

test('inbox converts to task or matter with a project, keeping id and bumping version', () => {
  withStore((store) => {
    const p = project(store)
    const i1 = store.dispatch({ op: 'create', record: { kind: 'inbox', title: '整理意见' } }).record
    expectCode(() => store.dispatch({ op: 'convert', id: i1.id, kind: 'task' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'convert', id: i1.id, kind: 'risk', projectId: p.id }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'convert', id: i1.id, kind: 'task', projectId: 'missing' }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'convert', id: i1.id, kind: 'task', projectId: p.id, version: 7 }), 'VERSION_CONFLICT')
    expectCode(() => store.dispatch({ op: 'convert', id: 'missing', kind: 'task', projectId: p.id }), 'NOT_FOUND')
    expectCode(() => store.dispatch({ op: 'convert', id: i1.id, kind: 'task', projectId: p.id, record: { id: 'x' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'transition', id: i1.id, status: 'closed' }), 'INVALID_TRANSITION')
    const t = store.dispatch({ op: 'convert', id: i1.id, kind: 'task', projectId: p.id, version: 1 }).record
    assert.equal(t.id, i1.id)
    assert.equal(t.kind, 'task')
    assert.equal(t.status, 'todo')
    assert.equal(t.projectId, p.id)
    assert.equal(t.version, 2)
    expectCode(() => store.dispatch({ op: 'convert', id: t.id, kind: 'matter', projectId: p.id }), 'VALIDATION')

    const i2 = store.dispatch({ op: 'create', record: { kind: 'inbox', title: '发货事项' } }).record
    const m = store.dispatch({ op: 'convert', id: i2.id, kind: 'matter', projectId: p.id, record: { title: '发货事项（正式）', detail: '来自收集箱' } }).record
    assert.equal(m.kind, 'matter')
    assert.equal(m.status, 'open')
    assert.equal(m.title, '发货事项（正式）')
    assert.equal(m.detail, '来自收集箱')
    assert.equal(m.version, 2)
    // conversion never leaks the inbox status or a stale project
    assert.equal('matterId' in m, false)
  })
})

test('requestId makes writes idempotent and rejects conflicting reuse', () => {
  const { dir, root } = tempRoot()
  try {
    const store = createProjectStore({ root })
    const p = store.dispatch({ op: 'create', requestId: 'r1', record: { kind: 'project', title: 'P' } }).record
    // identical retry replays the first result
    assert.deepEqual(store.dispatch({ op: 'create', requestId: 'r1', record: { kind: 'project', title: 'P' } }), { record: p })
    assert.equal(store.dispatch({ op: 'snapshot' }).records.length, 1)
    // same requestId, same op, different content -> conflict (content fingerprint)
    expectCode(() => store.dispatch({ op: 'create', requestId: 'r1', record: { kind: 'project', title: 'P again' } }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ op: 'create', requestId: 'r1', record: { kind: 'project', title: 'P', meta: { extra: 1 } } }), 'REQUEST_CONFLICT')
    assert.equal(store.dispatch({ op: 'snapshot' }).records.length, 1)

    const t = task(store, p.id, 'T')
    const t2 = store.dispatch({ op: 'create', requestId: 'r2', record: { kind: 'task', title: 'T2', projectId: p.id } }).record
    const moved = store.dispatch({ op: 'transition', requestId: 'r3', id: t2.id, version: 1, status: 'doing' })
    assert.equal(moved.record.version, 2)
    // replay after state advanced returns the original result and does not conflict
    assert.deepEqual(store.dispatch({ op: 'transition', requestId: 'r3', id: t2.id, version: 1, status: 'doing' }), moved)
    // same requestId, different op -> conflict
    expectCode(() => store.dispatch({ op: 'update', requestId: 'r3', id: t2.id, record: { title: 'x' } }), 'REQUEST_CONFLICT')
    // same requestId, same op, different content -> conflict
    expectCode(() => store.dispatch({ op: 'transition', requestId: 'r3', id: t2.id, version: 1, status: 'review' }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ op: 'transition', requestId: 'r3', id: t2.id, version: 2, status: 'doing' }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ op: 'transition', requestId: 'r3', id: t.id, version: 1, status: 'doing' }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ op: 'update', requestId: 'r2', id: t2.id, record: { title: 'x' } }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ op: 'create', requestId: 'r2', record: { kind: 'task', title: 'other', projectId: p.id } }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ op: 'create', requestId: '', record: { kind: 'project', title: 'x' } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'create', requestId: 7, record: { kind: 'project', title: 'x' } }), 'VALIDATION')
    // actor is not part of the payload fingerprint: a retry by the same retrying caller may vary it
    // a failed write does not burn the requestId
    expectCode(() => store.dispatch({ op: 'transition', requestId: 'r4', id: t2.id, status: 'doing' }), 'INVALID_TRANSITION')
    assert.equal(store.dispatch({ op: 'transition', requestId: 'r4', id: t2.id, status: 'review' }).record.status, 'review')
    // update replay: identical payload repeats the first result; changed payload conflicts
    const u1 = store.dispatch({ op: 'update', requestId: 'r5', id: t2.id, version: 3, record: { title: 'T2 renamed' } })
    assert.deepEqual(store.dispatch({ op: 'update', requestId: 'r5', id: t2.id, version: 3, record: { title: 'T2 renamed' } }), u1)
    expectCode(() => store.dispatch({ op: 'update', requestId: 'r5', id: t2.id, version: 3, record: { title: 'T2 other' } }), 'REQUEST_CONFLICT')
    // request log survives reopen
    store.close()
    const reopened = createProjectStore({ root })
    try {
      assert.deepEqual(reopened.dispatch({ op: 'create', requestId: 'r1', record: { kind: 'project', title: 'P' } }), { record: p })
      expectCode(() => reopened.dispatch({ op: 'create', requestId: 'r1', record: { kind: 'project', title: 'P2' } }), 'REQUEST_CONFLICT')
      // search replay: same requestId + same query + same filters replays, even after data changed
      assert.deepEqual(reopened.dispatch({ op: 'search', requestId: 's1', query: 't2' }).records.map(r => r.id), [t2.id])
      reopened.dispatch({ op: 'create', requestId: 'r6', record: { kind: 'task', title: 't2 later', projectId: p.id } })
      assert.deepEqual(reopened.dispatch({ op: 'search', requestId: 's1', query: 't2' }).records.map(r => r.id), [t2.id])
      // same requestId, different query/filter -> conflict
      expectCode(() => reopened.dispatch({ op: 'search', requestId: 's1', query: 'later' }), 'REQUEST_CONFLICT')
      expectCode(() => reopened.dispatch({ op: 'snapshot', requestId: 's1' }), 'REQUEST_CONFLICT')
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('failed write rolls back atomically (record, trace and request log)', () => {
  withStore((store) => {
    const p = project(store)
    const m = store.dispatch({ op: 'create', record: { kind: 'matter', title: 'M', projectId: p.id } }).record
    const t = task(store, p.id, 'T', { matterId: m.id })
    const before = store.dispatch({ op: 'snapshot', trace: true })
    expectCode(() => store.dispatch({ op: 'transition', requestId: 'x', id: m.id, status: 'closed' }), 'MATTER_BLOCKED')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { title: 'bad', dependsOn: ['missing'] } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: 'bad', projectId: p.id, dependsOn: ['missing'] } }), 'INVALID_REFERENCE')
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }), before)
    // requestId was not consumed by the failed attempt
    const ok = store.dispatch({ op: 'transition', requestId: 'x', id: t.id, status: 'doing' })
    assert.equal(ok.record.status, 'doing')
    // the multi-row failure did not leave a partial record behind
    assert.equal(store.dispatch({ op: 'snapshot', kind: 'task' }).records.length, 1)
  })
})

test('dynamic trace records operations, dedupes refs and survives reopen', () => {
  const { dir, root } = tempRoot()
  let ids
  try {
    const store = createProjectStore({ root })
    const p = project(store)
    const c = store.dispatch({ op: 'create', record: { kind: 'contact', title: '张三' } }).record
    const m = store.dispatch({ op: 'create', record: { kind: 'matter', title: 'M', projectId: p.id, ownerId: c.id } }).record
    const t = task(store, p.id, 'T', { matterId: m.id })
    store.dispatch({ op: 'update', id: t.id, record: { projectId: p.id, ownerId: c.id, matterId: m.id } })
    store.dispatch({ op: 'update', id: t.id, record: { matterId: m.id } })
    transition(store, t.id, 'doing')
    store.close()
    ids = { p, c, m, t }

    const reopened = createProjectStore({ root })
    try {
      const snap = reopened.dispatch({ op: 'snapshot', trace: true })
      const rec = snap.records.find(r => r.id === ids.t.id)
      assert.deepEqual(rec.trace.map(e => e.op), ['create', 'update', 'update', 'transition'])
      // the first update carries the refs; identical repeats only list what is new (nothing)
      assert.deepEqual(rec.trace[1].refs, [ids.p.id, ids.c.id, ids.m.id])
      assert.deepEqual(rec.trace[1].newRefs, [ids.p.id, ids.c.id, ids.m.id])
      // the second update has the same refs: only new ones are listed, and there are none
      assert.deepEqual(rec.trace[2].refs, [ids.p.id, ids.c.id, ids.m.id])
      assert.equal(rec.trace[2].newRefs, undefined)
      assert.equal(rec.trace[3].from, 'todo')
      assert.equal(rec.trace[3].to, 'doing')
      assert.equal(rec.trace[0].actor, 'agent')
      assert.equal(rec.trace[0].to, 'todo')
      assert.ok(rec.trace[0].seq < rec.trace[1].seq && rec.trace[1].seq < rec.trace[3].seq)
      // a failed transition writes no trace at all
      const afterTrace = reopened.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === ids.t.id).trace.length
      // a no-op transition is rejected and writes no trace
      expectCode(() => transition(reopened, ids.t.id, 'doing'), 'INVALID_TRANSITION')
      assert.equal(reopened.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === ids.t.id).trace.length, afterTrace)
      // trace is only attached when asked
      assert.equal('trace' in reopened.dispatch({ op: 'snapshot' }).records.find(r => r.id === ids.t.id), false)
      // filtered snapshots
      assert.equal(reopened.dispatch({ op: 'snapshot', kind: 'task' }).records.every(r => r.kind === 'task'), true)
      // project-scoped snapshot includes the project row itself and its children
      assert.deepEqual(reopened.dispatch({ op: 'snapshot', projectId: ids.p.id }).records.map(r => r.id).sort(), [ids.p.id, ids.m.id, ids.t.id].sort())
      assert.deepEqual(reopened.dispatch({ op: 'snapshot', status: 'doing' }).records.map(r => r.id), [ids.t.id])
      assert.deepEqual(reopened.dispatch({ op: 'snapshot', projectId: '__none__' }).records.filter(r => r.kind === 'contact').map(r => r.id), [ids.c.id])
      const everything = reopened.dispatch({ op: 'snapshot', trace: true }).records
      const mTrace = everything.find(r => r.id === ids.m.id).trace
      assert.equal(mTrace.length, 1)
      assert.equal(mTrace[0].title, 'M')
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('closed matters block all child transitions until reopened; reopen requires children closed', () => {
  withStore((store) => {
    const p = project(store)
    const m = store.dispatch({ op: 'create', record: { kind: 'matter', title: 'M', projectId: p.id } }).record
    const t = task(store, p.id, 'T', { matterId: m.id })
    const r = store.dispatch({ op: 'create', record: { kind: 'risk', title: 'R', projectId: p.id, matterId: m.id, status: 'open' } }).record
    expectCode(() => transition(store, m.id, 'closed'), 'MATTER_BLOCKED')
    store.dispatch({ op: 'transition', id: r.id, status: 'closed' })
    toReview(store, t.id)
    accept(store, t.id)
    assert.equal(transition(store, m.id, 'closed').status, 'closed')
    // read-only while closed: no status change of any linked record
    expectCode(() => transition(store, r.id, 'open'), 'INVALID_REFERENCE')
    expectCode(() => transition(store, t.id, 'todo'), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'convert', id: t.id, kind: 'matter', projectId: p.id }), 'VALIDATION')
    // the matter itself can be reopened while children are closed
    assert.equal(transition(store, m.id, 'open').status, 'open')
    // children can move again after reopening
    assert.equal(transition(store, r.id, 'open').status, 'open')
    assert.equal(transition(store, t.id, 'todo').status, 'todo')
    // with an open child the matter cannot close or reopen
    expectCode(() => transition(store, m.id, 'closed'), 'MATTER_BLOCKED')
  })
})

test('search is case-insensitive, covers title/detail/kind/meta and supports filters', () => {
  withStore((store) => {
    const p = project(store, '长沙交付项目')
    const other = project(store, '其他')
    const t = store.dispatch({ op: 'create', record: { kind: 'task', title: 'Confirm Supplier Shipment', projectId: p.id, detail: '核实到货时间', meta: { source: '飞书群' } } }).record
    const r = store.dispatch({ op: 'create', record: { kind: 'risk', title: '芯片到货不确定', projectId: p.id } }).record
    store.dispatch({ op: 'create', record: { kind: 'risk', title: 'supplier risk', projectId: other.id } })
    expectCode(() => store.dispatch({ op: 'search' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'search', query: '' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'search', query: '   ' }), 'VALIDATION')
    const lower = store.dispatch({ op: 'search', query: 'supplier' }).records.map(x => x.id).sort()
    assert.deepEqual(store.dispatch({ op: 'search', query: 'Supplier' }).records.map(x => x.id).sort(), lower)
    assert.equal(lower.length, 2)
    assert.deepEqual(store.dispatch({ op: 'search', query: 'supplier', projectId: p.id }).records.map(x => x.id), [t.id])
    assert.deepEqual(store.dispatch({ op: 'search', query: '到货', kind: 'risk' }).records.map(x => x.id), [r.id])
    assert.deepEqual(store.dispatch({ op: 'search', query: '飞书群' }).records.map(x => x.id), [t.id])
    assert.deepEqual(store.dispatch({ op: 'search', query: '长沙' }).records.map(x => x.id), [p.id])
    assert.deepEqual(store.dispatch({ op: 'search', query: 'task' }).records.map(x => x.id), [t.id])
    assert.deepEqual(store.dispatch({ op: 'search', query: 'shipment', status: 'done' }).records, [])
  })
})

test('permanent deletion requires human confirmation of the current archived project and its scope', () => {
  withStore(store => {
    const p = project(store, '同名')
    const child = task(store, p.id, p.title)
    const request = { op: 'projectDelete', actor: 'user', id: p.id, version: 1, confirmTitle: p.title, expectedRecordCount: 1 }
    expectCode(() => store.dispatch(request), 'INVALID_STATUS')
    expectCode(() => store.dispatch({ ...request, id: child.id }), 'VALIDATION')
    const archived = transition(store, p.id, 'archived')
    expectCode(() => store.dispatch(request), 'VERSION_CONFLICT')
    request.version = archived.version
    const before = store.dispatch({ op: 'snapshot', trace: true })
    for (const actor of [undefined, 'agent', 'automation']) {
      expectCode(() => store.dispatch({ ...request, actor }), 'APPROVAL_REQUIRED')
    }
    for (const change of [{ version: null }, { confirmTitle: undefined }, { confirmTitle: '同名 ' }]) {
      expectCode(() => store.dispatch({ ...request, ...change }), 'VALIDATION')
    }
    expectCode(() => store.dispatch({ ...request, expectedRecordCount: 0 }), 'VERSION_CONFLICT')
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }), before)
  })
})

test('deleting one project purges its history and cached data without resurrecting it on retries', () => {
  withStore((store, root) => {
    const catalog = store.dispatch({ op: 'groupCreate', title: '测试组', groupsVersion: 1 })
    const keep = { op: 'create', requestId: 'other', record: { kind: 'project', title: '同名', groupId: catalog.groups[0].id } }
    const other = store.dispatch(keep)
    task(store, other.record.id, '保留')
    const contact = store.dispatch({ op: 'create', record: { kind: 'contact', title: '联系人' } }).record
    const before = store.dispatch({ op: 'snapshot', trace: true })
    const create = { op: 'create', requestId: 'project', record: { ...keep.record, members: [contact.id] } }
    const { id, title } = store.dispatch(create).record
    const child = { op: 'create', requestId: 'task', record: { kind: 'task', title: '待删除任务', projectId: id } }
    const parent = store.dispatch(child).record
    task(store, id, '子任务', { parentId: parent.id })
    for (const kind of ['report', 'rule', 'log']) store.dispatch({ op: 'create', record: { kind, title: kind, projectId: id } })
    const snapshot = { op: 'snapshot', trace: true, requestId: 'snapshot' }
    const search = { op: 'search', query: '待删除任务', requestId: 'search' }
    store.dispatch(snapshot)
    store.dispatch(search)
    const { version } = transition(store, id, 'archived')
    const request = { op: 'projectDelete', actor: 'user', requestId: 'delete', id, version, confirmTitle: title, expectedRecordCount: 5 }
    const receipt = store.dispatch(request)
    assert.deepEqual(receipt, { deletedProjectId: id, deletedRecordCount: 5 })
    assert.deepEqual(store.dispatch(request), receipt)
    expectCode(() => store.dispatch({ ...request, actor: 'agent' }), 'APPROVAL_REQUIRED')
    expectCode(() => store.dispatch({ ...request, id: other.record.id }), 'REQUEST_CONFLICT')
    for (const input of [create, child, snapshot, search]) expectCode(() => store.dispatch(input), 'REQUEST_CONFLICT')
    assert.deepEqual(store.dispatch(keep), other)
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }), before)
    const db = new DatabaseSync(join(root, 'project-store.sqlite'), { readOnly: true })
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM trace WHERE record_id NOT IN (SELECT id FROM records)').get().n, 0)
      assert.equal(db.prepare("SELECT count(*) AS n FROM request_log WHERE instr(result, '待删除任务')").get().n, 0)
    } finally { db.close() }
  })
})

test('deletion refuses to break links from surviving records', () => {
  withStore(store => {
    const p = project(store)
    const matter = store.dispatch({ op: 'create', record: { kind: 'matter', projectId: p.id, title: '事项' } }).record
    store.dispatch({ op: 'create', record: { kind: 'inbox', title: '保留', matterId: matter.id } })
    const { version } = transition(store, p.id, 'archived')
    const before = store.dispatch({ op: 'snapshot', trace: true })
    expectCode(() => store.dispatch({ op: 'projectDelete', actor: 'user', id: p.id, version, confirmTitle: p.title, expectedRecordCount: 1 }), 'INVALID_REFERENCE')
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }), before)
  })
})

test('archived projects reject child writes; reopening restores them', () => {
  withStore((store) => {
    const p = project(store)
    const t = task(store, p.id, 'T')
    const archived = transition(store, p.id, 'archived')
    assert.equal(archived.status, 'archived')
    expectCode(() => task(store, p.id, 'new'), 'PROJECT_ARCHIVED')
    expectCode(() => store.dispatch({ op: 'update', id: t.id, record: { title: 'x' } }), 'PROJECT_ARCHIVED')
    expectCode(() => transition(store, t.id, 'doing'), 'PROJECT_ARCHIVED')
    // the project itself can still be edited and reopened
    assert.equal(store.dispatch({ op: 'update', id: p.id, record: { title: 'P2' } }).record.title, 'P2')
    assert.equal(transition(store, p.id, 'active').status, 'active')
    assert.equal(transition(store, t.id, 'doing').status, 'doing')
    // project-scoped snapshot returns the project row and its children
    assert.deepEqual(store.dispatch({ op: 'snapshot', projectId: p.id }).records.map(r => r.id).sort(), [p.id, t.id].sort())
  })
})
