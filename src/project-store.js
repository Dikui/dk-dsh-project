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
const OPS = new Set(['snapshot', 'create', 'update', 'transition', 'convert', 'search'])
const RECORD_INPUT_FIELDS = new Set(['title', 'kind', 'projectId', 'ownerId', 'status', 'due', 'detail', 'matterId', 'parentId', 'dependsOn', 'members', 'meta'])
const IMMUTABLE_FIELDS = new Set(['id', 'version', 'createdAt', 'updatedAt'])
const NULLABLE = ['projectId', 'ownerId', 'matterId', 'parentId', 'due', 'detail', 'dependsOn', 'members', 'meta']
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/
const ID_MAX = 128
const TEXT_MAX = 100000
const ARRAY_MAX = 500
const REQUEST_ID_MAX = 200

const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const nowIso = () => new Date().toISOString()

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
  if (r.owner_id != null) rec.ownerId = r.owner_id
  rec.status = r.status
  if (r.due != null) rec.due = r.due
  if (r.detail != null) rec.detail = r.detail
  if (r.matter_id != null) rec.matterId = r.matter_id
  if (r.parent_id != null) rec.parentId = r.parent_id
  if (r.depends_on != null) rec.dependsOn = JSON.parse(r.depends_on)
  if (r.members != null) rec.members = JSON.parse(r.members)
  if (r.meta != null) rec.meta = JSON.parse(r.meta)
  rec.createdAt = r.created_at
  rec.updatedAt = r.updated_at
  return rec
}

function refsOf(rec) {
  const refs = []
  for (const key of ['projectId', 'ownerId', 'matterId', 'parentId']) if (rec[key]) refs.push(rec[key])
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
`

/**
 * Create the project store.
 * @param {{ root: string }} options root must be an absolute directory path.
 */
export function createProjectStore({ root } = {}) {
  if (typeof root !== 'string' || !isAbsolute(root)) fail('INVALID_ROOT', 'root 必须是绝对目录路径')
  mkdirSync(root, { recursive: true })
  const db = new DatabaseSync(join(root, 'project-store.sqlite'))
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  db.exec(SCHEMA)
  const reqCols = db.prepare('PRAGMA table_info(request_log)').all().map(c => c.name)
  if (!reqCols.includes('req_hash')) db.exec('ALTER TABLE request_log ADD COLUMN req_hash TEXT')
  let closed = false
  let txDepth = 0

  const stmt = {
    get: db.prepare('SELECT * FROM records WHERE id = ?'),
    insert: db.prepare(`INSERT INTO records (id, version, kind, title, project_id, owner_id, status, due, detail, matter_id, parent_id, depends_on, members, meta, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    update: db.prepare(`UPDATE records SET version = ?, kind = ?, title = ?, project_id = ?, owner_id = ?, status = ?, due = ?, detail = ?, matter_id = ?, parent_id = ?, depends_on = ?, members = ?, meta = ?, updated_at = ? WHERE id = ? AND version = ?`),
    all: db.prepare('SELECT * FROM records ORDER BY created_at, id'),
    byMatter: db.prepare('SELECT id, kind, status FROM records WHERE matter_id = ? AND id != ?'),
    trace: db.prepare('SELECT seq, op, actor, at, data FROM trace WHERE record_id = ? ORDER BY seq'),
    traceInsert: db.prepare('INSERT INTO trace (record_id, op, actor, at, data) VALUES (?, ?, ?, ?, ?)'),
    traceLast: db.prepare('SELECT seq, data FROM trace WHERE record_id = ? ORDER BY seq DESC LIMIT 1'),
    reqGet: db.prepare('SELECT op, result, req_hash FROM request_log WHERE request_id = ?'),
    reqInsert: db.prepare('INSERT INTO request_log (request_id, op, result, at, req_hash) VALUES (?, ?, ?, ?, ?)'),
  }

  function transaction(fn) {
    if (txDepth > 0) return fn()
    db.exec('BEGIN IMMEDIATE')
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

  const getRecord = id => rowToRecord(stmt.get.get(id))
  const allRecords = () => stmt.all.all().map(rowToRecord)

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

  function columnValues(rec) {
    return [
      rec.version, rec.kind, rec.title, rec.projectId ?? null, rec.ownerId ?? null, rec.status,
      rec.due ?? null, rec.detail ?? null, rec.matterId ?? null, rec.parentId ?? null,
      rec.dependsOn ? JSON.stringify(rec.dependsOn) : null,
      rec.members ? JSON.stringify(rec.members) : null,
      rec.meta ? JSON.stringify(rec.meta) : null,
    ]
  }

  function insertRecord(rec, now) {
    stmt.insert.run(rec.id, ...columnValues(rec), now, now)
  }

  function updateRecord(rec, prevVersion, now) {
    const res = stmt.update.run(...columnValues(rec), now, rec.id, prevVersion)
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
    const now = nowIso()
    const prevVersion = cur.version
    next.version = prevVersion + 1
    updateRecord(next, prevVersion, now)
    traceAppend(cur.id, 'update', actor, now, { fields: changedKeys, from: cur.status, to: next.status, refs: refsOf(next) })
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
        const children = db.prepare("SELECT id, status FROM records WHERE kind = 'task' AND parent_id = ? AND id != ?").all(cur.id, cur.id)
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
    } else {
      const f = isObject(input.filters) ? input.filters : {}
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
    return allRecords().filter(r => {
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
    return { records }
  }

  function opSearch(input) {
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : ''
    if (!query) fail('VALIDATION', 'search 需要非空 query')
    const records = filterRecords(input).filter(r => haystack(r).includes(query))
    return { records }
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
    switch (input.op) {
      case 'snapshot': return opSnapshot(input)
      case 'search': return opSearch(input)
      case 'create': return opCreate(input, actor)
      case 'update': return opUpdate(input, actor)
      case 'transition': return opTransition(input, actor)
      case 'convert': return opConvert(input, actor)
      default: fail('VALIDATION', `op 必须是 ${[...OPS].join(' ')} 之一`)
    }
  }

  function dispatch(input) {
    if (closed) fail('STORE_CLOSED', 'store 已关闭')
    if (!isObject(input)) fail('VALIDATION', 'input 必须是对象')
    let requestId = null
    if (has(input, 'requestId') && input.requestId !== undefined && input.requestId !== null) {
      if (typeof input.requestId !== 'string' || !input.requestId.trim() || input.requestId.length > REQUEST_ID_MAX) {
        fail('VALIDATION', 'requestId 必须是非空字符串')
      }
      requestId = input.requestId
    }
    const readOnly = input.op === 'snapshot' || input.op === 'search'
    const run = () => {
      let previous = null
      if (requestId) {
        const prev = stmt.reqGet.get(requestId)
        if (prev) {
          if (prev.op !== input.op) fail('REQUEST_CONFLICT', `requestId ${requestId} 已用于 ${prev.op} 操作`)
          previous = JSON.parse(prev.result)
          if (prev.req_hash === null || prev.req_hash === undefined) {
            // legacy row without a fingerprint: verify against the stored request shape
            // cannot be reconstructed, so treat as identical only when op matches
            return previous
          }
          const fingerprint = fingerprintOf(input, previous)
          if (fingerprint !== prev.req_hash) fail('REQUEST_CONFLICT', `requestId ${requestId} 已被另一份请求内容使用（同 op 不同内容）`)
          return previous
        }
      }
      const result = runOp(input)
      if (requestId) {
        const fingerprint = fingerprintOf(input, result)
        stmt.reqInsert.run(requestId, input.op, JSON.stringify(result), nowIso(), fingerprint)
      }
      return result
    }
    return readOnly ? run() : transaction(run)
  }

  function close() {
    if (closed) return
    closed = true
    db.close()
  }

  return { dispatch, close }
}
