/**
 * Project management store backed by Node's built-in SQLite (`node:sqlite`).
 *
 * createProjectStore({ root }) opens `<root>/project-store.sqlite` and returns a
 * synchronous { dispatch(input), close() }. Every write runs inside one SQLite
 * transaction, is guarded by optimistic versions and `requestId` de-duplication,
 * and appends a dynamic trace entry (with deduplicated references).
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export class ProjectStoreError extends Error {
  constructor(code, message, extra) {
    super(message)
    this.name = 'ProjectStoreError'
    this.code = code
    if (extra) Object.assign(this, extra)
  }
}

export function isProjectStoreError(err) {
  return err instanceof ProjectStoreError || (err instanceof Error && err.name === 'ProjectStoreError' && typeof err.code === 'string')
}

const fail = (code, message, extra) => { throw new ProjectStoreError(code, message, extra) }

const KIND_STATUS = {
  project: ['active', 'archived'],
  rule: ['active', 'paused'],
  decision: ['pending', 'approved', 'rejected'],
  change: ['pending', 'approved', 'rejected'],
  task: ['todo', 'doing', 'review', 'done'],
  followup: ['open', 'waiting', 'escalated', 'closed'],
  contact: ['open', 'closed'],
  milestone: ['open', 'closed'],
  matter: ['open', 'closed'],
  activity: ['open', 'closed'],
  requirement: ['open', 'closed'],
  issue: ['open', 'closed'],
  risk: ['open', 'closed'],
  asset: ['open', 'closed'],
  inbox: ['open', 'closed'],
  log: ['open', 'closed'],
  meeting: ['open', 'closed'],
  report: ['open', 'closed'],
  delivery: ['open', 'closed'],
}
const KINDS = Object.keys(KIND_STATUS)
const NO_PROJECT_KINDS = new Set(['project', 'contact', 'inbox'])
const APPROVAL_KINDS = new Set(['decision', 'change'])
export const trashOps = ['taskDelete', 'taskRestore', 'milestoneDelete', 'milestoneRestore']
const OPS = new Set(['snapshot', 'create', 'update', 'transition', 'convert', 'search', ...trashOps, 'projectDelete', 'groupCreate', 'groupRename', 'groupDelete', 'groupReorder'])
const RECORD_INPUT_FIELDS = new Set(['title', 'kind', 'projectId', 'groupId', 'ownerId', 'status', 'due', 'detail', 'matterId', 'parentId', 'dependsOn', 'members', 'meta'])
const IMMUTABLE_FIELDS = new Set(['id', 'version', 'createdAt', 'updatedAt'])
const NULLABLE = ['projectId', 'ownerId', 'matterId', 'parentId', 'due', 'detail', 'dependsOn', 'members', 'meta']
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/
const ID_MAX = 128
const TEXT_MAX = 100000
const ARRAY_MAX = 500
const REQUEST_ID_MAX = 200
const UNGROUPED_TITLES = new Set(['未分组', 'Ungrouped'])

const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const nowIso = () => new Date().toISOString()

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Retry a locking pragma when another connection is opening the same database at the same time. */
function execWhileBusy(db, sql, budgetMs = 5000) {
  const deadline = Date.now() + budgetMs
  for (let attempt = 1; ; attempt++) {
    try {
      db.exec(sql)
      return
    } catch (err) {
      const message = String(err?.message ?? err)
      if (!/locked|busy/i.test(message) || Date.now() >= deadline) throw err
      sleepMs(Math.min(20 * attempt, 100))
    }
  }
}

function checkId(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > ID_MAX || /[\u0000-\u001f\u007f]/.test(value)) {
    fail('VALIDATION', `${name} 必须是非空字符串（≤${ID_MAX} 字符）`)
  }
  return value
}

function checkTitle(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > TEXT_MAX) fail('VALIDATION', `title 必须是非空字符串（≤${TEXT_MAX} 字符）`)
  return value
}

function checkOptionalText(value, field, max = TEXT_MAX) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > max) fail('VALIDATION', `${field} 必须是字符串（≤${max} 字符）`)
  return value
}

function checkIdList(value, field) {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value) || value.length > ARRAY_MAX) fail('VALIDATION', `${field} 必须是字符串数组（≤${ARRAY_MAX} 项）`)
  const out = []
  for (const item of value) {
    checkId(item, `${field} 元素`)
    if (out.includes(item)) fail('VALIDATION', `${field} 不允许重复元素`)
    out.push(item)
  }
  return out
}

function checkStatus(kind, status) {
  const allowed = KIND_STATUS[kind]
  if (typeof status !== 'string' || !allowed.includes(status)) {
    fail('INVALID_STATUS', `类型 ${kind} 的状态必须是 ${allowed.join(' / ')} 之一`)
  }
  return status
}

function isRealDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

/**
 * Semantic date check: real calendar dates, valid clock times and timezone offsets.
 * Returns the canonical string (date-only kept as-is; datetime normalized to ISO-8601 with Z).
 */
function checkDate(value, field) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > 64) fail('VALIDATION', `${field} 必须是 YYYY-MM-DD 或 ISO 日期时间`)
  let m = DATE_ONLY_RE.exec(value)
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (!isRealDate(y, mo, d)) fail('VALIDATION', `${field} 不是有效日期：${value}`)
    return value
  }
  m = DATE_TIME_RE.exec(value)
  if (!m) fail('VALIDATION', `${field} 必须是 YYYY-MM-DD 或 ISO 日期时间（如 2026-12-30 或 2026-12-30T10:00:00Z）`)
  const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]
  const sec = m[6] === undefined ? 0 : Number(m[6])
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0'))
  if (!isRealDate(y, mo, d)) fail('VALIDATION', `${field} 不是有效日期：${value}`)
  if (h > 23 || mi > 59 || sec > 59) fail('VALIDATION', `${field} 不是有效时间：${value}`)
  const tz = m[8]
  let offsetMin = 0
  if (tz && tz !== 'Z') {
    const sign = tz[0] === '-' ? -1 : 1
    const digits = tz.slice(1).replace(':', '')
    const oh = Number(digits.slice(0, 2))
    const om = Number(digits.slice(2, 4))
    if (oh > 23 || om > 59) fail('VALIDATION', `${field} 时区偏移无效：${value}`)
    offsetMin = sign * (oh * 60 + om)
  }
  const local = Date.UTC(y, mo - 1, d, h, mi, sec, ms) - offsetMin * 60000
  const date = new Date(local)
  if (Number.isNaN(date.getTime())) fail('VALIDATION', `${field} 不是有效时间：${value}`)
  // Local datetime without timezone is rejected (ambiguous) — unless it came with an offset or Z.
  if (tz === undefined) fail('VALIDATION', `${field} 日期时间必须带时区（Z 或 ±HH:MM）：${value}`)
  return date.toISOString()
}

function actorOf(input) {
  const actor = input?.actor
  if (actor === undefined || actor === null) return 'agent'
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 80) fail('VALIDATION', 'actor 必须是非空字符串')
  return actor
}

function sanitizeMeta(meta) {
  if (meta === undefined || meta === null) return null
  if (!isObject(meta)) fail('VALIDATION', 'meta 必须是对象')
  let text
  try { text = JSON.stringify(meta) } catch { fail('VALIDATION', 'meta 必须可序列化') }
  if (text.length > TEXT_MAX) fail('VALIDATION', `meta 序列化后不得超过 ${TEXT_MAX} 字符`)
  return JSON.parse(text)
}

/**
 * Normalize one writable field value used by create/update.
 * Returns undefined for an unknown input field, otherwise the normalized value.
 */
function normalizeField(key, value) {
  switch (key) {
    case 'title': return checkTitle(value)
    case 'kind':
      if (typeof value !== 'string' || !KINDS.includes(value)) fail('VALIDATION', `kind 必须是 ${KINDS.join(' ')} 之一`)
      return value
    case 'status':
      if (value === undefined || value === null) fail('VALIDATION', 'status 不能为空')
      if (typeof value !== 'string') fail('VALIDATION', 'status 必须是字符串')
      return value
    case 'due': return checkDate(value, 'due')
    case 'detail': return checkOptionalText(value, 'detail')
    case 'meta': return sanitizeMeta(value)
    case 'dependsOn': return checkIdList(value, 'dependsOn')
    case 'members': return checkIdList(value, 'members')
    case 'projectId':
    case 'ownerId':
    case 'matterId':
    case 'parentId':
      return value === undefined || value === null ? null : checkId(value, key)
    case 'groupId':
      if (value === undefined || value === null || value === '') return ''
      return checkId(value, 'groupId')
    default:
      fail('VALIDATION', `未知字段 ${key}`)
  }
}

function rejectInputKeys(obj, { allowImmutableInMessage = false } = {}) {
  for (const key of Object.keys(obj)) {
    if (IMMUTABLE_FIELDS.has(key)) {
      fail('VALIDATION', `${key} 由存储维护，不能写入${allowImmutableInMessage ? '' : ''}`)
    }
    if (!RECORD_INPUT_FIELDS.has(key)) fail('VALIDATION', `未知字段 ${key}`)
  }
}

/** Convert a DB row into the public record shape (absent optional fields are omitted). */
function rowToRecord(r) {
  if (!r) return null
  const rec = {
    id: r.id,
    version: r.version,
    kind: r.kind,
    title: r.title,
  }
  if (r.project_id != null) rec.projectId = r.project_id
  if (r.kind === 'project') rec.groupId = r.group_id ?? ''
  if (r.owner_id != null) rec.ownerId = r.owner_id
  rec.status = r.status
  if (r.due != null) rec.due = r.due
  if (r.detail != null) rec.detail = r.detail
  if (r.matter_id != null) rec.matterId = r.matter_id
  if (r.parent_id != null) rec.parentId = r.parent_id
  if (r.depends_on != null) rec.dependsOn = JSON.parse(r.depends_on)
  if (r.members != null) rec.members = JSON.parse(r.members)
  if (r.meta != null) rec.meta = JSON.parse(r.meta)
  if (r.deleted_at != null) rec.deletedAt = r.deleted_at
  rec.createdAt = r.created_at
  rec.updatedAt = r.updated_at
  return rec
}

function refsOf(rec) {
  const refs = []
  for (const key of ['projectId', 'ownerId', 'matterId', 'parentId']) if (rec[key]) refs.push(rec[key])
  if (rec.kind === 'task' && rec.meta?.milestoneId) refs.push(rec.meta.milestoneId)
  for (const d of rec.dependsOn ?? []) refs.push(d)
  for (const m of rec.members ?? []) refs.push(m)
  return refs
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  project_id TEXT,
  owner_id TEXT,
  status TEXT NOT NULL,
  due TEXT,
  detail TEXT,
  matter_id TEXT,
  parent_id TEXT,
  depends_on TEXT,
  members TEXT,
  meta TEXT,
  group_id TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS records_kind ON records(kind);
CREATE INDEX IF NOT EXISTS records_project ON records(project_id);
CREATE INDEX IF NOT EXISTS records_matter ON records(matter_id);
CREATE TABLE IF NOT EXISTS trace (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL,
  op TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS trace_record ON trace(record_id, seq);
CREATE TABLE IF NOT EXISTS request_log (
  request_id TEXT PRIMARY KEY,
  op TEXT NOT NULL,
  result TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_groups (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_group_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);
INSERT OR IGNORE INTO project_group_state (id, version) VALUES (1, 1);
`

/**
 * Create the project store.
 * @param {{ root: string }} options root must be an absolute directory path.
 */
export function createProjectStore({ root } = {}) {
  if (typeof root !== 'string' || !isAbsolute(root)) fail('INVALID_ROOT', 'root 必须是绝对目录路径')
  mkdirSync(root, { recursive: true })
  const db = new DatabaseSync(join(root, 'project-store.sqlite'))
  // busy_timeout must be in place before the first locking pragma: several windows/workers may
  // open the same store for the first time together and all need to switch it to WAL. The WAL
  // switch uses a short per-attempt wait plus a hard retry budget so a stuck peer cannot make
  // this phase block for busy_timeout on every attempt; the schema transaction below gets the
  // full 15s wait.
  db.exec('PRAGMA busy_timeout = 250')
  try {
    execWhileBusy(db, 'PRAGMA journal_mode = WAL', 5000)
    db.exec('PRAGMA busy_timeout = 15000')
    // Schema creation and column discovery/migration share one IMMEDIATE transaction. Without it,
    // two first opens both see group_id missing and the second ALTER reports "duplicate column name".
    db.exec('BEGIN IMMEDIATE')
    db.exec(SCHEMA)
    const recordCols = db.prepare('PRAGMA table_info(records)').all().map(c => c.name)
    if (!recordCols.includes('group_id')) db.exec('ALTER TABLE records ADD COLUMN group_id TEXT')
    if (!recordCols.includes('deleted_at')) db.exec('ALTER TABLE records ADD COLUMN deleted_at TEXT')
    db.exec('CREATE INDEX IF NOT EXISTS records_group ON records(group_id)')
    const reqCols = db.prepare('PRAGMA table_info(request_log)').all().map(c => c.name)
    if (!reqCols.includes('req_hash')) db.exec('ALTER TABLE request_log ADD COLUMN req_hash TEXT')
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* ignore rollback failure */ }
    try { db.close() } catch { /* ignore close failure */ }
    throw err
  }
  let closed = false
  let txDepth = 0

  const stmt = {
    get: db.prepare('SELECT * FROM records WHERE id = ? AND deleted_at IS NULL'),
    getIncludingDeleted: db.prepare('SELECT * FROM records WHERE id = ?'),
    insert: db.prepare(`INSERT INTO records (id, version, kind, title, project_id, owner_id, status, due, detail, matter_id, parent_id, depends_on, members, meta, group_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    update: db.prepare(`UPDATE records SET version = ?, kind = ?, title = ?, project_id = ?, owner_id = ?, status = ?, due = ?, detail = ?, matter_id = ?, parent_id = ?, depends_on = ?, members = ?, meta = ?, group_id = ?, updated_at = ? WHERE id = ? AND version = ?`),
    all: db.prepare('SELECT * FROM records WHERE deleted_at IS NULL ORDER BY created_at, id'),
    allIncludingDeleted: db.prepare('SELECT * FROM records ORDER BY created_at, id'),
    byMatter: db.prepare('SELECT id, kind, status FROM records WHERE matter_id = ? AND id != ? AND deleted_at IS NULL'),
    trace: db.prepare('SELECT seq, op, actor, at, data FROM trace WHERE record_id = ? ORDER BY seq'),
    traceInsert: db.prepare('INSERT INTO trace (record_id, op, actor, at, data) VALUES (?, ?, ?, ?, ?)'),
    traceLast: db.prepare('SELECT seq, data FROM trace WHERE record_id = ? ORDER BY seq DESC LIMIT 1'),
    reqGet: db.prepare('SELECT op, result, req_hash FROM request_log WHERE request_id = ?'),
    reqInsert: db.prepare('INSERT INTO request_log (request_id, op, result, at, req_hash) VALUES (?, ?, ?, ?, ?)'),
    groupAll: db.prepare('SELECT id, title FROM project_groups ORDER BY sort_order, id'),
    groupGet: db.prepare('SELECT id, title, sort_order FROM project_groups WHERE id = ?'),
    groupByTitle: db.prepare('SELECT id FROM project_groups WHERE title = ?'),
    groupNextOrder: db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM project_groups'),
    groupInsert: db.prepare('INSERT INTO project_groups (id, title, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'),
    groupRename: db.prepare('UPDATE project_groups SET title = ?, updated_at = ? WHERE id = ?'),
    groupDelete: db.prepare('DELETE FROM project_groups WHERE id = ?'),
    groupMove: db.prepare('UPDATE project_groups SET sort_order = ?, updated_at = ? WHERE id = ?'),
    groupProjects: db.prepare("SELECT id FROM records WHERE kind = 'project' AND group_id = ? ORDER BY created_at, id"),
    groupVersionGet: db.prepare('SELECT version FROM project_group_state WHERE id = 1'),
    groupVersionSet: db.prepare('UPDATE project_group_state SET version = ? WHERE id = 1'),
  }

  function transaction(fn, readOnly = false) {
    if (txDepth > 0) return fn()
    db.exec(readOnly ? 'BEGIN DEFERRED' : 'BEGIN IMMEDIATE')
    txDepth++
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (err) {
      try { db.exec('ROLLBACK') } catch { /* ignore rollback failure */ }
      throw err
    } finally {
      txDepth--
    }
  }

  const readTransaction = fn => transaction(fn, true)

  const getRecord = id => rowToRecord(stmt.get.get(id))
  const allRecords = includeDeleted => (includeDeleted ? stmt.allIncludingDeleted : stmt.all).all().map(rowToRecord)

  function traceAppend(recordId, op, actor, at, data) {
    const payload = { at, ...data }
    const last = stmt.traceLast.get(recordId)
    if (last) {
      const prev = JSON.parse(last.data)
      if (Array.isArray(payload.refs)) {
        const prevRefs = new Set(prev.refs ?? [])
        payload.newRefs = payload.refs.filter(r => !prevRefs.has(r))
        if (payload.newRefs.length === 0) delete payload.newRefs
      }
    }
    stmt.traceInsert.run(recordId, op, actor, at, JSON.stringify(payload))
  }

  function readTrace(id) {
    return stmt.trace.all(id).map(row => ({ seq: row.seq, op: row.op, actor: row.actor, at: row.at, ...JSON.parse(row.data) }))
  }

  const groupsState = () => ({
    groups: stmt.groupAll.all().map(row => ({ id: row.id, title: row.title })),
    groupsVersion: stmt.groupVersionGet.get().version,
  })

  function bumpGroupsVersion() {
    const next = stmt.groupVersionGet.get().version + 1
    stmt.groupVersionSet.run(next)
    return next
  }

  function checkGroupsVersion(input) {
    if (typeof input.groupsVersion !== 'number' || !Number.isInteger(input.groupsVersion) || input.groupsVersion < 1) {
      fail('VALIDATION', 'groupsVersion 必须是正整数')
    }
    const actual = stmt.groupVersionGet.get().version
    if (input.groupsVersion !== actual) {
      fail('VERSION_CONFLICT', `分组版本冲突：期望 ${input.groupsVersion}，当前 ${actual}`, { groupsVersion: actual, version: actual })
    }
  }

  function requireGroup(id) {
    checkId(id, 'id')
    const row = stmt.groupGet.get(id)
    if (!row) fail('NOT_FOUND', `分组 ${id} 不存在`)
    return row
  }

  const groupTitleOf = id => (id ? (stmt.groupGet.get(id)?.title ?? '未分组') : '未分组')

  function checkGroupTitle(value, ownId = null) {
    const title = checkTitle(value).trim()
    if (title.length > 80 || /[\u0000-\u001f\u007f]/.test(title)) {
      fail('VALIDATION', '分组名称最多 80 个字符，不能包含换行或控制字符')
    }
    if (UNGROUPED_TITLES.has(title)) {
      fail('GROUP_TITLE_CONFLICT', `“${title}”是未分组保留名称，不能用作自定义分组`, { title })
    }
    const duplicate = stmt.groupByTitle.get(title)
    if (duplicate && duplicate.id !== ownId) {
      fail('GROUP_TITLE_CONFLICT', `分组标题“${title}”已存在`, { id: duplicate.id })
    }
    return title
  }

  function columnValues(rec) {
    return [
      rec.version, rec.kind, rec.title, rec.projectId ?? null, rec.ownerId ?? null, rec.status,
      rec.due ?? null, rec.detail ?? null, rec.matterId ?? null, rec.parentId ?? null,
      rec.dependsOn ? JSON.stringify(rec.dependsOn) : null,
      rec.members ? JSON.stringify(rec.members) : null,
      rec.meta ? JSON.stringify(rec.meta) : null,
      rec.kind === 'project' ? (rec.groupId || null) : null,
    ]
  }

  function insertRecord(rec, now) {
    stmt.insert.run(rec.id, ...columnValues(rec), now, now)
  }

  function updateRecord(rec, prevVersion, now, updatedAt = now) {
    const res = stmt.update.run(...columnValues(rec), updatedAt, rec.id, prevVersion)
    if (res.changes !== 1) fail('VERSION_CONFLICT', `记录 ${rec.id} 版本冲突`, { version: rec.version })
  }

  function checkVersion(input, actual) {
    if (input.version === undefined || input.version === null) return
    if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 0) fail('VALIDATION', 'version 必须是非负整数')
    if (input.version !== actual) fail('VERSION_CONFLICT', `版本冲突：期望 ${input.version}，当前 ${actual}`, { version: actual })
  }

  function existingRecord(input) {
    const id = checkId(input.id, 'id')
    const rec = getRecord(id)
    if (!rec) fail('NOT_FOUND', `记录 ${id} 不存在`)
    return rec
  }

  function checkStatusForKind(rec, status) {
    checkStatus(rec.kind, status)
    return status
  }

  /** Validate all references and graph invariants for a candidate record. */
  function validateGraph(rec) {
    if (rec.kind === 'project') {
      if (rec.groupId !== undefined && typeof rec.groupId !== 'string') fail('VALIDATION', 'groupId 必须是字符串')
      if (rec.groupId && !stmt.groupGet.get(rec.groupId)) fail('INVALID_REFERENCE', `groupId ${rec.groupId} 不是存在的分组`)
    } else if (rec.groupId) {
      fail('VALIDATION', 'groupId 仅项目可用')
    }
    if (NO_PROJECT_KINDS.has(rec.kind)) {
      if (rec.projectId) fail('VALIDATION', `类型 ${rec.kind} 不需要 projectId`)
    } else if (!rec.projectId) {
      fail('VALIDATION', `类型 ${rec.kind} 必须指定 projectId`)
    }
    if (rec.projectId) {
      const p = stmt.get.get(rec.projectId)
      if (!p || p.kind !== 'project') fail('INVALID_REFERENCE', `projectId ${rec.projectId} 不是存在的项目`)
      if (p.status === 'archived' && rec.kind !== 'project') fail('PROJECT_ARCHIVED', `项目 ${rec.projectId} 已归档，不能写入`)
    }
    if (rec.ownerId) {
      const o = stmt.get.get(rec.ownerId)
      if (!o || o.kind !== 'contact') fail('INVALID_REFERENCE', `ownerId ${rec.ownerId} 必须是联系人记录`)
    }
    if (rec.kind === 'task' && rec.meta?.milestoneId != null) {
      const id = checkId(rec.meta.milestoneId, 'meta.milestoneId')
      const milestone = stmt.get.get(id)
      if (milestone?.kind !== 'milestone') fail('INVALID_REFERENCE', '任务必须关联有效的里程碑')
      if (milestone.project_id !== rec.projectId) fail('CROSS_PROJECT', '里程碑必须与任务属于同一项目')
    }
    if (rec.matterId) {
      const m = stmt.get.get(rec.matterId)
      if (!m || m.kind !== 'matter') fail('INVALID_REFERENCE', `matterId ${rec.matterId} 必须是事项记录`)
      if (m.id === rec.id) fail('INVALID_REFERENCE', '记录不能关联自身作为事项')
      if (m.status === 'closed') fail('INVALID_REFERENCE', `关联事项 ${rec.matterId} 已关闭`)
      if (rec.projectId && m.project_id !== rec.projectId) fail('CROSS_PROJECT', 'matterId 必须属于同一项目')
    }
    if (rec.parentId) {
      if (rec.parentId === rec.id) fail('CYCLE', '记录不能作为自己的上级', { cycleId: rec.id })
      if (rec.kind === 'project') fail('INVALID_REFERENCE', '项目不能有 parentId')
      const p = stmt.get.get(rec.parentId)
      if (!p) fail('INVALID_REFERENCE', `parentId ${rec.parentId} 不存在`)
      if (rec.kind === 'task' && p.kind !== 'task') fail('INVALID_REFERENCE', '任务 parentId 必须是任务')
      if (rec.kind !== 'task' && p.kind !== 'project') fail('INVALID_REFERENCE', '非任务的 parentId 必须是项目')
      if (rec.projectId && p.project_id !== rec.projectId) fail('CROSS_PROJECT', 'parentId 必须属于同一项目')
      let cur = p
      const seen = new Set([rec.id])
      while (cur) {
        if (seen.has(cur.id)) fail('CYCLE', 'parentId 形成循环', { cycleId: cur.id })
        seen.add(cur.id)
        cur = cur.parent_id ? stmt.get.get(cur.parent_id) : null
      }
    }
    if (rec.dependsOn && rec.dependsOn.length > 0) {
      if (rec.kind !== 'task') fail('INVALID_REFERENCE', 'dependsOn 仅支持任务间依赖')
      for (const depId of rec.dependsOn) {
        if (depId === rec.id) fail('CYCLE', '记录不能依赖自己', { cycleId: rec.id })
        const d = stmt.get.get(depId)
        if (!d) fail('INVALID_REFERENCE', `dependsOn ${depId} 不存在`)
        if (d.kind !== 'task') fail('INVALID_REFERENCE', 'dependsOn 必须指向任务')
        if (rec.projectId && d.project_id !== rec.projectId) fail('CROSS_PROJECT', 'dependsOn 必须属于同一项目')
      }
      const state = new Map()
      const visit = (node) => {
        const st = state.get(node)
        if (st === 1) return true
        if (st === 2) return false
        state.set(node, 1)
        let out
        if (node === rec.id) out = rec.dependsOn
        else { const r = stmt.get.get(node); out = r?.depends_on ? JSON.parse(r.depends_on) : [] }
        for (const nxt of out) if (visit(nxt)) return true
        state.set(node, 2)
        return false
      }
      if (visit(rec.id)) fail('CYCLE', 'dependsOn 形成循环依赖', { cycleId: rec.id })
    }
    if (rec.members) {
      for (const m of rec.members) {
        const row = stmt.get.get(m)
        if (!row || row.kind !== 'contact') fail('INVALID_REFERENCE', `members ${m} 必须是联系人记录`)
      }
    }
  }

  // ---- write operations ----

  function opCreate(input, actor) {
    const raw = input.record
    if (!isObject(raw)) fail('VALIDATION', 'record 必须是对象')
    rejectInputKeys(raw)
    if (typeof raw.kind !== 'string' || !KINDS.includes(raw.kind)) fail('VALIDATION', `kind 必须是 ${KINDS.join(' ')} 之一`)
    const rec = {
      id: randomUUID(),
      version: 1,
      kind: raw.kind,
      title: checkTitle(raw.title),
      status: KIND_STATUS[raw.kind][0],
    }
    for (const key of NULLABLE) {
      if (has(raw, key)) {
        const value = normalizeField(key, raw[key])
        if (value !== null) rec[key] = value
      }
    }
    if (has(raw, 'groupId')) {
      if (rec.kind !== 'project') fail('VALIDATION', 'groupId 仅项目可用')
      rec.groupId = normalizeField('groupId', raw.groupId)
    } else if (rec.kind === 'project') {
      rec.groupId = ''
    }
    if (has(raw, 'status')) {
      if (raw.status === undefined || raw.status === null || typeof raw.status !== 'string') fail('VALIDATION', 'status 必须是字符串')
      const status = checkStatus(rec.kind, raw.status)
      if (APPROVAL_KINDS.has(rec.kind) && status !== 'pending') fail('APPROVAL_REQUIRED', '决策/变更只能以 pending 创建')
      if (rec.kind === 'inbox' && status !== 'open') fail('VALIDATION', '收集箱记录只能以 open 创建')
      if (rec.kind === 'task' && status !== 'todo') fail('VALIDATION', '任务状态变更请使用 transition 操作')
      if (rec.kind === 'followup' && status !== 'open') fail('VALIDATION', '跟进状态变更请使用 transition 操作')
      if (rec.kind === 'matter' && status !== 'open') fail('VALIDATION', '事项状态变更请使用 transition 操作')
      rec.status = status
    }
    validateGraph(rec)
    const now = nowIso()
    insertRecord(rec, now)
    traceAppend(rec.id, 'create', actor, now, { to: rec.status, title: rec.title, kind: rec.kind })
    return { record: getRecord(rec.id) }
  }

  function opUpdate(input, actor) {
    const cur = existingRecord(input)
    checkVersion(input, cur.version)
    const raw = input.record
    if (!isObject(raw)) fail('VALIDATION', 'record 必须是对象')
    rejectInputKeys(raw)
    if (Object.keys(raw).length === 0) fail('VALIDATION', 'record 至少需要一个字段')
    const changedKeys = Object.keys(raw)
    if (has(raw, 'groupId')) {
      if (cur.kind !== 'project') fail('VALIDATION', 'groupId 仅项目可用于更新')
      if (input.version === undefined || input.version === null) fail('VALIDATION', '更新项目 groupId 必须提供当前 version')
    }
    if (APPROVAL_KINDS.has(cur.kind)) {
      if (cur.status !== 'pending') fail('APPROVAL_REQUIRED', '已审批的决策/变更内容不可修改')
      if (has(raw, 'status')) fail('APPROVAL_REQUIRED', '决策/变更的状态变更必须通过 transition 操作')
    }
    if (has(raw, 'kind') && raw.kind !== cur.kind) fail('VALIDATION', 'kind 不可通过 update 修改')
    if (has(raw, 'status')) {
      if (raw.status === undefined || raw.status === null || typeof raw.status !== 'string') fail('VALIDATION', 'status 必须是字符串')
      const status = checkStatus(cur.kind, raw.status)
      if (status !== cur.status) fail('VALIDATION', '状态变更必须通过 transition 操作')
    }
    if (cur.kind === 'matter' && cur.status === 'closed') fail('VALIDATION', '已关闭事项不可修改，请先通过 transition 重新打开')
    if (cur.kind === 'inbox' && cur.status !== 'open') fail('VALIDATION', '已关闭收集箱不可修改')

    const next = { ...cur }
    for (const key of changedKeys) {
      if (key === 'status' || key === 'kind') continue
      const value = normalizeField(key, raw[key])
      if (NULLABLE.includes(key)) {
        if (value === null) delete next[key]
        else next[key] = value
      } else {
        next[key] = value
      }
    }
    validateGraph(next)
    if (cur.kind === 'milestone' && next.projectId !== cur.projectId) {
      // Include trashed tasks: moving the milestone would make them unrestorable.
      const linked = db.prepare(`SELECT 1 FROM records WHERE kind = 'task' AND project_id = ?
        AND json_extract(meta, '$.milestoneId') = ? LIMIT 1`).get(cur.projectId, cur.id)
      if (linked) fail('CROSS_PROJECT', '请先解除任务与里程碑的关联（包括回收站中的任务）')
    }
    // Only project updates that carry groupId compare normalized values, so a tool resending an
    // unchanged title alongside a new groupId is still recognized as a pure group move. Other
    // kinds and ordinary updates keep the old semantics: submitted keys are the trace fields and
    // updatedAt is always the edit time.
    const normalizedValue = value => (value === undefined ? null : canonicalize(value))
    const groupAware = cur.kind === 'project' && changedKeys.includes('groupId')
    const actualChangedKeys = groupAware
      ? changedKeys.filter(key =>
          key !== 'status' && key !== 'kind' &&
          JSON.stringify(normalizedValue(cur[key])) !== JSON.stringify(normalizedValue(next[key])))
      : changedKeys
    const now = nowIso()
    const prevVersion = cur.version
    next.version = prevVersion + 1
    // A pure group move (including a direct move to ungrouped), or an update that leaves every
    // business field unchanged, is not a business edit: the record version still increases for
    // optimistic concurrency, but updatedAt stays.
    const groupOnly = groupAware && actualChangedKeys.every(key => key === 'groupId')
    updateRecord(next, prevVersion, now, groupOnly ? cur.updatedAt : now)
    const trace = { fields: actualChangedKeys, from: cur.status, to: next.status, refs: refsOf(next) }
    if (groupAware && actualChangedKeys.includes('groupId')) {
      trace.fromGroupId = cur.groupId || ''
      trace.toGroupId = next.groupId || ''
      trace.fromGroupTitle = groupTitleOf(cur.groupId)
      trace.toGroupTitle = groupTitleOf(next.groupId)
    }
    traceAppend(cur.id, 'update', actor, now, trace)
    return { record: getRecord(cur.id) }
  }

  function opTransition(input, actor) {
    const cur = existingRecord(input)
    checkVersion(input, cur.version)
    if (cur.projectId && cur.kind !== 'project') {
      const proj = stmt.get.get(cur.projectId)
      if (proj?.status === 'archived') fail('PROJECT_ARCHIVED', `项目 ${cur.projectId} 已归档，不能写入`)
    }
    const target = input.status
    if (target === undefined || target === null) fail('VALIDATION', 'transition 需要 status')
    if (typeof target !== 'string') fail('VALIDATION', 'status 必须是字符串')
    if (!KIND_STATUS[cur.kind].includes(target)) fail('INVALID_STATUS', `${cur.kind} 不支持状态 ${target}`)
    if (target === cur.status) fail('INVALID_TRANSITION', `状态已经是 ${target}`)
    // decision / change: only a human may approve or reject; terminal states never change again
    if (APPROVAL_KINDS.has(cur.kind)) {
      if (cur.status !== 'pending') fail('INVALID_TRANSITION', '审批已结束，状态不可再变更')
      if (actor !== 'user') fail('APPROVAL_REQUIRED', '只有 actor=user 的人工审批才能批准或拒绝')
    }
    if (cur.kind === 'inbox' && target === 'closed') fail('INVALID_TRANSITION', '收集箱记录请用 convert 转为任务或事项')
    if (cur.kind === 'task') {
      if (cur.status === 'done' && target !== 'todo') fail('INVALID_TRANSITION', '已完成任务只能重新打开（todo）')
      if (cur.status === 'todo' && target === 'review') fail('INVALID_TRANSITION', '待开始任务需先进入进行中（doing）')
      if (cur.status === 'review' && target === 'doing') fail('INVALID_TRANSITION', '待验收任务只能验收通过或重新打开')
      if (cur.status === 'review' && target === 'todo') fail('INVALID_TRANSITION', '待验收任务只能验收通过或回到进行中')
      // acceptance (review -> done) is a human decision only
      if (cur.status === 'review' && target === 'done') {
        if (actor !== 'user') fail('APPROVAL_REQUIRED', '任务验收（review → done）仅限 actor=user 人工确认')
        // every subtask must be accepted before the parent can be accepted
        const children = db.prepare("SELECT id, status FROM records WHERE kind = 'task' AND parent_id = ? AND id != ? AND deleted_at IS NULL").all(cur.id, cur.id)
        const pending = children.filter(c => c.status !== 'done')
        if (pending.length) {
          fail('SUBTASKS_NOT_DONE', `子任务尚未全部完成：${pending.map(c => c.id).join(', ')}`, { blocking: pending.map(c => c.id) })
        }
        // and predecessors must be done (unchanged rule)
        for (const dep of cur.dependsOn ?? []) {
          const d = stmt.get.get(dep)
          if (!d || d.kind !== 'task' || d.status !== 'done') fail('DEPENDENCY_NOT_DONE', `前置任务 ${dep} 尚未完成`)
        }
        // a task cannot be accepted into a matter that was already closed
        if (cur.matterId) {
          const m = stmt.get.get(cur.matterId)
          if (m?.status === 'closed') fail('INVALID_REFERENCE', `关联事项 ${cur.matterId} 已关闭`)
        }
      }
      // reopening or un-accepting a task whose parent task was already accepted would leave
      // an accepted parent with an unfinished child; require reopening the parent first
      if (cur.parentId && ['todo', 'doing'].includes(target)) {
        const parent = stmt.get.get(cur.parentId)
        if (parent && parent.kind === 'task' && parent.status === 'done') {
          fail('INVALID_REFERENCE', `父任务 ${cur.parentId} 已验收，请先重新打开父任务`)
        }
      }
      // a child task linked to a closed matter cannot be reopened/moved: the matter is closed
      if (cur.matterId) {
        const m = stmt.get.get(cur.matterId)
        if (m?.status === 'closed') fail('INVALID_REFERENCE', `关联事项 ${cur.matterId} 已关闭，不能变更其子任务状态`)
      }
    }
    // matter closure: linked open tasks / followups block closing; closed matters cannot be reopened
    // while any child task/followup is still open (children are read-only until the matter is reopened)
    if (['followup', 'risk', 'issue', 'requirement', 'delivery', 'activity', 'milestone', 'log', 'meeting', 'report', 'asset'].includes(cur.kind) && cur.matterId) {
      const m = stmt.get.get(cur.matterId)
      if (m?.status === 'closed') fail('INVALID_REFERENCE', `关联事项 ${cur.matterId} 已关闭，不能变更其关联记录状态`)
    }
    if (cur.kind === 'matter') {
      const linked = stmt.byMatter.all(cur.id, cur.id)
      if (target === 'closed') {
        const open = linked.filter(r => (r.kind === 'task' && r.status !== 'done') || (r.kind === 'followup' && r.status !== 'closed'))
        if (open.length) fail('MATTER_BLOCKED', `事项仍有未闭环关联记录：${open.map(r => r.id).join(', ')}`, { blocking: open.map(r => r.id) })
      } else if (cur.status === 'closed' && target === 'open') {
        const open = linked.filter(r => (r.kind === 'task' && r.status !== 'done') || (r.kind === 'followup' && r.status !== 'closed'))
        if (open.length) fail('MATTER_BLOCKED', `事项重开前需先完成关联记录：${open.map(r => r.id).join(', ')}`, { blocking: open.map(r => r.id) })
      }
    }
    const from = cur.status
    const prevVersion = cur.version
    cur.status = target
    cur.version = prevVersion + 1
    const now = nowIso()
    cur.meta = { ...cur.meta, lastEvent: { type: `${cur.kind}.${target}`, at: now, from, to: target } }
    updateRecord(cur, prevVersion, now)
    traceAppend(cur.id, 'transition', actor, now, { from, to: target, refs: [] })
    return { record: getRecord(cur.id) }
  }

  function opConvert(input, actor) {
    const cur = existingRecord(input)
    checkVersion(input, cur.version)
    if (cur.kind !== 'inbox') fail('VALIDATION', '只有 inbox 记录可以转换')
    const kind = input.kind
    if (kind !== 'task' && kind !== 'matter') fail('VALIDATION', 'convert 的 kind 只能是 task 或 matter')
    if (cur.status !== 'open') fail('INVALID_TRANSITION', '已关闭收集箱记录不可转换')
    const projectId = input.projectId ?? cur.projectId
    if (!projectId) fail('VALIDATION', '转换必须指定 projectId')
    checkId(projectId, 'projectId')
    if (input.record !== undefined && !isObject(input.record)) fail('VALIDATION', 'record 必须是对象')
    const extra = input.record ?? {}
    for (const key of Object.keys(extra)) {
      if (key !== 'title' && key !== 'detail') fail('VALIDATION', `convert 的 record 仅支持 title/detail，收到 ${key}`)
    }
    const next = {
      ...cur,
      kind,
      status: kind === 'task' ? 'todo' : 'open',
      projectId,
    }
    next.title = has(extra, 'title') ? checkTitle(extra.title) : cur.title
    if (has(extra, 'detail')) {
      const detail = checkOptionalText(extra.detail, 'detail')
      if (detail === null) delete next.detail
      else next.detail = detail
    }
    validateGraph(next)
    const prevVersion = cur.version
    next.version = prevVersion + 1
    const now = nowIso()
    updateRecord(next, prevVersion, now)
    traceAppend(cur.id, 'convert', actor, now, { from: 'inbox', to: kind, projectId: next.projectId, refs: refsOf(next) })
    return { record: getRecord(cur.id) }
  }

  function opTrash(input, actor) {
    const restore = input.op.endsWith('Restore')
    const kind = input.op.startsWith('task') ? 'task' : 'milestone'
    const label = kind === 'task' ? '任务' : '里程碑'
    const id = checkId(input.id, 'id')
    const rec = rowToRecord(stmt.getIncludingDeleted.get(id))
    if (!rec) fail('NOT_FOUND', `${label}不存在`)
    if (rec.kind !== kind) fail('VALIDATION', `只能删除或恢复${label}`)
    if (!Number.isInteger(input.version)) fail('VALIDATION', `删除或恢复${label}必须提供当前 version`)
    checkVersion(input, rec.version)
    if (restore !== Boolean(rec.deletedAt)) fail('INVALID_STATUS', restore ? `${label}不在回收站` : `${label}已在回收站`)
    if (getRecord(rec.projectId)?.status === 'archived') fail('PROJECT_ARCHIVED', '请先恢复已归档的项目')
    if (restore) {
      if (kind === 'task') {
        for (const ref of [rec.parentId, ...(rec.dependsOn ?? []), rec.meta?.milestoneId]) {
          if (!ref) continue
          const linked = stmt.getIncludingDeleted.get(ref)
          if (linked?.deleted_at) fail('INVALID_REFERENCE', `请先恢复关联${linked.kind === 'milestone' ? '里程碑' : '任务'}「${linked.title}」`)
        }
      }
      validateGraph(rec)
      if (kind === 'task' && rec.parentId && rec.status !== 'done' && getRecord(rec.parentId).status === 'done') {
        fail('INVALID_REFERENCE', '请先重新打开已验收的父任务')
      }
    } else {
      const blocker = db.prepare(`SELECT kind, title FROM records WHERE deleted_at IS NULL AND (
        parent_id = $id OR EXISTS (SELECT 1 FROM json_each(depends_on) WHERE value = $id)
        OR (kind = 'task' AND json_extract(meta, '$.milestoneId') = $id)
        OR (kind = 'rule' AND (json_extract(meta, '$.trigger.recordId') = $id OR json_extract(meta, '$.action.target') = $id))
      ) LIMIT 1`).get({ $id: id })
      if (blocker && kind === 'milestone') fail('MILESTONE_IN_USE', `请先解除${blocker.kind === 'rule' ? '规则' : '任务'}「${blocker.title}」与该里程碑的关联`)
      if (blocker) fail('TASK_IN_USE', `请先解除「${blocker.title}」对该任务的引用`)
    }
    const now = nowIso()
    db.prepare('UPDATE records SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?')
      .run(restore ? null : now, now, id, rec.version)
    traceAppend(id, input.op, actor, now, { refs: refsOf(rec) })
    return { record: rowToRecord(stmt.getIncludingDeleted.get(id)) }
  }

  function opProjectDelete(input) {
    const project = existingRecord(input)
    if (project.kind !== 'project') fail('VALIDATION', '只能删除项目')
    if (!Number.isInteger(input.version)) fail('VALIDATION', '删除项目必须提供当前 version')
    checkVersion(input, project.version)
    if (project.status !== 'archived') fail('INVALID_STATUS', '请先归档项目再删除')
    if (input.confirmTitle !== project.title) fail('VALIDATION', '请输入完整项目名称确认删除')
    const { id } = project
    const { count } = db.prepare('SELECT count(*) AS count FROM records WHERE project_id = ?').get(id)
    if (count !== input.expectedRecordCount) fail('VERSION_CONFLICT', '项目关联记录已变化，请刷新后重新确认')

    // A record may have moved between projects. Do not orphan links from surviving records.
    const scope = 'WITH doomed AS (SELECT id FROM records WHERE id = $id OR project_id = $id)'
    const external = db.prepare(`${scope} SELECT id FROM records WHERE id NOT IN doomed AND (
      parent_id IN doomed OR matter_id IN doomed OR EXISTS (
        SELECT 1 FROM json_each(depends_on) WHERE value IN doomed)) LIMIT 1`).get({ $id: id })
    if (external) fail('INVALID_REFERENCE', `请先解除外部记录 ${external.id} 对项目内记录的引用`)

    // Keep idempotency keys, but never replay deleted data or recreate it on a late retry.
    db.prepare(`${scope} UPDATE request_log SET result = 'null' WHERE
      json_extract(result, '$.record.id') IN doomed OR json_extract(result, '$.record.projectId') = $id
      OR EXISTS (SELECT 1 FROM json_each(result, '$.records')
        WHERE json_extract(value, '$.id') IN doomed OR json_extract(value, '$.projectId') = $id)`
    ).run({ $id: id })
    db.prepare(`${scope} DELETE FROM trace WHERE record_id IN doomed`).run({ $id: id })
    db.prepare('DELETE FROM records WHERE id = ? OR project_id = ?').run(id, id)
    return { deletedProjectId: id, deletedRecordCount: count }
  }

  function opGroupCreate(input) {
    checkGroupsVersion(input)
    const title = checkGroupTitle(input.title)
    const now = nowIso()
    stmt.groupInsert.run(randomUUID(), title, stmt.groupNextOrder.get().next, now, now)
    bumpGroupsVersion()
    return groupsState()
  }

  function opGroupRename(input) {
    checkGroupsVersion(input)
    const row = requireGroup(input.id)
    const title = checkGroupTitle(input.title, row.id)
    stmt.groupRename.run(title, nowIso(), row.id)
    bumpGroupsVersion()
    return groupsState()
  }

  function opGroupDelete(input, actor) {
    checkGroupsVersion(input)
    const row = requireGroup(input.id)
    if (!Array.isArray(input.expectedProjectIds)) {
      fail('VALIDATION', 'expectedProjectIds 必填，必须是当前源组全部项目 ID 的数组')
    }
    const expected = new Set()
    for (const projectId of input.expectedProjectIds) {
      checkId(projectId, 'expectedProjectIds 元素')
      if (expected.has(projectId)) fail('VALIDATION', 'expectedProjectIds 不允许重复项目 ID')
      expected.add(projectId)
    }
    if (input.targetGroupId !== undefined && input.targetGroupId !== null && typeof input.targetGroupId !== 'string') {
      fail('VALIDATION', 'targetGroupId 必须是字符串')
    }
    const targetGroupId = typeof input.targetGroupId === 'string' ? input.targetGroupId : ''
    if (input.newGroupTitle !== undefined && input.newGroupTitle !== null && typeof input.newGroupTitle !== 'string') {
      fail('VALIDATION', 'newGroupTitle 必须是字符串')
    }
    const newGroupTitle = typeof input.newGroupTitle === 'string' ? input.newGroupTitle : ''
    let createsGroup = false
    let checkedNewGroupTitle = ''
    if (newGroupTitle !== '') {
      if (targetGroupId !== '') fail('VALIDATION', 'targetGroupId 与 newGroupTitle 不能同时指定')
      checkedNewGroupTitle = checkGroupTitle(newGroupTitle)
      createsGroup = true
    }
    let destination = { id: '', title: '未分组' }
    if (newGroupTitle !== '') {
      destination = { id: '', title: checkedNewGroupTitle }
    } else if (targetGroupId !== '') {
      if (targetGroupId === row.id) fail('VALIDATION', 'targetGroupId 不能是正在删除的源分组')
      checkId(targetGroupId, 'targetGroupId')
      const target = stmt.groupGet.get(targetGroupId)
      if (!target) fail('INVALID_REFERENCE', `targetGroupId ${targetGroupId} 不是存在的分组`)
      destination = { id: target.id, title: target.title }
    }
    // The caller's snapshot must match the current members exactly (archived projects included).
    const affectedProjects = stmt.groupProjects.all(row.id).map(project => project.id)
    if (affectedProjects.length !== expected.size || affectedProjects.some(id => !expected.has(id))) {
      fail('VERSION_CONFLICT', '分组成员已变化，请刷新分组后重试', { groupId: row.id })
    }
    const now = nowIso()
    let movedProjects
    if (createsGroup) {
      destination.id = randomUUID()
      stmt.groupInsert.run(destination.id, destination.title, stmt.groupNextOrder.get().next, now, now)
    }
    stmt.groupDelete.run(row.id)
    if (affectedProjects.length > 0) movedProjects = []
    for (const projectId of affectedProjects) {
      const cur = getRecord(projectId)
      const prevVersion = cur.version
      cur.groupId = destination.id
      cur.version = prevVersion + 1
      // A group migration must not rewrite business updatedAt, and must not touch status/meta/archive state.
      updateRecord(cur, prevVersion, now, cur.updatedAt)
      traceAppend(cur.id, 'update', actor, now, {
        fields: ['groupId'],
        from: cur.status,
        to: cur.status,
        refs: refsOf(cur),
        fromGroupId: row.id,
        toGroupId: destination.id,
        fromGroupTitle: row.title,
        toGroupTitle: destination.title,
      })
      movedProjects.push({ id: cur.id, version: cur.version, groupId: destination.id })
    }
    stmt.groupAll.all().forEach((group, index) => stmt.groupMove.run(index, now, group.id))
    bumpGroupsVersion()
    const state = groupsState()
    return movedProjects ? { ...state, movedProjects } : state
  }

  function opGroupReorder(input) {
    checkGroupsVersion(input)
    if (!Array.isArray(input.groupIds)) fail('VALIDATION', 'groupIds 必须是分组 ID 数组')
    const existing = new Set(stmt.groupAll.all().map(group => group.id))
    const ordered = new Set()
    for (const id of input.groupIds) {
      checkId(id, 'groupIds 元素')
      if (ordered.has(id)) fail('VALIDATION', 'groupIds 不允许重复的分组 ID')
      if (!existing.has(id)) fail('INVALID_REFERENCE', `groupIds 引用了不存在的分组 ${id}`)
      ordered.add(id)
    }
    if (ordered.size !== existing.size) {
      const missing = [...existing].filter(id => !ordered.has(id))
      fail('VALIDATION', `groupIds 必须完整包含当前所有分组，缺少：${missing.join(', ')}`)
    }
    const now = nowIso()
    input.groupIds.forEach((id, index) => stmt.groupMove.run(index, now, id))
    bumpGroupsVersion()
    return groupsState()
  }

  // ---- request fingerprint ----

  /**
   * Stable hash of the meaningful request content, so that reusing one requestId for a
   * different payload is rejected while an identical retry still replays the first result.
   * Read requests also include the matched record ids (the result of the read).
   */
  function fingerprintOf(input, result) {
    const norm = {}
    if (input.op === 'create') {
      norm.record = canonicalRecord(input.record)
    } else if (input.op === 'update') {
      norm.id = input.id ?? null
      norm.version = input.version ?? null
      norm.record = canonicalRecord(input.record)
    } else if (input.op === 'transition') {
      norm.id = input.id ?? null
      norm.version = input.version ?? null
      norm.status = input.status ?? null
    } else if (input.op === 'convert') {
      norm.id = input.id ?? null
      norm.version = input.version ?? null
      norm.kind = input.kind ?? null
      norm.projectId = input.projectId ?? null
      norm.record = input.record === undefined ? null : canonicalRecord(input.record)
    } else if (trashOps.includes(input.op)) {
      norm.id = input.id
      norm.version = input.version
    } else if (input.op === 'projectDelete') {
      norm.id = input.id
      norm.version = input.version
      norm.confirmTitle = input.confirmTitle
      norm.expectedRecordCount = input.expectedRecordCount
    } else if (input.op === 'groupCreate') {
      norm.groupsVersion = input.groupsVersion ?? null
      norm.title = input.title ?? null
    } else if (input.op === 'groupRename') {
      norm.groupsVersion = input.groupsVersion ?? null
      norm.id = input.id ?? null
      norm.title = input.title ?? null
    } else if (input.op === 'groupDelete') {
      norm.groupsVersion = input.groupsVersion ?? null
      norm.id = input.id ?? null
      norm.expectedProjectIds = Array.isArray(input.expectedProjectIds) ? [...input.expectedProjectIds].sort() : (input.expectedProjectIds ?? null)
      norm.targetGroupId = input.targetGroupId ?? ''
      norm.newGroupTitle = input.newGroupTitle ?? ''
    } else if (input.op === 'groupReorder') {
      norm.groupsVersion = input.groupsVersion ?? null
      norm.groupIds = input.groupIds ?? null
    } else {
      const f = isObject(input.filters) ? input.filters : {}
      if (input.includeDeleted === true) norm.includeDeleted = true
      norm.kind = (input.kind ?? f.kind) ?? null
      norm.status = (input.status ?? f.status) ?? null
      norm.projectId = has(input, 'projectId') ? input.projectId : (f.projectId ?? null)
      if (input.op === 'search') norm.query = typeof input.query === 'string' ? input.query.trim() : input.query ?? null
      norm.ids = Array.isArray(result?.records) ? result.records.map(r => r.id) : null
    }
    return createHash('sha256').update(JSON.stringify(canonicalize(norm))).digest('hex')
  }

  function canonicalRecord(record) {
    if (!isObject(record)) return record ?? null
    const out = {}
    for (const key of Object.keys(record).sort()) out[key] = canonicalize(record[key])
    return out
  }

  function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize)
    if (isObject(value)) {
      const out = {}
      for (const key of Object.keys(value).sort()) if (value[key] !== undefined) out[key] = canonicalize(value[key])
      return out
    }
    return value
  }

  // ---- reads ----

  function filterRecords(input) {
    const f = isObject(input.filters) ? input.filters : {}
    const kind = input.kind ?? f.kind ?? null
    const status = input.status ?? f.status ?? null
    const projectId = has(input, 'projectId') ? input.projectId : f.projectId
    const projectNone = projectId === '__none__'
    return allRecords(input.includeDeleted === true).filter(r => {
      if (kind !== null && kind !== undefined && r.kind !== kind) return false
      if (status !== null && status !== undefined && r.status !== status) return false
      if (projectId !== undefined && projectId !== null && projectId !== '__none__' && r.projectId !== projectId && r.id !== projectId) return false
      if (projectNone && r.projectId !== undefined) return false
      return true
    })
  }

  function opSnapshot(input) {
    const records = filterRecords(input)
    if (input.trace) for (const r of records) r.trace = readTrace(r.id)
    return { records, ...groupsState() }
  }

  function opSearch(input) {
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : ''
    if (!query) fail('VALIDATION', 'search 需要非空 query')
    const records = filterRecords(input).filter(r => haystack(r).includes(query))
    return { records, ...groupsState() }
  }

  function haystack(r) {
    const parts = [r.kind, r.title, r.status, r.detail, r.due, r.id]
    if (r.meta) parts.push(JSON.stringify(r.meta))
    return parts.filter(Boolean).join('\n').toLowerCase()
  }

  function runOp(input) {
    if (!isObject(input)) fail('VALIDATION', 'input 必须是对象')
    if (typeof input.op !== 'string' || !OPS.has(input.op)) fail('VALIDATION', `op 必须是 ${[...OPS].join(' ')} 之一`)
    const actor = actorOf(input)
    if (trashOps.includes(input.op)) return opTrash(input, actor)
    switch (input.op) {
      case 'snapshot': return opSnapshot(input)
      case 'search': return opSearch(input)
      case 'create': return opCreate(input, actor)
      case 'update': return opUpdate(input, actor)
      case 'transition': return opTransition(input, actor)
      case 'convert': return opConvert(input, actor)
      case 'projectDelete': return opProjectDelete(input)
      case 'groupCreate': return opGroupCreate(input)
      case 'groupRename': return opGroupRename(input)
      case 'groupDelete': return opGroupDelete(input, actor)
      case 'groupReorder': return opGroupReorder(input)
      default: fail('VALIDATION', `op 必须是 ${[...OPS].join(' ')} 之一`)
    }
  }

  function replayRequest(input, requestId) {
    const prev = stmt.reqGet.get(requestId)
    if (!prev) return { found: false }
    if (prev.op !== input.op) fail('REQUEST_CONFLICT', `requestId ${requestId} 已用于 ${prev.op} 操作`)
    const previous = JSON.parse(prev.result)
    if (previous === null) fail('REQUEST_CONFLICT', '原请求涉及已永久删除的项目，无法重放')
    if (prev.req_hash === null || prev.req_hash === undefined) {
      // legacy row without a fingerprint: verify against the stored request shape
      // cannot be reconstructed, so treat as identical only when op matches
      return { found: true, result: previous }
    }
    const fingerprint = fingerprintOf(input, previous)
    if (fingerprint !== prev.req_hash) fail('REQUEST_CONFLICT', `requestId ${requestId} 已被另一份请求内容使用（同 op 不同内容）`)
    return { found: true, result: previous }
  }

  function dispatch(input) {
    if (closed) fail('STORE_CLOSED', 'store 已关闭')
    if (!isObject(input)) fail('VALIDATION', 'input 必须是对象')
    if (input.op === 'projectDelete' && actorOf(input) !== 'user') fail('APPROVAL_REQUIRED', '永久删除项目仅限人工确认')
    let requestId = null
    if (has(input, 'requestId') && input.requestId !== undefined && input.requestId !== null) {
      if (typeof input.requestId !== 'string' || !input.requestId.trim() || input.requestId.length > REQUEST_ID_MAX) {
        fail('VALIDATION', 'requestId 必须是非空字符串')
      }
      requestId = input.requestId
    }
    const readOnly = input.op === 'snapshot' || input.op === 'search'
    // A cached read must not insert a pre-deletion snapshot after the deletion commits.
    if (readOnly && !requestId) return readTransaction(() => runOp(input))
    return transaction(() => {
      if (requestId) {
        const prev = replayRequest(input, requestId)
        if (prev.found) return prev.result
      }
      const result = runOp(input)
      if (requestId) {
        const fingerprint = fingerprintOf(input, result)
        stmt.reqInsert.run(requestId, input.op, JSON.stringify(result), nowIso(), fingerprint)
      }
      return result
    })
  }

  function close() {
    if (closed) return
    closed = true
    db.close()
  }

  return { dispatch, close }
}
