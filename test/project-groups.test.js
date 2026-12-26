import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Worker } from 'node:worker_threads'

import { createProjectStore, isProjectStoreError } from '../src/project-store.js'

function tempRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'project-groups-test-'))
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

const STORE_URL = new URL('../src/project-store.js', import.meta.url).href

function runWorker(source, workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, { eval: true, workerData })
    let message
    let error
    worker.on('message', (value) => { message = value })
    // Settle only once the thread has exited, so callers can safely clean up afterwards.
    worker.on('error', (err) => { error = error ?? err })
    worker.on('exit', (code) => {
      if (error) return reject(error)
      if (message?.error) return reject(new Error(message.error))
      if (code !== 0) return reject(new Error(`worker exited with code ${code}`))
      if (!message) return reject(new Error('worker returned no result'))
      resolve(message)
    })
  })
}

function createLegacyDatabase(root) {
  const now = '2026-01-02T03:04:05.000Z'
  const legacy = new DatabaseSync(join(root, 'project-store.sqlite'))
  try {
    legacy.exec(`
      CREATE TABLE records (
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
        project_id TEXT, owner_id TEXT, status TEXT NOT NULL, due TEXT, detail TEXT,
        matter_id TEXT, parent_id TEXT, depends_on TEXT, members TEXT, meta TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE trace (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, record_id TEXT NOT NULL, op TEXT NOT NULL,
        actor TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE request_log (
        request_id TEXT PRIMARY KEY, op TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL
      );
    `)
    const insert = legacy.prepare('INSERT INTO records (id, version, kind, title, project_id, owner_id, status, due, detail, matter_id, parent_id, depends_on, members, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    insert.run('legacy-project', 1, 'project', '旧项目', null, null, 'active', null, null, null, null, null, null, '{"legacy":true}', now, now)
    insert.run('legacy-task', 1, 'task', '旧任务', 'legacy-project', null, 'todo', null, null, null, null, null, null, null, now, now)
  } finally {
    legacy.close()
  }
}

const CONCURRENT_OPEN_SOURCE = `
  const { parentPort, workerData } = require('node:worker_threads')
  ;(async () => {
    const ctrl = new Int32Array(workerData.barrier)
    const { createProjectStore } = await import(workerData.storeUrl)
    Atomics.add(ctrl, 0, 1)
    Atomics.wait(ctrl, 1, 0)
    let store
    let output
    try {
      store = createProjectStore({ root: workerData.root })
      output = { snapshot: store.dispatch({ op: 'snapshot' }) }
    } catch (err) {
      output = { error: err && err.stack || String(err) }
    } finally {
      if (store) store.close()
    }
    parentPort.postMessage(output)
    parentPort.close()
  })()
`

const CONCURRENT_OPEN_TIMEOUT_MS = 10_000

async function openConcurrently(root, workers, options = {}) {
  const {
    barrier = new SharedArrayBuffer(16),
    source = CONCURRENT_OPEN_SOURCE,
    timeoutMs = CONCURRENT_OPEN_TIMEOUT_MS,
    workerData = {},
  } = options
  const ctrl = new Int32Array(barrier)
  const completions = Array.from({ length: workers }, () => runWorker(source, {
    storeUrl: STORE_URL, root, barrier, ...workerData,
  }))
  // Observe every rejection up front so no worker failure becomes unhandled.
  const settled = completions.map(completion => completion.then(
    value => ({ value }),
    error => ({ error }),
  ))
  let failed = false
  for (const outcome of settled) outcome.then(({ error }) => { if (error) failed = true })
  const deadline = Date.now() + timeoutMs
  while (Atomics.load(ctrl, 0) < workers && !failed && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const timedOut = !failed && Atomics.load(ctrl, 0) < workers
  // Always release the barrier, even when a worker failed or timed out, so every waiter can end.
  Atomics.store(ctrl, 1, 1)
  Atomics.notify(ctrl, 1)
  // Wait for every created worker to exit before resolving or throwing.
  const outcomes = await Promise.all(settled)
  const failure = outcomes.find(outcome => outcome.error)?.error
  if (failure) throw failure
  if (timedOut) throw new Error(`openConcurrently timed out after ${timeoutMs}ms`)
  return outcomes.map(outcome => outcome.value)
}

test('empty directory exposes an empty group catalog at version 1', () => {
  withStore((store) => {
    assert.deepEqual(store.dispatch({ op: 'snapshot' }), { records: [], groups: [], groupsVersion: 1 })
    assert.deepEqual(store.dispatch({ op: 'search', query: 'anything' }), { records: [], groups: [], groupsVersion: 1 })
  })
})

test('groups can be created, renamed, reordered and deleted', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    assert.equal(created.groupsVersion, 2)
    assert.equal(created.groups.length, 1)
    assert.match(created.groups[0].id, /^[0-9a-f-]{36}$/)
    assert.deepEqual(Object.keys(created.groups[0]).sort(), ['id', 'title'])

    const second = store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: '内部' })
    assert.equal(second.groupsVersion, 3)
    const [first, other] = second.groups
    assert.deepEqual(second.groups.map(g => g.title), ['客户', '内部'])

    const renamed = store.dispatch({ op: 'groupRename', groupsVersion: 3, id: other.id, title: '团队' })
    assert.equal(renamed.groupsVersion, 4)
    assert.deepEqual(renamed.groups, [{ id: first.id, title: '客户' }, { id: other.id, title: '团队' }])

    const reordered = store.dispatch({ op: 'groupReorder', groupsVersion: 4, groupIds: [other.id, first.id] })
    assert.equal(reordered.groupsVersion, 5)
    assert.deepEqual(reordered.groups.map(g => g.id), [other.id, first.id])

    const deleted = store.dispatch({ op: 'groupDelete', groupsVersion: 5, id: other.id, expectedProjectIds: [] })
    assert.equal(deleted.groupsVersion, 6)
    assert.deepEqual(deleted.groups, [{ id: first.id, title: '客户' }])

    const cleared = store.dispatch({ op: 'groupDelete', groupsVersion: 6, id: first.id, expectedProjectIds: [] })
    assert.deepEqual(cleared, { groups: [], groupsVersion: 7 })
    assert.deepEqual(store.dispatch({ op: 'snapshot' }), { records: [], groups: [], groupsVersion: 7 })
  })
})

test('group writes require the current version and reject duplicate titles', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const first = created.groups[0]
    for (const groupsVersion of [undefined, null, 0, -1, 1.5, '2']) {
      expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion, title: '无效' }), 'VALIDATION')
    }
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '过期' }), 'VERSION_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: '   ' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: 42 }), 'VALIDATION')
    for (const title of ['跨\u0000组', '跨\n组', '组'.repeat(81)]) {
      expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title }), 'VALIDATION')
    }
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: '未分组' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: ' Ungrouped ' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: '客户' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: ' 客户 ' }), 'GROUP_TITLE_CONFLICT')

    const second = store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: '内部' })
    const other = second.groups.find(g => g.id !== first.id)
    expectCode(() => store.dispatch({ op: 'groupRename', groupsVersion: 3, id: other.id, title: '客户' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupRename', groupsVersion: 3, id: other.id, title: '未分组' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupRename', groupsVersion: 3, id: other.id, title: '' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'groupRename', groupsVersion: 3, id: 'missing', title: '新名' }), 'NOT_FOUND')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: 3, id: 'missing', expectedProjectIds: [] }), 'NOT_FOUND')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: 3, id: other.id }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'groupRename', groupsVersion: 2, id: other.id, title: '新名' }), 'VERSION_CONFLICT')

    const renamed = store.dispatch({ op: 'groupRename', groupsVersion: 3, id: other.id, title: '内部' })
    assert.equal(renamed.groupsVersion, 4)
    assert.deepEqual(renamed.groups, second.groups)
    assert.deepEqual(store.dispatch({ op: 'snapshot' }), {
      records: [],
      groups: second.groups,
      groupsVersion: 4,
    })
  })
})

test('group reorder requires the complete unique set of existing groups', () => {
  withStore((store) => {
    const first = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '甲' })
    const second = store.dispatch({ op: 'groupCreate', groupsVersion: first.groupsVersion, title: '乙' })
    const [a, b] = second.groups
    for (const groupIds of [undefined, null, 'not-an-array', {}, [a.id, a.id], [a.id], [], [a.id, 'missing'], [a.id, b.id, 'missing']]) {
      expectCode(() => store.dispatch({ op: 'groupReorder', groupsVersion: second.groupsVersion, groupIds }), groupIds?.includes?.('missing') ? 'INVALID_REFERENCE' : 'VALIDATION')
    }
    const unchanged = store.dispatch({ op: 'snapshot' })
    assert.deepEqual(unchanged.groups, second.groups)
    assert.equal(unchanged.groupsVersion, 3)

    const reordered = store.dispatch({ op: 'groupReorder', groupsVersion: 3, groupIds: [b.id, a.id] })
    assert.equal(reordered.groupsVersion, 4)
    assert.deepEqual(reordered.groups, [b, a])
    assert.deepEqual(store.dispatch({ op: 'snapshot' }).groups, [b, a])
  })
})

test('projects carry a top-level groupId and move between groups and ungrouped', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const next = store.dispatch({ op: 'groupCreate', groupsVersion: created.groupsVersion, title: '内部' })
    const [g1, g2] = next.groups
    const initial = store.dispatch({ op: 'create', record: { kind: 'project', title: '未归类' } }).record
    assert.equal(initial.groupId, '')
    const p = store.dispatch({ op: 'create', record: { kind: 'project', title: '交付', groupId: g1.id } }).record
    assert.equal(p.groupId, g1.id)
    const task = store.dispatch({ op: 'create', record: { kind: 'task', title: '拜访', projectId: p.id } }).record
    assert.equal('groupId' in task, false)

    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: 'x', groupId: 'missing' } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'task', title: 'x', projectId: p.id, groupId: g1.id } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: 1, record: { groupId: 42 } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: 1, record: { groupId: 'missing' } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'update', id: task.id, version: 1, record: { groupId: g1.id } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: task.id, record: { groupId: '' } }), 'VALIDATION')

    // Moving a project requires both a groupId and the project's current version.
    expectCode(() => store.dispatch({ op: 'update', id: p.id, record: { groupId: g2.id } }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: null, record: { groupId: g2.id } }), 'VALIDATION')
    const moved = store.dispatch({ op: 'update', id: p.id, version: 1, record: { groupId: g2.id } }).record
    assert.equal(moved.version, 2)
    assert.equal(moved.groupId, g2.id)
    assert.equal(moved.title, '交付')
    assert.equal(moved.createdAt, p.createdAt)
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: 1, record: { groupId: g1.id } }), 'VERSION_CONFLICT')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: 2, record: {} }), 'VALIDATION')

    const ungrouped = store.dispatch({ op: 'update', id: p.id, version: 2, record: { groupId: '' } }).record
    assert.equal(ungrouped.version, 3)
    assert.equal(ungrouped.groupId, '')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, record: { groupId: g1.id } }), 'VALIDATION')
    const back = store.dispatch({ op: 'update', id: p.id, version: 3, record: { groupId: g1.id } }).record
    assert.equal(back.version, 4)
    assert.equal(back.groupId, g1.id)

    // Older clients that update a project without touching groupId keep working without version.
    const legacyUpdate = store.dispatch({ op: 'update', id: initial.id, record: { title: '未归类（新）' } }).record
    assert.equal(legacyUpdate.version, 2)
    assert.equal(legacyUpdate.groupId, '')
    const snap = store.dispatch({ op: 'snapshot' })
    const projects = snap.records.filter(r => r.kind === 'project')
    assert.equal(projects.every(r => typeof r.groupId === 'string'), true)
    assert.equal('groupId' in snap.records.find(r => r.id === task.id), false)
  })
})

test('deleting a group returns every project, including archived ones, to ungrouped', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const next = store.dispatch({ op: 'groupCreate', groupsVersion: created.groupsVersion, title: '内部' })
    const [g1, g2] = next.groups
    const p = store.dispatch({ op: 'create', record: { kind: 'project', title: '进行中', groupId: g1.id } }).record
    const archived = store.dispatch({ op: 'create', record: { kind: 'project', title: '已归档', groupId: g1.id } }).record
    const archivedRecord = store.dispatch({ op: 'transition', id: archived.id, version: 1, status: 'archived' }).record
    const other = store.dispatch({ op: 'create', record: { kind: 'project', title: '其他组', groupId: g2.id } }).record
    const task = store.dispatch({
      op: 'create',
      record: { kind: 'task', title: '交付子任务', projectId: p.id, meta: { priority: 'high' }, detail: '不改动' },
    }).record

    // The snapshot is compared as a set, so order does not matter; archived projects are members too.
    const deleted = store.dispatch({
      op: 'groupDelete', groupsVersion: next.groupsVersion, id: g1.id,
      expectedProjectIds: [archived.id, p.id],
    })
    assert.deepEqual(deleted.groups, [g2])
    assert.equal(deleted.groupsVersion, next.groupsVersion + 1)
    assert.deepEqual(
      deleted.movedProjects.slice().sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: p.id, version: p.version + 1, groupId: '' },
        { id: archived.id, version: archivedRecord.version + 1, groupId: '' },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    )
    assert.equal(deleted.movedProjects.every(m => Object.keys(m).sort().join(',') === 'groupId,id,version'), true)
    const snap = store.dispatch({ op: 'snapshot' })
    const byId = id => snap.records.find(r => r.id === id)
    const pAfter = byId(p.id)
    const archivedAfter = byId(archived.id)
    const otherAfter = byId(other.id)
    const taskAfter = byId(task.id)
    assert.equal(pAfter.groupId, '')
    assert.equal(archivedAfter.groupId, '')
    assert.equal(archivedAfter.status, 'archived')
    assert.equal(otherAfter.groupId, g2.id)
    assert.deepEqual(taskAfter, task)
    assert.equal(pAfter.title, p.title)
    assert.equal(pAfter.version, p.version + 1)
    assert.equal(archivedAfter.version, archivedRecord.version + 1)
    assert.equal(otherAfter.version, other.version)
    assert.equal(pAfter.updatedAt, p.updatedAt)
    assert.equal(archivedAfter.updatedAt, archivedRecord.updatedAt)
    assert.deepEqual(archivedAfter.meta, archivedRecord.meta)
    const traced = store.dispatch({ op: 'snapshot', trace: true })
    const pTrace = traced.records.find(r => r.id === p.id).trace.at(-1)
    assert.deepEqual(pTrace.fields, ['groupId'])
    assert.equal(pTrace.op, 'update')
    assert.equal(pTrace.fromGroupId, g1.id)
    assert.equal(pTrace.toGroupId, '')
    assert.equal(pTrace.fromGroupTitle, '客户')
    assert.equal(pTrace.toGroupTitle, '未分组')
    assert.ok(pTrace.at >= p.updatedAt)
    const archivedTrace = traced.records.find(r => r.id === archived.id).trace.at(-1)
    assert.equal(archivedTrace.op, 'update')
    assert.equal(archivedTrace.fromGroupId, g1.id)
    assert.equal(archivedTrace.toGroupId, '')
    assert.equal(archivedTrace.fromGroupTitle, '客户')
    assert.equal(archivedTrace.toGroupTitle, '未分组')

    expectCode(() => store.dispatch({ op: 'create', record: { kind: 'project', title: '残留', groupId: g1.id } }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: p.version, record: { groupId: g2.id } }), 'VERSION_CONFLICT')
    const recreated = store.dispatch({ op: 'groupCreate', groupsVersion: deleted.groupsVersion, title: '客户' })
    assert.notEqual(recreated.groups.find(g => g.title === '客户').id, g1.id)
    assert.equal(store.dispatch({ op: 'snapshot' }).records.find(r => r.id === p.id).groupId, '')
  })
})

test('group writes are idempotent by requestId and fingerprints survive reopen', () => {
  withStore((store, root) => {
    const createInput = { op: 'groupCreate', requestId: 'g-create-1', groupsVersion: 1, title: '客户' }
    const first = store.dispatch(createInput)
    assert.deepEqual(store.dispatch(createInput), first)
    expectCode(() => store.dispatch({ ...createInput, title: '内部' }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ ...createInput, groupsVersion: 2 }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ ...createInput, op: 'groupRename', id: first.groups[0].id }), 'REQUEST_CONFLICT')
    const second = store.dispatch({ op: 'groupCreate', groupsVersion: 2, title: '内部' })
    // A retry replays its original response even after later group writes.
    assert.deepEqual(store.dispatch(createInput), first)
    const [g1, g2] = second.groups

    const renameInput = { op: 'groupRename', requestId: 'g-rename-1', groupsVersion: second.groupsVersion, id: g2.id, title: '团队' }
    const renamed = store.dispatch(renameInput)
    assert.deepEqual(store.dispatch(renameInput), renamed)
    expectCode(() => store.dispatch({ ...renameInput, title: '其他名字' }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ ...renameInput, id: g1.id }), 'REQUEST_CONFLICT')

    const reorderInput = { op: 'groupReorder', requestId: 'g-reorder-1', groupsVersion: renamed.groupsVersion, groupIds: [g2.id, g1.id] }
    const reordered = store.dispatch(reorderInput)
    assert.deepEqual(store.dispatch(reorderInput), reordered)
    expectCode(() => store.dispatch({ ...reorderInput, groupIds: [g1.id, g2.id] }), 'REQUEST_CONFLICT')

    const deleteInput = {
      op: 'groupDelete', requestId: 'g-delete-1', groupsVersion: reordered.groupsVersion, id: g2.id,
      expectedProjectIds: [],
    }
    const deleted = store.dispatch(deleteInput)
    assert.equal(deleted.groupsVersion, reordered.groupsVersion + 1)
    assert.deepEqual(deleted.groups, [{ id: g1.id, title: '客户' }])
    expectCode(() => store.dispatch({ ...deleteInput, id: g1.id }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ ...deleteInput, expectedProjectIds: [g1.id] }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ ...deleteInput, targetGroupId: g1.id }), 'REQUEST_CONFLICT')
    expectCode(() => store.dispatch({ ...deleteInput, newGroupTitle: '新组' }), 'REQUEST_CONFLICT')
    store.dispatch({ op: 'groupCreate', groupsVersion: deleted.groupsVersion, title: '后来' })
    assert.deepEqual(store.dispatch(deleteInput), deleted)

    expectCode(() => store.dispatch({ op: 'groupCreate', requestId: 'g-retry', groupsVersion: 0, title: '重试' }), 'VALIDATION')
    const retried = store.dispatch({ op: 'groupCreate', requestId: 'g-retry', groupsVersion: deleted.groupsVersion + 1, title: '重试' })
    assert.equal(retried.groups.length, 3)

    store.close()
    const reopened = createProjectStore({ root })
    try {
      assert.deepEqual(reopened.dispatch(createInput), first)
      assert.deepEqual(reopened.dispatch(renameInput), renamed)
      assert.deepEqual(reopened.dispatch(reorderInput), reordered)
      assert.deepEqual(reopened.dispatch(deleteInput), deleted)
      assert.deepEqual(reopened.dispatch({ op: 'snapshot' }).groups, retried.groups)
    } finally {
      reopened.close()
    }
  })
})

test('opening a legacy database adds groups and groupId without losing existing records', () => {
  const { dir, root } = tempRoot()
  const now = '2026-01-02T03:04:05.000Z'
  try {
    const legacy = new DatabaseSync(join(root, 'project-store.sqlite'))
    legacy.exec(`
      CREATE TABLE records (
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
        project_id TEXT, owner_id TEXT, status TEXT NOT NULL, due TEXT, detail TEXT,
        matter_id TEXT, parent_id TEXT, depends_on TEXT, members TEXT, meta TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE trace (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, record_id TEXT NOT NULL, op TEXT NOT NULL,
        actor TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE request_log (
        request_id TEXT PRIMARY KEY, op TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL
      );
    `)
    const insert = legacy.prepare('INSERT INTO records (id, version, kind, title, project_id, owner_id, status, due, detail, matter_id, parent_id, depends_on, members, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    insert.run('legacy-project', 1, 'project', '旧项目', null, null, 'active', null, null, null, null, null, null, '{"legacy":true}', now, now)
    insert.run('legacy-task', 1, 'task', '旧任务', 'legacy-project', null, 'todo', null, null, null, null, null, null, null, now, now)
    legacy.prepare('INSERT INTO trace (record_id, op, actor, at, data) VALUES (?, ?, ?, ?, ?)').run('legacy-task', 'create', 'agent', now, '{"to":"todo","title":"旧任务","kind":"task"}')
    legacy.close()

    const store = createProjectStore({ root })
    try {
      const initial = store.dispatch({ op: 'snapshot', trace: true })
      assert.deepEqual(initial.groups, [])
      assert.equal(initial.groupsVersion, 1)
      assert.equal(initial.records.length, 2)
      const project = initial.records.find(r => r.id === 'legacy-project')
      const task = initial.records.find(r => r.id === 'legacy-task')
      assert.equal(project.groupId, '')
      assert.deepEqual(project.meta, { legacy: true })
      assert.equal(project.version, 1)
      assert.equal(task.projectId, 'legacy-project')
      assert.equal(task.trace.length, 1)

      const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '迁移后分组' })
      assert.equal(created.groupsVersion, 2)
      const moved = store.dispatch({
        op: 'update', id: project.id, version: project.version,
        record: { groupId: created.groups[0].id },
      }).record
      assert.equal(moved.groupId, created.groups[0].id)
      assert.equal(moved.version, 2)
      assert.equal(moved.meta.legacy, true)
      assert.equal(store.dispatch({ op: 'snapshot' }).records.find(r => r.id === task.id).projectId, project.id)
    } finally {
      store.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot and search stay idempotent by requestId alongside the group catalog', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const project = store.dispatch({
      op: 'create',
      record: { kind: 'project', title: '交付项目', groupId: created.groups[0].id },
    }).record
    const snapshotInput = { op: 'snapshot', requestId: 'read-snapshot-1' }
    const snapshot = store.dispatch(snapshotInput)
    assert.deepEqual(snapshot.groups, created.groups)
    assert.equal(snapshot.groupsVersion, created.groupsVersion)
    assert.equal(snapshot.records.find(r => r.id === project.id).groupId, created.groups[0].id)
    assert.deepEqual(store.dispatch(snapshotInput), snapshot)
    expectCode(() => store.dispatch({ op: 'search', requestId: 'read-snapshot-1', query: '交付' }), 'REQUEST_CONFLICT')

    const searchInput = { op: 'search', requestId: 'read-search-1', query: '交付' }
    const found = store.dispatch(searchInput)
    assert.deepEqual(found.groups, created.groups)
    assert.equal(found.groupsVersion, created.groupsVersion)
    assert.deepEqual(found.records.map(r => r.id), [project.id])

    // Later writes do not change a replayed read result.
    store.dispatch({ op: 'groupRename', groupsVersion: 2, id: created.groups[0].id, title: '重要客户' })
    assert.deepEqual(store.dispatch(snapshotInput), snapshot)
    assert.deepEqual(store.dispatch(searchInput), found)
  })
})

test('concurrent group writes never expose a torn snapshot to another connection', async () => {
  const { dir, root } = tempRoot()
  const store = createProjectStore({ root })
  try {
    const project = store.dispatch({ op: 'create', record: { kind: 'project', title: '并发项目' } }).record
    const loops = 80
    const source = `
      const { parentPort, workerData } = require('node:worker_threads')
      ;(async () => {
        const { createProjectStore } = await import(workerData.storeUrl)
        let store
        let output
        try {
          store = createProjectStore({ root: workerData.root })
          let groupsVersion = 1
          let projectVersion = 1
          for (let i = 0; i < workerData.loops; i++) {
            const title = '并发-' + i
            const created = store.dispatch({ op: 'groupCreate', groupsVersion, title })
            const groupId = created.groups.find(g => g.title === title).id
            groupsVersion = created.groupsVersion
            const moved = store.dispatch({
              op: 'update', id: workerData.projectId, version: projectVersion, record: { groupId },
            }).record
            projectVersion = moved.version
            const deleted = store.dispatch({
              op: 'groupDelete', groupsVersion, id: groupId, expectedProjectIds: [workerData.projectId],
            })
            groupsVersion = deleted.groupsVersion
            projectVersion += 1
          }
          output = { groupsVersion, projectVersion }
        } catch (err) {
          output = { error: err && err.stack || String(err) }
        } finally {
          if (store) store.close()
        }
        parentPort.postMessage(output)
        parentPort.close()
      })()
    `
    const completion = runWorker(source, { storeUrl: STORE_URL, root, projectId: project.id, loops })
    let outcome = null
    let failure = null
    completion.then((value) => { outcome = value }, (err) => { failure = err })
    let reads = 0
    while (!outcome && !failure) {
      const snap = store.dispatch({ op: 'snapshot' })
      assert.ok(Number.isInteger(snap.groupsVersion) && snap.groupsVersion >= 1)
      const groupIds = new Set(snap.groups.map(g => g.id))
      assert.equal(groupIds.size, snap.groups.length)
      for (const record of snap.records) {
        if (record.kind === 'project' && record.groupId) {
          assert.ok(groupIds.has(record.groupId), `torn snapshot: project ${record.id} references missing group ${record.groupId}`)
        }
      }
      reads++
      if (reads % 8 === 0) await new Promise(resolve => setImmediate(resolve))
    }
    if (failure) throw failure
    assert.deepEqual(outcome, { groupsVersion: 1 + loops * 2, projectVersion: 1 + loops * 2 })

    const final = store.dispatch({ op: 'snapshot' })
    assert.deepEqual(final.groups, [])
    assert.equal(final.groupsVersion, 1 + loops * 2)
    assert.equal(final.records.find(r => r.id === project.id).groupId, '')
    assert.equal(final.records.find(r => r.id === project.id).version, 1 + loops * 2)
    assert.ok(reads > 0)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('simultaneous identical requestIds on two connections create one group', async () => {
  const { dir, root } = tempRoot()
  const store = createProjectStore({ root })
  try {
    const source = `
      const { parentPort, workerData } = require('node:worker_threads')
      ;(async () => {
        const { createProjectStore } = await import(workerData.storeUrl)
        let store
        let output
        try {
          store = createProjectStore({ root: workerData.root })
          output = {
            result: store.dispatch({
              op: 'groupCreate', requestId: 'same-concurrent-group',
              groupsVersion: 1, title: '并发同名',
            }),
          }
        } catch (err) {
          output = { error: err && err.stack || String(err) }
        } finally {
          if (store) store.close()
        }
        parentPort.postMessage(output)
        parentPort.close()
      })()
    `
    const [left, right] = await Promise.all([
      runWorker(source, { storeUrl: STORE_URL, root }),
      runWorker(source, { storeUrl: STORE_URL, root }),
    ])
    assert.deepEqual(left.result, right.result)
    assert.equal(left.result.groups.length, 1)
    assert.equal(left.result.groupsVersion, 2)
    const snap = store.dispatch({ op: 'snapshot' })
    assert.deepEqual(snap.groups, left.result.groups)
    assert.equal(snap.groupsVersion, 2)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('groupDelete requires the exact expectedProjectIds snapshot, including archived projects', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const next = store.dispatch({ op: 'groupCreate', groupsVersion: created.groupsVersion, title: '内部' })
    const [g1, g2] = next.groups
    const p1 = store.dispatch({ op: 'create', record: { kind: 'project', title: '甲', groupId: g1.id, meta: { keep: 1 } } }).record
    const p2 = store.dispatch({ op: 'create', record: { kind: 'project', title: '乙', groupId: g1.id } }).record
    const archived = store.dispatch({ op: 'create', record: { kind: 'project', title: '丙', groupId: g1.id } }).record
    const archivedRecord = store.dispatch({ op: 'transition', id: archived.id, version: 1, status: 'archived' }).record
    const other = store.dispatch({ op: 'create', record: { kind: 'project', title: '丁', groupId: g2.id } }).record
    const before = store.dispatch({ op: 'snapshot', trace: true })

    for (const expectedProjectIds of [undefined, null, 'not-an-array', {}, [p1.id, p1.id], [p1.id, 42]]) {
      expectCode(() => store.dispatch({
        op: 'groupDelete', groupsVersion: next.groupsVersion, id: g1.id, expectedProjectIds,
      }), 'VALIDATION')
    }
    for (const expectedProjectIds of [
      [],
      [p1.id, p2.id],
      [p1.id, p2.id, archived.id, other.id],
      [p1.id, p2.id, archived.id, 'missing'],
    ]) {
      assert.throws(() => store.dispatch({
        op: 'groupDelete', groupsVersion: next.groupsVersion, id: g1.id, expectedProjectIds,
      }), (err) => {
        assert.ok(isProjectStoreError(err))
        assert.equal(err.code, 'VERSION_CONFLICT')
        assert.match(err.message, /分组成员已变化/)
        return true
      })
    }
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }), before)

    // A failed attempt does not consume its requestId.
    expectCode(() => store.dispatch({
      op: 'groupDelete', requestId: 'gd-retry', groupsVersion: next.groupsVersion, id: g1.id,
      expectedProjectIds: [p1.id, p2.id],
    }), 'VERSION_CONFLICT')
    const deleted = store.dispatch({
      op: 'groupDelete', requestId: 'gd-retry', groupsVersion: next.groupsVersion, id: g1.id,
      expectedProjectIds: [archived.id, p2.id, p1.id],
    })
    assert.deepEqual(deleted.groups, [g2])
    assert.equal(deleted.groupsVersion, next.groupsVersion + 1)
    const snap = store.dispatch({ op: 'snapshot' })
    for (const id of [p1.id, p2.id, archived.id]) {
      const rec = snap.records.find(r => r.id === id)
      assert.equal(rec.groupId, '')
      assert.equal(rec.version, (id === archived.id ? archivedRecord.version : 1) + 1)
    }
    assert.equal(snap.records.find(r => r.id === p1.id).updatedAt, p1.updatedAt)
    assert.deepEqual(snap.records.find(r => r.id === p1.id).meta, { keep: 1 })
    assert.equal(snap.records.find(r => r.id === archived.id).status, 'archived')
    assert.equal(snap.records.find(r => r.id === other.id).version, other.version)
  })
})

test('groupDelete moves projects to a target group or a newly created group in one transaction', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const second = store.dispatch({ op: 'groupCreate', groupsVersion: created.groupsVersion, title: '内部' })
    const [g1, g2] = second.groups
    const p1 = store.dispatch({ op: 'create', record: { kind: 'project', title: '甲', groupId: g1.id, meta: { keep: true } } }).record
    const p2 = store.dispatch({ op: 'create', record: { kind: 'project', title: '乙', groupId: g1.id } }).record
    const archived = store.dispatch({ op: 'create', record: { kind: 'project', title: '丙', groupId: g1.id } }).record
    const archivedRecord = store.dispatch({ op: 'transition', id: archived.id, version: 1, status: 'archived' }).record
    const other = store.dispatch({ op: 'create', record: { kind: 'project', title: '丁', groupId: g2.id } }).record
    const expected = [p1.id, p2.id, archived.id]

    // Invalid destinations leave the catalog and every project untouched.
    const before = store.dispatch({ op: 'snapshot', trace: true })
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, targetGroupId: g1.id }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, targetGroupId: 'missing' }), 'INVALID_REFERENCE')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, targetGroupId: g2.id, newGroupTitle: '新组' }), 'VALIDATION')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, newGroupTitle: '客户' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, newGroupTitle: '内部' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, newGroupTitle: '未分组' }), 'GROUP_TITLE_CONFLICT')
    expectCode(() => store.dispatch({ op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id, expectedProjectIds: expected, newGroupTitle: '   ' }), 'VALIDATION')
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }), before)

    // Move to another existing group.
    const moved = store.dispatch({
      op: 'groupDelete', groupsVersion: second.groupsVersion, id: g1.id,
      expectedProjectIds: [archived.id, p1.id, p2.id], targetGroupId: g2.id,
    })
    assert.deepEqual(moved.groups, [g2])
    assert.equal(moved.groupsVersion, second.groupsVersion + 1)
    assert.deepEqual(
      moved.movedProjects.slice().sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: p1.id, version: 2, groupId: g2.id },
        { id: p2.id, version: 2, groupId: g2.id },
        { id: archived.id, version: archivedRecord.version + 1, groupId: g2.id },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    )
    let snap = store.dispatch({ op: 'snapshot', trace: true })
    for (const rec of [p1, p2, archived]) {
      const baseline = rec.id === archived.id ? archivedRecord : rec
      const after = snap.records.find(r => r.id === rec.id)
      assert.equal(after.groupId, g2.id)
      assert.equal(after.version, baseline.version + 1)
      assert.equal(after.updatedAt, baseline.updatedAt)
      assert.equal(after.title, baseline.title)
      assert.equal(after.status, baseline.status)
      assert.deepEqual(after.meta, baseline.meta)
      const trace = after.trace.at(-1)
      assert.equal(trace.op, 'update')
      assert.deepEqual(trace.fields, ['groupId'])
      assert.equal(trace.fromGroupId, g1.id)
      assert.equal(trace.toGroupId, g2.id)
      assert.equal(trace.fromGroupTitle, '客户')
      assert.equal(trace.toGroupTitle, '内部')
    }
    assert.equal(snap.records.find(r => r.id === other.id).version, other.version)
    assert.equal(snap.records.find(r => r.id === other.id).groupId, g2.id)

    // Move to a newly created group in the same transaction; the catalog version bumps once.
    const recreated = store.dispatch({
      op: 'groupDelete', groupsVersion: moved.groupsVersion, id: g2.id,
      expectedProjectIds: [p1.id, p2.id, archived.id, other.id], newGroupTitle: ' 新客户 ',
    })
    assert.equal(recreated.groupsVersion, moved.groupsVersion + 1)
    assert.equal(recreated.groups.length, 1)
    assert.equal(recreated.groups[0].title, '新客户')
    assert.notEqual(recreated.groups[0].id, g1.id)
    assert.notEqual(recreated.groups[0].id, g2.id)
    const newId = recreated.groups[0].id
    assert.equal(recreated.movedProjects.length, 4)
    assert.equal(recreated.movedProjects.every(m => m.groupId === newId), true)
    snap = store.dispatch({ op: 'snapshot', trace: true })
    for (const id of [p1.id, p2.id, archived.id, other.id]) {
      const after = snap.records.find(r => r.id === id)
      assert.equal(after.groupId, newId)
      const trace = after.trace.at(-1)
      assert.equal(trace.fromGroupId, g2.id)
      assert.equal(trace.toGroupId, newId)
      assert.equal(trace.fromGroupTitle, '内部')
      assert.equal(trace.toGroupTitle, '新客户')
    }

    // An empty targetGroupId means ungrouped, and an empty newGroupTitle is ignored.
    const third = store.dispatch({ op: 'groupCreate', groupsVersion: recreated.groupsVersion, title: '临时' })
    const temp = third.groups.find(g => g.title === '临时')
    const ungrouped = store.dispatch({
      op: 'groupDelete', groupsVersion: third.groupsVersion, id: temp.id,
      expectedProjectIds: [], targetGroupId: '', newGroupTitle: '',
    })
    assert.deepEqual(ungrouped, { groups: recreated.groups, groupsVersion: third.groupsVersion + 1 })

    // Creating a destination group for an empty source still happens in the same transaction.
    const fourth = store.dispatch({ op: 'groupCreate', groupsVersion: ungrouped.groupsVersion, title: '空组' })
    const emptyGroup = fourth.groups.find(g => g.title === '空组')
    const renamedViaDelete = store.dispatch({
      op: 'groupDelete', groupsVersion: fourth.groupsVersion, id: emptyGroup.id,
      expectedProjectIds: [], newGroupTitle: '空组新名',
    })
    assert.equal(renamedViaDelete.groupsVersion, fourth.groupsVersion + 1)
    assert.deepEqual(renamedViaDelete.groups.map(g => g.title), ['新客户', '空组新名'])
    assert.equal('movedProjects' in renamedViaDelete, false)
  })
})

test('direct project moves bump version, keep business updatedAt and trace group names', async () => {
  const { dir, root } = tempRoot()
  const store = createProjectStore({ root })
  try {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '客户' })
    const second = store.dispatch({ op: 'groupCreate', groupsVersion: created.groupsVersion, title: '内部' })
    const [g1, g2] = second.groups
    const p = store.dispatch({
      op: 'create',
      record: { kind: 'project', title: '交付', groupId: g1.id, meta: { priority: 'high' }, detail: '说明', due: '2026-12-30' },
    }).record
    const archived = store.dispatch({ op: 'create', record: { kind: 'project', title: '归档项目', groupId: g1.id } }).record
    const archivedRecord = store.dispatch({ op: 'transition', id: archived.id, version: 1, status: 'archived' }).record
    const startedAt = new Date().toISOString()

    const moved = store.dispatch({ op: 'update', id: p.id, version: p.version, record: { groupId: g2.id } }).record
    assert.equal(moved.version, p.version + 1)
    assert.equal(moved.groupId, g2.id)
    assert.equal(moved.updatedAt, p.updatedAt)
    assert.equal(moved.createdAt, p.createdAt)
    assert.equal(moved.title, p.title)
    assert.equal(moved.status, p.status)
    assert.equal(moved.detail, p.detail)
    assert.equal(moved.due, p.due)
    assert.deepEqual(moved.meta, p.meta)
    let trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === p.id).trace.at(-1)
    assert.equal(trace.op, 'update')
    assert.deepEqual(trace.fields, ['groupId'])
    assert.equal(trace.fromGroupId, g1.id)
    assert.equal(trace.toGroupId, g2.id)
    assert.equal(trace.fromGroupTitle, '客户')
    assert.equal(trace.toGroupTitle, '内部')
    assert.ok(trace.at >= startedAt)

    // Archived projects can be moved too without changing their status or meta.
    const archivedMoved = store.dispatch({ op: 'update', id: archived.id, version: archivedRecord.version, record: { groupId: g2.id } }).record
    assert.equal(archivedMoved.version, archivedRecord.version + 1)
    assert.equal(archivedMoved.status, 'archived')
    assert.deepEqual(archivedMoved.meta, archivedRecord.meta)
    assert.equal(archivedMoved.updatedAt, archivedRecord.updatedAt)

    // Moving to ungrouped records an empty target id and the ungrouped label.
    const ungrouped = store.dispatch({ op: 'update', id: p.id, version: moved.version, record: { groupId: '' } }).record
    assert.equal(ungrouped.version, moved.version + 1)
    assert.equal(ungrouped.groupId, '')
    assert.equal(ungrouped.updatedAt, p.updatedAt)
    trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === p.id).trace.at(-1)
    assert.equal(trace.fromGroupId, g2.id)
    assert.equal(trace.toGroupId, '')
    assert.equal(trace.fromGroupTitle, '内部')
    assert.equal(trace.toGroupTitle, '未分组')

    // A real edit that also changes the group updates the business timestamp.
    await new Promise(resolve => setTimeout(resolve, 5))
    const edited = store.dispatch({
      op: 'update', id: p.id, version: ungrouped.version, record: { groupId: g1.id, title: '交付（新）' },
    }).record
    assert.equal(edited.version, ungrouped.version + 1)
    assert.equal(edited.groupId, g1.id)
    assert.equal(edited.title, '交付（新）')
    assert.ok(edited.updatedAt > p.updatedAt)
    trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === p.id).trace.at(-1)
    assert.deepEqual(trace.fields, ['groupId', 'title'])
    assert.equal(trace.fromGroupId, '')
    assert.equal(trace.toGroupId, g1.id)
    assert.equal(trace.fromGroupTitle, '未分组')
    assert.equal(trace.toGroupTitle, '客户')

    // A plain edit keeps the existing trace shape and still updates updatedAt.
    await new Promise(resolve => setTimeout(resolve, 5))
    const renamed = store.dispatch({ op: 'update', id: p.id, version: edited.version, record: { title: '交付（终）' } }).record
    assert.ok(renamed.updatedAt > edited.updatedAt)
    trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === p.id).trace.at(-1)
    assert.deepEqual(trace.fields, ['title'])
    assert.equal('fromGroupId' in trace, false)

    // A failed move leaves version, updatedAt and trace untouched.
    const beforeFail = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === p.id)
    expectCode(() => store.dispatch({ op: 'update', id: p.id, version: renamed.version, record: { groupId: 'missing' } }), 'INVALID_REFERENCE')
    assert.deepEqual(store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === p.id), beforeFail)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('concurrent first open of a legacy database migrates the schema exactly once', async () => {
  for (let round = 0; round < 4; round++) {
    const { dir, root } = tempRoot()
    try {
      createLegacyDatabase(root)
      const results = await openConcurrently(root, 6)
      for (const result of results) {
        assert.equal(result.error, undefined)
        assert.equal(result.snapshot.records.length, 2)
        assert.equal(result.snapshot.records.find(r => r.id === 'legacy-project').groupId, '')
        assert.deepEqual(result.snapshot.groups, [])
        assert.equal(result.snapshot.groupsVersion, 1)
      }
      const check = new DatabaseSync(join(root, 'project-store.sqlite'))
      try {
        const recordCols = check.prepare('PRAGMA table_info(records)').all().map(c => c.name)
        assert.ok(recordCols.includes('group_id'))
        const reqCols = check.prepare('PRAGMA table_info(request_log)').all().map(c => c.name)
        assert.ok(reqCols.includes('req_hash'))
        assert.equal(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('project_groups', 'project_group_state')").get().n, 2)
        assert.equal(check.prepare('SELECT COUNT(*) AS n FROM records').get().n, 2)
      } finally {
        check.close()
      }
      const store = createProjectStore({ root })
      try {
        const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '迁移后' })
        const moved = store.dispatch({ op: 'update', id: 'legacy-project', version: 1, record: { groupId: created.groups[0].id } }).record
        assert.equal(moved.groupId, created.groups[0].id)
        const deleted = store.dispatch({
          op: 'groupDelete', groupsVersion: created.groupsVersion, id: created.groups[0].id,
          expectedProjectIds: ['legacy-project'],
        })
        assert.equal(deleted.groupsVersion, created.groupsVersion + 1)
        assert.equal(store.dispatch({ op: 'snapshot' }).records.find(r => r.id === 'legacy-project').groupId, '')
      } finally {
        store.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('concurrent first open of a new database initializes the schema once', async () => {
  const { dir, root } = tempRoot()
  try {
    const results = await openConcurrently(root, 6)
    for (const result of results) {
      assert.equal(result.error, undefined)
      assert.deepEqual(result.snapshot, { records: [], groups: [], groupsVersion: 1 })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openConcurrently releases waiting workers and waits for all exits when one fails before the barrier', async () => {
  const { dir, root } = tempRoot()
  const barrier = new SharedArrayBuffer(16)
  const probe = new SharedArrayBuffer(4)
  const source = `
    const { parentPort, workerData } = require('node:worker_threads')
    ;(async () => {
      const ctrl = new Int32Array(workerData.barrier)
      const probe = new Int32Array(workerData.probe)
      if (Atomics.add(ctrl, 2, 1) === 0) throw new Error('early worker failure')
      Atomics.add(ctrl, 0, 1)
      Atomics.wait(ctrl, 1, 0)
      Atomics.add(probe, 0, 1)
      parentPort.postMessage({ snapshot: { records: [], groups: [], groupsVersion: 1 } })
      parentPort.close()
    })()
  `
  try {
    await assert.rejects(
      openConcurrently(root, 3, { source, barrier, workerData: { probe } }),
      /early worker failure/,
    )
    assert.equal(Atomics.load(new Int32Array(probe), 0), 2)
  } finally {
    Atomics.store(new Int32Array(barrier), 1, 1)
    Atomics.notify(new Int32Array(barrier), 1)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openConcurrently times out when workers never reach the barrier and still releases and awaits them', async () => {
  const { dir, root } = tempRoot()
  const barrier = new SharedArrayBuffer(16)
  const probe = new SharedArrayBuffer(4)
  const source = `
    const { parentPort, workerData } = require('node:worker_threads')
    ;(async () => {
      const ctrl = new Int32Array(workerData.barrier)
      Atomics.wait(ctrl, 1, 0)
      Atomics.add(new Int32Array(workerData.probe), 0, 1)
      parentPort.postMessage({ snapshot: { records: [], groups: [], groupsVersion: 1 } })
      parentPort.close()
    })()
  `
  try {
    await assert.rejects(
      openConcurrently(root, 2, { source, barrier, workerData: { probe }, timeoutMs: 200 }),
      /timed out after 200ms/,
    )
    assert.equal(Atomics.load(new Int32Array(probe), 0), 2)
  } finally {
    Atomics.store(new Int32Array(barrier), 1, 1)
    Atomics.notify(new Int32Array(barrier), 1)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('groupDelete moves more than 500 projects and resubmitted unchanged fields remain a pure move', () => {
  withStore((store) => {
    const created = store.dispatch({ op: 'groupCreate', groupsVersion: 1, title: '大组' })
    const second = store.dispatch({ op: 'groupCreate', groupsVersion: created.groupsVersion, title: '目标' })
    const [source, target] = second.groups
    const ids = []
    for (let i = 0; i < 501; i++) {
      ids.push(store.dispatch({
        op: 'create', record: { kind: 'project', title: `项目 ${i}`, groupId: source.id },
      }).record.id)
    }
    const deleted = store.dispatch({
      op: 'groupDelete', groupsVersion: second.groupsVersion, id: source.id,
      expectedProjectIds: ids.slice().reverse(), targetGroupId: target.id,
    })
    assert.equal(deleted.groupsVersion, second.groupsVersion + 1)
    assert.deepEqual(deleted.groups, [target])
    assert.equal(deleted.movedProjects.length, 501)
    assert.equal(new Set(deleted.movedProjects.map(m => m.id)).size, 501)
    assert.equal(deleted.movedProjects.every(m => m.groupId === target.id && m.version === 2 && Object.keys(m).length === 3), true)
    const after = store.dispatch({ op: 'snapshot' }).records
    assert.equal(after.filter(r => r.kind === 'project' && r.groupId === target.id).length, 501)

    const project = store.dispatch({
      op: 'create', record: { kind: 'project', title: '纯移组', groupId: target.id, meta: { keep: true }, detail: '说明' },
    }).record
    const third = store.dispatch({ op: 'groupCreate', groupsVersion: deleted.groupsVersion, title: '另一组' })
    const other = third.groups.find(g => g.title === '另一组')
    const moved = store.dispatch({
      op: 'update', id: project.id, version: project.version,
      record: {
        groupId: other.id,
        title: project.title,
        meta: { keep: true },
        detail: '说明',
        status: project.status,
        due: null,
      },
    }).record
    assert.equal(moved.version, project.version + 1)
    assert.equal(moved.groupId, other.id)
    assert.equal(moved.updatedAt, project.updatedAt)
    assert.deepEqual(moved.meta, { keep: true })
    const trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === project.id).trace.at(-1)
    assert.equal(trace.op, 'update')
    assert.deepEqual(trace.fields, ['groupId'])
    assert.equal(trace.fromGroupId, target.id)
    assert.equal(trace.toGroupId, other.id)
    assert.equal(trace.fromGroupTitle, '目标')
    assert.equal(trace.toGroupTitle, '另一组')
  })
})

test('仅带 groupId 的项目更新按归一化值判定；其他普通更新保持业务时间与 trace 旧语义', async () => {
  const { dir, root } = tempRoot()
  const store = createProjectStore({ root })
  try {
    const project = store.dispatch({ op: 'create', record: { kind: 'project', title: '普通更新项目', meta: { a: 1 } } }).record
    const task = store.dispatch({ op: 'create', record: { kind: 'task', title: '任务', projectId: project.id } }).record
    await new Promise(resolve => setTimeout(resolve, 10))

    // No groupId in the request: even resending the same title is an ordinary update with the
    // old semantics (fresh updatedAt, submitted keys as trace fields, no group trace fields).
    const editedProject = store.dispatch({
      op: 'update', id: project.id, version: project.version, record: { title: project.title },
    }).record
    assert.equal(editedProject.version, project.version + 1)
    assert.ok(editedProject.updatedAt > project.updatedAt)
    let trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === project.id).trace.at(-1)
    assert.deepEqual(trace.fields, ['title'])
    assert.equal('fromGroupId' in trace, false)
    assert.deepEqual(editedProject.meta, { a: 1 })

    // A non-project record keeps the same old semantics too.
    await new Promise(resolve => setTimeout(resolve, 10))
    const editedTask = store.dispatch({
      op: 'update', id: task.id, version: task.version, record: { title: task.title },
    }).record
    assert.equal(editedTask.version, task.version + 1)
    assert.ok(editedTask.updatedAt > task.updatedAt)
    trace = store.dispatch({ op: 'snapshot', trace: true }).records.find(r => r.id === task.id).trace.at(-1)
    assert.deepEqual(trace.fields, ['title'])
    assert.equal('fromGroupId' in trace, false)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
