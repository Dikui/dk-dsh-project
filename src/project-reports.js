/**
 * Project report & meeting action-item module (synchronous).
 *
 * Public API:
 *   projectReport(store, input) -> result
 *     input.op === 'report'  : build a day / week / month report. Project-scoped reports are
 *                              persisted as a `report` record (idempotent per requestId);
 *                              cross-project reports are previews unless persist:true.
 *                              input.kind 'meeting' upserts a meeting record; 'extract' is
 *                              handled like op:'extract'.
 *     input.op === 'extract' : take AI-extracted meeting action items passed EXPLICITLY by
 *                              the caller. Only a human confirmation (actor === 'user') with
 *                              confirmed:true / selected items / item.confirmed:true creates
 *                              `task` records; other actors get a preview. Deduplicated by
 *                              meeting + action key and by action text.
 *
 * The module only talks to the store through `store.dispatch(...)`, which is synchronous
 * and follows the shared record contract:
 *   dispatch({op:'snapshot'})                              -> { records: [...] }
 *   dispatch({op:'create', record, actor?, requestId?})    -> { record }
 *   dispatch({op:'update', id, version, record, actor?})   -> { record }
 *   dispatch({op:'transition', id, version, status, actor?}) -> { record }
 *
 * Record: { id, version, kind, title, projectId?, ownerId?, status, due?, detail?, matterId?,
 *           parentId?, dependsOn?, members?, meta?, createdAt, updatedAt }
 *
 * Field conventions read from record.meta (all optional):
 *   task       : meta.hours | workHours | effortHours | hoursSpent (number)
 *                meta.workLog | logs | hourEntries | timeLogs | records: [{date, hours, memberId|ownerId}]
 *                meta.doneAt | completedAt | finishedAt
 *   log        : work-log entry: meta.hours (> 0) + meta.date (YYYY-MM-DD/ISO, else createdAt)
 *                + ownerId (person) + projectId. Rule/automation logs (meta.ruleId) and logs
 *                without meta.hours are NOT work and never count in workload.
 *   risk/issue : meta.level | severity | priority (high|medium|low / 高/中/低)
 *   meeting    : meta.heldAt | time | startAt | date (or due); meta.attendees; meta.actionItems | actions
 *                meta.actionItems[i] = { id?, title|text, assigneeId|ownerId, due?, detail?, confirmed?, taskId? }
 *   followup   : meta.reason, meta.level, meta.sourceId, meta.ruleId, meta.dueAt
 */

export const REPORT_PERIODS = Object.freeze(['day', 'week', 'month'])

const PERIOD_ALIAS = {
  day: 'day', daily: 'day', '日报': 'day',
  week: 'week', weekly: 'week', '周报': 'week',
  month: 'month', monthly: 'month', '月报': 'month',
}

const DONE_TASK_STATUSES = new Set(['done'])
const ACTIVE_TASK_STATUSES = new Set(['todo', 'doing', 'review'])
const CLOSED_STATUSES = new Set(['closed', 'done', 'cancelled', 'canceled'])
const TASK_STATUSES = ['todo', 'doing', 'review', 'done']
const TASK_STATUS_ALIAS = { pending: 'todo', '未开始': 'todo', '待办': 'todo', '进行中': 'doing', '评审': 'review', '已完成': 'done', open: 'todo' }

const DEFAULT_TEMPLATES = [
  {
    id: 'standard',
    name: '标准报告',
    description: '概览 / 项目进展 / 人员工时 / 风险与逾期 / 会议与行动项 / 待跟进',
    sections: ['overview', 'projects', 'workload', 'risks', 'meetings', 'followups'],
  },
  {
    id: 'brief',
    name: '简报',
    description: '仅概览、风险与逾期、待跟进',
    sections: ['overview', 'risks', 'followups'],
  },
  {
    id: 'workload',
    name: '工时报告',
    description: '概览、人员工时、项目进展',
    sections: ['overview', 'workload', 'projects'],
  },
]

const SECTION_TITLES = {
  overview: '概览',
  projects: '项目进展',
  workload: '人员工时',
  risks: '风险与逾期',
  meetings: '会议与行动项',
  followups: '待跟进',
}

const SECTION_ALIAS = {
  summary: 'overview', 概览: 'overview', 概述: 'overview',
  project: 'projects', 项目: 'projects', 进展: 'projects', 项目进展: 'projects',
  hours: 'workload', 工时: 'workload', 人员工时: 'workload',
  risk: 'risks', overdue: 'risks', 风险: 'risks', 风险逾期: 'risks', 风险与逾期: 'risks',
  meeting: 'meetings', actionItems: 'meetings', 会议: 'meetings', 会议行动项: 'meetings', 会议与行动项: 'meetings',
  followup: 'followups', 跟进: 'followups', 待跟进: 'followups',
}

const PERIOD_LABEL = { day: '日报', week: '周报', month: '月报' }

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function fail(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function isObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function toList(v) {
  if (v == null) return []
  return Array.isArray(v) ? v : [v]
}

function num(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
  return Number.isFinite(n) ? n : null
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function mdEscape(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function hashKey(s) {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/**
 * Parse a date value: Date | epoch ms | 'YYYY-MM-DD' (local) | ISO string | {year,month,day}.
 * Returns null for empty input, throws E_DATE for invalid input.
 */
function parseDate(value, name = 'date') {
  if (value == null || value === '') return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw fail('E_DATE', `${name} 不是有效日期`)
    return new Date(value.getTime())
  }
  if (typeof value === 'number') {
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) throw fail('E_DATE', `${name} 不是有效日期`)
    return d
  }
  if (isObject(value) && value.year != null && value.month != null) {
    return new Date(value.year, value.month - 1, value.day ?? 1)
  }
  if (typeof value === 'string') {
    const s = value.trim()
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) throw fail('E_DATE', `${name} 不是有效日期`)
      return d
    }
    const d = new Date(s)
    if (Number.isNaN(d.getTime())) throw fail('E_DATE', `${name} 不是有效日期`)
    return d
  }
  throw fail('E_DATE', `${name} 不是有效日期`)
}

/** Lenient date parse for stored record values: never throws. */
function parseLoose(v) {
  try {
    return parseDate(v, 'date')
  } catch {
    return null
  }
}

function fmtDay(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/** [start, end) of the calendar period containing `ref` (local time). Week starts on Monday. */
export function periodRange(period, ref = new Date()) {
  const p = PERIOD_ALIAS[period] ?? PERIOD_ALIAS[String(period || '').toLowerCase()]
  if (!p) throw fail('E_PERIOD', `不支持的周期: ${period}`)
  const d = startOfDay(ref)
  if (p === 'day') {
    return { period: 'day', start: d, end: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) }
  }
  if (p === 'week') {
    const dow = (d.getDay() + 6) % 7
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow)
    return { period: 'week', start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7) }
  }
  const start = new Date(d.getFullYear(), d.getMonth(), 1)
  return { period: 'month', start, end: new Date(start.getFullYear(), start.getMonth() + 1, 1) }
}

function inRange(ts, start, end) {
  return ts != null && ts >= start.getTime() && ts < end.getTime()
}

function entryInRange(e, task, start, end, now) {
  if (e.date) return inRange(e.date.getTime(), start, end)
  // Undated hours (task-level meta.hours or workLog rows without a date) are counted ONLY in
  // the period that contains the task's done date when one is recorded; otherwise only in the
  // period that contains the report's "now". They are never counted again in other periods,
  // and a done date is NOT fabricated from the record's updatedAt (the store stamps it at
  // creation time, not at completion).
  const anchor = taskDoneAnchor(task) ?? now
  return inRange(anchor.getTime(), start, end)
}

/** Explicit completion date recorded on a task (doneAt/completedAt/finishedAt), or null. */
function taskDoneAnchor(task) {
  return parseLoose(task.meta?.doneAt ?? task.meta?.completedAt ?? task.meta?.finishedAt ?? null)
}

function snapshot(store) {
  if (!store || typeof store.dispatch !== 'function') throw fail('E_STORE', 'store.dispatch 不可用')
  const res = store.dispatch({ op: 'snapshot' })
  const records = Array.isArray(res) ? res : res?.records
  if (!Array.isArray(records)) throw fail('E_STORE', 'snapshot 未返回 records')
  return records.filter(r => isObject(r) && typeof r.id === 'string')
}

function dispatchWrite(store, payload) {
  let res
  try {
    res = store.dispatch(payload)
  } catch (err) {
    if (err && typeof err.code === 'string') throw err
    throw fail('E_STORE', `${payload.op} 失败: ${err?.message || err}`)
  }
  const record = res?.record ?? (res && typeof res.id === 'string' ? res : null)
  if (!record) throw fail('E_STORE', `${payload.op} 未返回 record`)
  return record
}

function stripUndefined(obj) {
  if (!isObject(obj)) return obj
  const out = {}
  for (const k of Object.keys(obj)) if (obj[k] !== undefined) out[k] = stripUndefined(obj[k])
  return out
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

function normalizeSectionName(s) {
  const key = String(s).trim()
  return SECTION_ALIAS[key] ?? key
}

function normalizeTemplate(t, fallbackId) {
  if (typeof t === 'string') return { id: t, name: t, sections: DEFAULT_TEMPLATES[0].sections.slice() }
  if (!isObject(t)) return null
  const sections = toList(t.sections ?? t.layout).map(normalizeSectionName).filter(Boolean)
  return {
    id: String(t.id ?? fallbackId ?? t.name ?? 'custom'),
    name: String(t.name ?? t.title ?? t.id ?? '自定义模板'),
    ...(t.description != null ? { description: String(t.description) } : {}),
    sections: sections.length ? sections : DEFAULT_TEMPLATES[0].sections.slice(),
    ...(t.opening != null ? { opening: String(t.opening) } : {}),
    ...(t.closing != null ? { closing: String(t.closing) } : {}),
  }
}

/**
 * Resolve template from (in order): builtin id/name, input.templates, stored report-template
 * records, raw template object, input.sections. Unknown string ids fall back to 'standard'.
 */
function resolveTemplate(input) {
  const specs = [input.template, input.templateId].filter(v => v != null)
  for (const spec of specs) {
    const key = String(spec).toLowerCase()
    const builtin = DEFAULT_TEMPLATES.find(t => t.id === key || t.name === spec)
    if (builtin) return { ...builtin, sections: builtin.sections.slice(), builtin: true }
  }
  for (const spec of specs) {
    const found = toList(input.templates).map((t, i) => normalizeTemplate(t, `tpl-${i}`))
      .find(t => t && (t.id === spec || t.name === spec))
    if (found) return { ...found, builtin: false }
  }
  for (const spec of specs) {
    if (isObject(spec)) {
      const tpl = normalizeTemplate(spec)
      if (tpl) return { ...tpl, builtin: false }
    }
  }
  if (input.sections != null) {
    const sections = toList(input.sections).map(normalizeSectionName).filter(Boolean)
    if (sections.length) return { id: 'custom', name: '自定义', sections }
  }
  const fallback = DEFAULT_TEMPLATES[0]
  return { ...fallback, sections: fallback.sections.slice(), builtin: true, unknownTemplate: specs.length ? String(specs[0]) : null }
}

// ---------------------------------------------------------------------------
// Record field conventions
// ---------------------------------------------------------------------------

function riskLevelOf(r) {
  const raw = r.meta?.level ?? r.meta?.severity ?? r.meta?.riskLevel ?? r.meta?.priority ?? r.severity ?? r.priority ?? ''
  const lvl = String(raw).toLowerCase()
  if (['high', 'critical', '高', '高优先级', 'urgent', 'p0', 'p1'].includes(lvl)) return 'high'
  if (['medium', 'mid', '中', '中优先级', 'p2'].includes(lvl)) return 'medium'
  if (['low', '低', '低优先级', 'p3'].includes(lvl)) return 'low'
  return 'normal'
}

function rankLevel(l) {
  return l === 'high' ? 3 : l === 'medium' ? 2 : l === 'low' ? 1 : 0
}

function dueOf(r) {
  const d = parseLoose(r.due ?? r.meta?.dueAt ?? r.meta?.dueDate ?? null)
  return d ? d.getTime() : null
}

function isClosed(r) {
  return CLOSED_STATUSES.has(String(r.status || '').toLowerCase())
}

function daysSince(nowMs, d) {
  // calendar-day difference in local time
  const a = startOfDay(new Date(nowMs))
  const b = startOfDay(new Date(d))
  return Math.max(1, Math.round((a.getTime() - b.getTime()) / 86400000))
}

function taskDoneAt(task) {
  const d = parseLoose(task.meta?.doneAt ?? task.meta?.completedAt ?? task.meta?.finishedAt ?? null)
  if (d) return d
  if (DONE_TASK_STATUSES.has(String(task.status || '').toLowerCase())) return parseLoose(task.updatedAt)
  return null
}

function peopleOf(task) {
  const set = new Set()
  if (task.ownerId) set.add(String(task.ownerId))
  for (const m of toList(task.meta?.assignees ?? task.meta?.assigneeIds ?? task.assigneeId ?? task.meta?.assigneeId)) if (m) set.add(String(m))
  return set
}

/**
 * Work entries of a task. Returns [{hours, date:Date|null, memberId:string|null}].
 * If meta.workLog exists it is authoritative; otherwise meta.hours is attributed to the
 * task owner (or split evenly between assignees) with no date. Undated hours are anchored
 * to ONE period only (done date if recorded, else "now") — see entryInRange.
 */
function workEntries(task) {
  const meta = task.meta || {}
  const log = meta.workLog
  const totalHours = num(meta.hours)
  // no hours at all → nothing to attribute (and never treat a rule/log record as work)
  if (totalHours == null && !Array.isArray(log)) return []
  const out = []
  if (Array.isArray(log)) {
    for (const e of log) {
      if (!isObject(e)) continue
      const h = num(e.hours)
      if (h == null || h <= 0) continue
      const date = parseLoose(e.date ?? null)
      const memberId = e.memberId != null ? String(e.memberId) : null
      out.push({ hours: h, date, memberId })
    }
  }
  // task-level hours not covered by workLog entries are attributed without a date
  const logged = out.reduce((sum, e) => sum + e.hours, 0)
  if (totalHours != null && totalHours > logged + 1e-9) {
    out.push({ hours: totalHours - logged, date: null, memberId: null })
  } else if (totalHours != null && totalHours > 0 && out.length === 0) {
    out.push({ hours: totalHours, date: null, memberId: null })
  }
  return out
}

/**
 * Work log record (`kind:'log'`, e.g. a 工作日志): meta.hours is the worked amount and
 * meta.date (or the record's createdAt) is the day it belongs to. Logs without hours
 * (rule/silence logs) are not work and are ignored; a log is attributed to ONE date only,
 * so it can never be counted in two reporting periods.
 */
function logWorkEntry(r) {
  const meta = r.meta || {}
  // Only work-log entries carry meta.hours. Rule / automation logs (meta.ruleId) are never work,
  // even if a stray number sneaks into meta — they must not inflate workload.
  if (meta.ruleId != null || meta.ruleAction != null) return null
  const h = num(meta.hours)
  if (h == null || h <= 0) return null
  const date = parseLoose(meta.date ?? meta.day ?? null) ?? parseLoose(r.createdAt ?? null)
  return { recordId: r.id, hours: h, date, memberId: r.ownerId != null ? String(r.ownerId) : null, projectId: r.projectId ?? null }
}

/** Hours of a work log (or task) that fall in [start, end): dated entries by date, undated never. */
function inRangeHours(entry, start, end) {
  return entry.date && inRange(entry.date.getTime(), start, end) ? entry.hours : 0
}

/** Work-log rows of a record set that belong to [start, end), with their title for display. */
function workLogRows(records, start, end) {
  const rows = []
  for (const r of records) {
    if (r.kind !== 'log') continue
    const e = logWorkEntry(r)
    if (!e || !inRangeHours(e, start, end)) continue
    rows.push({ id: r.id, title: r.title, hours: e.hours, memberId: e.memberId ?? 'unassigned', projectId: e.projectId, date: e.date.toISOString(), dateLabel: fmtDay(e.date) })
  }
  return rows
}

/**
 * Meeting action items: meeting.meta.actionItems (or actions). Each item is normalized to
 * { key, title, ownerId, assigneeId, due, detail, done, confirmed, taskId }.
 */
export function meetingActionItems(meeting) {
  const meta = meeting?.meta || {}
  const raw = Array.isArray(meta.actionItems) ? meta.actionItems
    : Array.isArray(meta.actions) ? meta.actions
      : Array.isArray(meeting?.actionItems) ? meeting.actionItems : []
  return raw.map((a, i) => {
    if (typeof a === 'string') {
      const title = a.trim()
      return title ? { key: `t-${hashKey(title)}`, title, index: i, done: false, confirmed: false, taskId: null } : null
    }
    const o = isObject(a) ? a : {}
    const title = String(o.title ?? o.text ?? o.content ?? o.summary ?? o.name ?? '').trim()
    if (!title) return null
    const ownerId = o.ownerId ?? o.assigneeId ?? o.assignee ?? o.owner ?? null
    return {
      ...o,
      key: String(o.key ?? o.id ?? `t-${hashKey(title)}`),
      title,
      index: i,
      ownerId,
      assigneeId: o.assigneeId ?? ownerId,
      due: o.due ?? o.dueDate ?? o.dueAt ?? null,
      done: o.done === true || o.status === 'done',
      confirmed: o.confirmed === true || o.status === 'approved' || o.status === 'created',
      taskId: o.taskId ?? null,
    }
  }).filter(Boolean)
}

function meetingTime(meeting) {
  const m = meeting.meta || {}
  return parseLoose(m.heldAt ?? m.time ?? m.startAt ?? m.date ?? m.start ?? meeting.due ?? null)
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

function computeStats(records, range, now) {
  const { start, end } = range
  const nowMs = now.getTime()
  const byKind = k => records.filter(r => r.kind === k)
  const projectRecords = byKind('project')
  const tasks = byKind('task')
  const workLogs = byKind('log')
  const matters = byKind('matter')
  const risks = byKind('risk')
  const issues = byKind('issue')
  const milestones = byKind('milestone')
  const meetings = byKind('meeting')
  const followups = byKind('followup')
  const decisions = byKind('decision')
  const deliveries = byKind('delivery')

  const projectIds = new Set([...projectRecords.map(p => p.id), ...[...tasks, ...matters, ...risks, ...issues, ...milestones, ...meetings, ...followups, ...deliveries].map(r => r.projectId).filter(Boolean)])

  // overview
  const taskCounts = { total: tasks.length, todo: 0, doing: 0, review: 0, done: 0, other: 0 }
  let completedInPeriod = 0
  const activeTasks = []
  for (const t of tasks) {
    const st = String(t.status || '').toLowerCase()
    if (st in taskCounts) taskCounts[st] += 1
    else taskCounts.other += 1
    if (DONE_TASK_STATUSES.has(st)) {
      const doneAt = taskDoneAt(t)
      if (doneAt && inRange(doneAt.getTime(), start, end)) completedInPeriod += 1
    }
    if (ACTIVE_TASK_STATUSES.has(st)) activeTasks.push(t)
  }
  const createdInPeriod = kinds => records.filter(r => kinds.includes(r.kind) && inRange(parseLoose(r.createdAt)?.getTime(), start, end)).length

  // overdue candidates
  const overdue = []
  const pushOverdue = (r, type) => {
    const d = dueOf(r)
    if (d == null || d >= nowMs || isClosed(r)) return
    overdue.push({
      id: r.id,
      kind: type,
      title: r.title,
      projectId: r.projectId ?? null,
      ownerId: r.ownerId ?? null,
      due: r.due ?? r.meta?.dueAt ?? r.meta?.dueDate ?? null,
      overdueDays: daysSince(nowMs, d),
      status: r.status,
    })
  }
  for (const t of activeTasks) pushOverdue(t, 'task')
  for (const m of matters) if (!isClosed(m)) pushOverdue(m, 'matter')
  for (const r of risks) if (!isClosed(r)) pushOverdue(r, 'risk')
  for (const i of issues) if (!isClosed(i)) pushOverdue(i, 'issue')
  for (const f of followups) if (!isClosed(f)) pushOverdue(f, 'followup')
  overdue.sort((a, b) => b.overdueDays - a.overdueDays || String(a.id).localeCompare(String(b.id)))

  // open risks
  const openRisks = risks
    .filter(r => !isClosed(r))
    .map(r => ({
      id: r.id,
      title: r.title,
      projectId: r.projectId ?? null,
      ownerId: r.ownerId ?? null,
      level: riskLevelOf(r),
      status: r.status,
      due: r.due ?? r.meta?.dueAt ?? r.meta?.dueDate ?? null,
      overdue: (() => { const d = dueOf(r); return d != null && d < nowMs })(),
    }))
    .sort((a, b) => rankLevel(b.level) - rankLevel(a.level) || String(a.id).localeCompare(String(b.id)))

  // per project
  const projects = []
  for (const pid of projectIds) {
    const pRec = projectRecords.find(p => p.id === pid) || null
    const pTasks = tasks.filter(t => t.projectId === pid)
    const pDone = pTasks.filter(t => DONE_TASK_STATUSES.has(String(t.status || '').toLowerCase())).length
    const pActive = pTasks.filter(t => ACTIVE_TASK_STATUSES.has(String(t.status || '').toLowerCase()))
    const pRisks = risks.filter(r => r.projectId === pid && !isClosed(r))
    const pMatters = matters.filter(m => m.projectId === pid && !isClosed(m))
    const pOverdue = [...pActive, ...pRisks, ...pMatters].filter(r => { const d = dueOf(r); return d != null && d < nowMs && !isClosed(r) }).length
    let hours = 0
    for (const t of pTasks) hours += taskHoursInRange(t, start, end, now)
    for (const r of workLogs) {
      if (r.projectId !== pid) continue
      const e = logWorkEntry(r)
      if (e && e.date && inRange(e.date.getTime(), start, end)) hours += e.hours
    }
    projects.push({
      projectId: pid,
      name: pRec?.title ?? pRec?.meta?.name ?? pid,
      status: pRec?.status ?? null,
      ownerId: pRec?.ownerId ?? null,
      taskCount: pTasks.length,
      taskDone: pDone,
      activeTasks: pActive.length,
      progress: pTasks.length ? Math.round((pDone / pTasks.length) * 100) : null,
      overdue: pOverdue,
      openRisks: pRisks.length,
      openMatters: pMatters.length,
      hours: round2(hours),
      milestones: milestones.filter(m => m.projectId === pid).length,
    })
  }
  projects.sort((a, b) => String(a.projectId).localeCompare(String(b.projectId)))

  // workload (person hours)
  const personTotals = new Map()
  const personProjects = new Map()
  const personTaskIds = new Map()
  const addHours = (person, pid, h, taskId) => {
    if (!(h > 0)) return
    personTotals.set(person, (personTotals.get(person) || 0) + h)
    if (pid) {
      const k = `${person}\u0000${pid}`
      personProjects.set(k, (personProjects.get(k) || 0) + h)
    }
    const s = personTaskIds.get(person) || new Set()
    if (taskId) s.add(taskId)
    personTaskIds.set(person, s)
  }
  // Work logs (kind 'log' with meta.hours) are first-class work: each log belongs to exactly
  // one date (meta.date, else createdAt) and is counted only in that date's period.
  for (const r of workLogs) {
    const e = logWorkEntry(r)
    if (e && e.date && inRange(e.date.getTime(), start, end)) {
      addHours(e.memberId ?? 'unassigned', e.projectId || '', e.hours, null)
    }
  }
  for (const t of tasks) {
    const owners = [...peopleOf(t)]
    for (const e of workEntries(t)) {
      // dated entries count only in their date's period; undated entries (task-level hours
      // or workLog rows without date/member) count in the reported period. Undated hours are
      // ONLY counted in the period that contains "now" or the task's done date, so a task's
      // undated hours never inflate every period (day/week/month) they are reported in.
      if (!entryInRange(e, t, start, end, now)) continue
      const people = e.memberId ? [e.memberId] : (owners.length ? owners : [])
      if (!people.length) continue
      const share = e.hours / people.length
      addHours(people[0], t.projectId || '', share, t.id)
    }
  }
  const workload = [...personTotals.entries()]
    .map(([memberId, h]) => ({
      memberId,
      hours: round2(h),
      tasks: personTaskIds.get(memberId)?.size ?? 0,
      projects: [...personProjects.entries()]
        .filter(([k]) => k.startsWith(`${memberId}\u0000`))
        .map(([k, vh]) => ({ projectId: k.slice(memberId.length + 1), hours: round2(vh) }))
        .sort((a, b) => b.hours - a.hours),
    }))
    .sort((a, b) => b.hours - a.hours || String(a.memberId).localeCompare(String(b.memberId)))

  // meetings in period
  const meetingsInPeriod = meetings.filter(m => {
    const t = meetingTime(m)
    if (t) return inRange(t.getTime(), start, end)
    return inRange(parseLoose(m.createdAt)?.getTime(), start, end)
  })
  const meetingRows = meetingsInPeriod.map(m => {
    const actions = meetingActionItems(m)
    const done = a => a.done || (a.taskId && tasks.some(t => t.id === a.taskId && DONE_TASK_STATUSES.has(String(t.status).toLowerCase())))
    return {
      id: m.id,
      title: m.title,
      projectId: m.projectId ?? null,
      attendees: toList(m.members ?? m.meta?.attendees ?? m.meta?.attendeeIds).map(String),
      heldAt: m.meta?.heldAt ?? m.meta?.time ?? m.meta?.startAt ?? m.meta?.date ?? m.due ?? null,
      actionItems: actions.map(a => ({ key: a.key, title: a.title, ownerId: a.ownerId ?? null, due: a.due ?? null, done: done(a), status: a.taskId ? 'created' : 'pending', taskId: a.taskId ?? null })),
      actionTotal: actions.length,
      actionDone: actions.filter(done).length,
    }
  })

  // followups
  const openFollowups = followups
    .filter(f => !isClosed(f))
    .map(f => ({
      id: f.id,
      title: f.title,
      projectId: f.projectId ?? null,
      ownerId: f.ownerId ?? null,
      reason: f.meta?.reason ?? null,
      level: f.meta?.level ?? null,
      sourceId: f.meta?.sourceId ?? null,
      ruleId: f.meta?.ruleId ?? null,
      due: f.due ?? f.meta?.dueAt ?? null,
      status: f.status,
    }))

  return {
    workLogs: workLogRows(records, start, end),
    overview: {
      projects: projects.length,
      tasks: taskCounts,
      completedInPeriod,
      activeTasks: activeTasks.length,
      openRisks: openRisks.length,
      openMatters: matters.filter(m => !isClosed(m)).length,
      overdue: overdue.length,
      meetingsInPeriod: meetingsInPeriod.length,
      openFollowups: openFollowups.length,
      decisions: decisions.length,
      deliveries: deliveries.length,
      createdInPeriod: {
        tasks: createdInPeriod(['task']),
        risks: createdInPeriod(['risk']),
        issues: createdInPeriod(['issue']),
        decisions: createdInPeriod(['decision']),
        deliveries: createdInPeriod(['delivery']),
      },
    },
    projects,
    workload,
    overdue,
    risks: openRisks,
    meetings: meetingRows,
    followups: openFollowups,
    totalHours: round2(workload.reduce((s, w) => s + w.hours, 0)),
  }
}

/**
 * Hours of a task that fall inside [start, end).
 * - workLog entries: filtered by their own date; entries without date count when the task's
 *   window (done/updated/created) overlaps the period, else they count in the period anyway
 *   (undated hours are best-effort attributed to the report period).
 * - task-level meta.hours: counted when the task's completion (or last update if done, or the
 *   period containing "now" fallback) falls in the period; undated tasks count in the reported period.
 */
function taskHoursInRange(task, start, end, now) {
  const entries = workEntries(task)
  let h = 0
  for (const e of entries) {
    if (!entryInRange(e, task, start, end, now)) continue
    h += e.hours
  }
  return h
}

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

function renderMarkdown(template, ctx) {
  const { period, start, end, dateLabel, projectId, projectName, sections, titles } = ctx
  const out = []
  out.push(`# ${projectName ? `${projectName} ` : ''}${PERIOD_LABEL[period]}（${dateLabel}）`)
  out.push('')
  out.push(`> 统计区间：${dateLabel}${projectId ? ` · 项目：${projectId}` : ' · 跨项目'}`)
  if (template.opening) out.push('', template.opening)
  out.push('')

  for (const sec of template.sections) {
    out.push(`## ${titles[sec] || SECTION_TITLES[sec] || sec}`)
    out.push('')
    const body = sections[sec]
    if (typeof body === 'string') {
      if (body.trim()) out.push(body.trim(), '')
      else out.push('- 无', '')
    } else if (!body) {
      out.push('- 无', '')
    } else {
      if (body.length) out.push(...body)
      else out.push('- 无')
      out.push('')
    }
  }
  if (template.closing) out.push(template.closing, '')
  let text = out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
  // keep markdown within the store's record text limit (100000 chars)
  if (text.length > 90000) {
    const cut = text.slice(0, 90000)
    const nl = cut.lastIndexOf('\n')
    text = `${nl > 0 ? cut.slice(0, nl) : cut}\n…（内容过长已截断）\n`
  }
  return text
}

// ---------------------------------------------------------------------------
// op: report
// ---------------------------------------------------------------------------

function normalizePeriodInput(input) {
  const period = PERIOD_ALIAS[input.period] ?? PERIOD_ALIAS[String(input.kind ?? input.period ?? 'day').toLowerCase()]
  if (!period) throw fail('E_PERIOD', `不支持的周期: ${input.period ?? input.kind}`)
  const ref = parseDate(input.date, 'date') ?? (input.now ? parseDate(input.now, 'now') : new Date())
  return periodRange(period, ref)
}

function dateLabelOf(period, start, end) {
  if (period === 'day') return fmtDay(start)
  if (period === 'month') return `${start.getFullYear()}-${pad2(start.getMonth() + 1)}`
  return `${fmtDay(start)}~${fmtDay(new Date(end.getTime() - 86400000))}`
}

function buildSections(template, ctx) {
  const { stats, projectTasks, projectNameMap, actors, fullStats } = ctx
  const sections = {}
  const titles = {}
  for (const sec of template.sections) {
    if (sec === 'overview') {
      const o = fullStats ? fullStats.overview : stats.overview
      const hoursOverview = fullStats ? fullStats.totalHours : stats.totalHours
      const peopleRows = fullStats ? fullStats.workload : stats.workload
      sections[sec] = [
        `- 项目数：${o.projects}`,
        `- 任务：共 ${o.tasks.total}，待办 ${o.tasks.todo} / 进行中 ${o.tasks.doing} / 评审 ${o.tasks.review} / 已完成 ${o.tasks.done}${o.tasks.other ? ` / 其他 ${o.tasks.other}` : ''}`,
        `- 区间内完成任务：${o.completedInPeriod}`,
        `- 未关闭风险：${o.openRisks}，未关闭事项：${o.openMatters}，逾期：${o.overdue}`,
        `- 区间内会议：${o.meetingsInPeriod}，待跟进：${o.openFollowups}`,
        `- 区间内工时：${hoursOverview} 小时（${peopleRows.length} 人）`,
        `- 工作日志：${(fullStats ? fullStats.workLogs : stats.workLogs)?.length ?? 0} 条（${round2((fullStats ? fullStats.workLogs : stats.workLogs)?.reduce((sum, l) => sum + l.hours, 0) ?? 0)} 小时）`,
      ]
    } else if (sec === 'projects') {
      const lines = []
      if (!stats.projects.length) lines.push('- 暂无项目数据')
      for (const p of stats.projects) {
        lines.push(`### ${mdEscape(p.name)}（${p.projectId}）`)
        lines.push(`- 状态：${p.status ?? '-'} · 负责人：${actors ? (actors.get(p.ownerId) ?? p.ownerId ?? '-') : (p.ownerId ?? '-')}`)
        lines.push(`- 进度：${p.taskDone}/${p.taskCount}（${p.progress ?? '-'}%）· 进行中 ${p.activeTasks} · 逾期 ${p.overdue} · 未关闭风险 ${p.openRisks} · 工时 ${p.hours} 小时`)
        const tks = projectTasks.get(p.projectId) || []
        if (tks.length) {
          lines.push('- 任务：')
          for (const t of tks.slice(0, 20)) {
            const flags = []
            if (t.ownerId) flags.push(actors ? (actors.get(t.ownerId) ?? t.ownerId) : t.ownerId)
            if (t.due) flags.push(`截止 ${String(t.due).slice(0, 10)}`)
            if (t.status !== 'done' && (dueOf(t) ?? Infinity) < ctx.nowMs) flags.push('逾期')
            lines.push(`  - [${t.status}] ${mdEscape(t.title)}${flags.length ? `（${flags.join('，')}）` : ''}`)
          }
          if (tks.length > 20) lines.push(`  - … 另有 ${tks.length - 20} 项`)
        }
        lines.push('')
      }
      while (lines.length && lines[lines.length - 1] === '') lines.pop()
      sections[sec] = lines
    } else if (sec === 'workload') {
      const wl = fullStats ? fullStats.workload : stats.workload
      const total = fullStats ? fullStats.totalHours : stats.totalHours
      if (!wl.length) sections[sec] = ['- 暂无工时记录']
      else {
        const lines = [
          '| 人员 | 工时(h) | 参与任务 | 项目分布 |',
          '| --- | ---: | ---: | --- |',
        ]
        for (const w of wl) {
          const name = actors ? (actors.get(w.memberId) ?? w.memberId) : w.memberId
          lines.push(`| ${mdEscape(name)} | ${w.hours} | ${w.tasks} | ${w.projects.map(p => `${mdEscape(projectNameMap.get(p.projectId) ?? p.projectId)}:${p.hours}`).join('，') || '-'} |`)
        }
        lines.push('', `合计：${total} 小时`)
        const logs = (fullStats ? fullStats.workLogs : stats.workLogs) ?? []
        if (logs.length) {
          lines.push('', '工作日志：')
          for (const l of logs.slice(0, 20)) {
            const who = actors?.get(l.memberId) ?? l.memberId
            const proj = projectNameMap.get(l.projectId) ?? l.projectId ?? '-'
            lines.push(`- ${l.dateLabel} ${mdEscape(l.title)}（${who}，${proj}，${l.hours} 小时）`)
          }
          if (logs.length > 20) lines.push(`- … 另有 ${logs.length - 20} 条`)
        }
        sections[sec] = lines
      }
    } else if (sec === 'risks') {
      const lines = []
      const riskRows = fullStats ? fullStats.risks : stats.risks
      const overdueRows = fullStats ? fullStats.overdue : stats.overdue
      if (!riskRows.length) lines.push('- 未关闭风险：无')
      else {
        lines.push('未关闭风险：')
        for (const r of riskRows) {
          const lvl = r.level === 'high' ? '高' : r.level === 'medium' ? '中' : r.level === 'low' ? '低' : '一般'
          const owner = actors ? (actors.get(r.ownerId) ?? r.ownerId) : r.ownerId
          lines.push(`- 【${lvl}】${mdEscape(r.title)}（${mdEscape(projectNameMap.get(r.projectId) ?? r.projectId ?? '-')}，负责人 ${owner ?? '-'}${r.due ? `，截止 ${String(r.due).slice(0, 10)}` : ''}${r.overdue ? '，已逾期' : ''}）`)
        }
      }
      lines.push('')
      if (!overdueRows.length) lines.push('- 逾期事项：无')
      else {
        lines.push('逾期事项：')
        for (const o of overdueRows) {
          const owner = actors ? (actors.get(o.ownerId) ?? o.ownerId) : o.ownerId
          lines.push(`- [${o.kind}] ${mdEscape(o.title)}（${mdEscape(projectNameMap.get(o.projectId) ?? o.projectId ?? '-')}，负责人 ${owner ?? '-'}，逾期 ${o.overdueDays} 天）`)
        }
      }
      sections[sec] = lines
    } else if (sec === 'meetings') {
      const lines = []
      if (!stats.meetings.length) lines.push('- 区间内无会议')
      for (const m of stats.meetings) {
        lines.push(`### ${mdEscape(m.title)}${m.heldAt ? `（${String(m.heldAt).slice(0, 10)}）` : ''}`)
        if (m.attendees.length) lines.push(`- 参会人：${m.attendees.map(a => actors?.get(a) ?? a).join('、')}`)
        lines.push(`- 行动项：${m.actionDone}/${m.actionTotal} 已完成`)
        for (const a of m.actionItems) {
          const flags = [a.done ? '已完成' : '未完成', a.taskId ? `任务 ${a.taskId}` : '待确认']
          const owner = a.ownerId ? (actors?.get(a.ownerId) ?? a.ownerId) : '-'
          lines.push(`  - ${mdEscape(a.title)}（${owner}${a.due ? `，截止 ${String(a.due).slice(0, 10)}` : ''}，${flags.join('，')}）`)
        }
        lines.push('')
      }
      while (lines.length && lines[lines.length - 1] === '') lines.pop()
      sections[sec] = lines
    } else if (sec === 'followups') {
      const lines = []
      const followupRows = fullStats ? fullStats.followups : stats.followups
      if (!followupRows.length) lines.push('- 暂无待跟进')
      for (const f of followupRows) {
        const owner = f.ownerId ? (actors?.get(f.ownerId) ?? f.ownerId) : '-'
        lines.push(`- ${mdEscape(f.title)}（${mdEscape(projectNameMap.get(f.projectId) ?? f.projectId ?? '-')}，负责人 ${owner}，${f.reason ?? f.level ?? '跟进'}，状态 ${f.status}${f.due ? `，截止 ${String(f.due).slice(0, 10)}` : ''}）`)
      }
      sections[sec] = lines
    } else {
      // custom section: render text from input.sectionsContent / template content when given
      const custom = ctx.customSections?.[sec]
      sections[sec] = custom != null ? [String(custom)] : []
    }
    titles[sec] = SECTION_TITLES[sec] ?? sec
  }
  return { sections, titles }
}

function actionViewForStore(a, tasks) {
  const done = a.done || (a.taskId && tasks.some(t => t.id === a.taskId && DONE_TASK_STATUSES.has(String(t.status).toLowerCase())))
  const created = !!a.taskId
  return {
    key: a.key,
    title: a.title,
    ownerId: a.ownerId ?? null,
    assigneeId: a.assigneeId ?? a.ownerId ?? null,
    due: a.due ?? null,
    detail: a.detail ?? null,
    status: created ? 'created' : (done ? 'done' : 'pending'),
    taskId: a.taskId ?? null,
  }
}

function computeMeetingRecordOutput(records, meeting) {
  const actions = meetingActionItems(meeting).map(a => actionViewForStore(a, records.filter(r => r.kind === 'task')))
  return { attendees: toList(meeting.meta?.attendees ?? meeting.members).map(String), actions }
}

function aggregateReportActions(stats, projectId) {
  const actions = []
  for (const m of stats.meetings) {
    if (projectId != null && m.projectId !== projectId) continue
    for (const a of m.actionItems) {
      actions.push({ ...a, meetingId: m.id, meetingTitle: m.title, projectId: m.projectId })
    }
  }
  return actions
}

function findByIdempotency(records, requestId, projectId) {
  if (!requestId) return null
  return records.find(r =>
    r.kind === 'report'
    && (r.meta?.requestId === requestId || r.meta?.trigger?.requestId === requestId)
    && (projectId == null || r.projectId === projectId || (r.meta?.projectId ?? null) === projectId),
  ) || null
}

function reportFromRecord(r) {
  return {
    id: r.id,
    title: r.title,
    projectId: r.projectId ?? r.meta?.projectId ?? null,
    period: r.meta?.period ?? null,
    dateLabel: r.meta?.date ?? null,
    range: r.meta?.range ?? null,
    templateId: r.meta?.templateId ?? null,
    templateName: r.meta?.templateName ?? null,
    markdown: r.detail ?? '',
    sections: r.meta?.sections ?? [],
    summary: r.meta?.summary ?? null,
    actions: r.meta?.actions ?? [],
    stats: r.meta?.stats ?? null,
  }
}

/** Actions listed in the report record, with their live task status (read from the tasks). */
function liveActions(records, record) {
  const tasks = records.filter(r => r.kind === 'task')
  return toList(record.meta?.actions).map(a => ({
    ...a,
    taskId: a.taskId ?? null,
    status: a.taskId ? (tasks.some(t => t.id === a.taskId && DONE_TASK_STATUSES.has(String(t.status).toLowerCase())) ? 'done' : 'created') : 'pending',
  }))
}

function decorateReport(result) {
  if (result.record && (!result.report || !result.report.sections)) result.report = reportFromRecord(result.record)
  return {
    ok: true,
    op: 'report',
    persisted: result.persisted ?? !!result.record,
    reportId: result.reportId ?? result.record?.id ?? null,
    duplicate: !!result.duplicate,
    record: result.record ?? null,
    report: result.report ?? null,
    title: result.report?.title ?? result.record?.title ?? null,
    body: result.report?.markdown ?? result.record?.detail ?? '',
    ...(result.items ? { items: result.items } : {}),
  }
}

function generateReport(store, input) {
  // ---- kind aliases: meeting / extract ----
  const kind = input.kind != null ? String(input.kind).toLowerCase() : null
  if (kind === 'extract') return extractActionItems(store, input)
  if (kind === 'meeting') return upsertMeeting(store, input)

  const records = snapshot(store)
  const actors = new Map(records.filter(r => r.kind === 'contact').map(c => [c.id, c.title]))
  const range = normalizePeriodInput(input)
  const { period, start, end } = range
  const projectId = input.projectId != null && input.projectId !== '' ? String(input.projectId) : null
  const actor = input.actor ?? null
  const requestId = input.requestId ?? input.trigger?.requestId ?? null
  const now = input.now ? parseDate(input.now, 'now') : new Date()

  if (projectId && !records.some(r => r.id === projectId)) throw fail('E_PROJECT', `项目不存在: ${projectId}`)

  // Persistence default: project-scoped reports are persisted; cross-project reports are
  // only persisted when persist:true is explicit. persist:false always wins.
  const persist = input.persist === true ? true : input.persist === false ? false : projectId != null
  // Idempotency: a report already stored with the same requestId (or trigger.requestId) is returned
  // instead of creating another one. Detection is record-based, so it works even when the earlier
  // persist failed half-way; without a requestId a report is always created (or not persisted).
  if (persist) {
    const existing = findByIdempotency(records, requestId, projectId)
    if (existing) {
      const report = reportFromRecord(existing)
      report.actions = liveActions(records, existing)
      const out = { ok: true, duplicate: true, persisted: true, reportId: existing.id, record: existing, report }
      if (input.extract === true) out.items = report.actions.map(a => ({ title: a.title, ownerId: a.ownerId ?? null, due: a.due ?? null, detail: a.detail ?? null, taskId: a.taskId ?? null }))
      return out
    }
  }

  const template = resolveTemplate(input)

  // Records belonging to the requested project (projects are the only records with
  // projectId === their own id). Records that belong to OTHER projects are kept aside so that
  // cross-project rollups (person hours, all-project risks/overdue/followups) stay accurate
  // when the report is scoped to one project. Records without a projectId are only included
  // in the cross-project report.
  let scoped = records
  if (projectId != null) scoped = records.filter(r => r.projectId === projectId || r.id === projectId)
  else scoped = records.filter(r => r.projectId || r.kind === 'project')
  const fullStats = projectId == null ? null : computeStats(records.filter(r => r.projectId), range, now)
  const stats = computeStats(scoped, range, now)
  stats.projects = stats.projects.filter(p => projectId == null || p.projectId === projectId)
  const projectNameMap = new Map(records.filter(r => r.kind === 'project').map(p => [p.id, p.title]))
  const projectTasks = new Map()
  for (const t of scoped.filter(r => r.kind === 'task')) {
    const arr = projectTasks.get(t.projectId) || []
    arr.push(t)
    projectTasks.set(t.projectId, arr)
  }

  // project status filter (optional)
  const statusFilter = input.status ? new Set(toList(input.status).map(String)) : null
  if (statusFilter) stats.projects = stats.projects.filter(p => statusFilter.has(String(p.status)))

  const dateLabel = dateLabelOf(period, start, end)
  const ctx = {
    stats, fullStats, period, projectId, projectTasks, projectNameMap, actors, nowMs: now.getTime(),
    customSections: input.sectionsContent ?? input.content ?? null,
  }
  const { sections: sectionBodies, titles } = buildSections(template, ctx)

  const isoStart = start.toISOString()
  const isoEnd = end.toISOString()
  const markdown = renderMarkdown(template, { period, start, end, dateLabel, projectId, projectName: projectId ? (projectNameMap.get(projectId) ?? (stats.projects.length === 1 ? stats.projects[0].name : projectId)) : null, sections: sectionBodies, titles })

  const sectionList = template.sections.map(sec => {
    const body = sectionBodies[sec]
    const text = Array.isArray(body) ? body.join('\n') : String(body ?? '')
    const fallback = SECTION_TITLES[sec] ?? sec
    // empty/unrecognized sections still get readable content in the record
    return { id: sec, title: titles[sec] || fallback, body: text.trim() ? text : '- 无' }
  })

  const totals = fullStats ?? stats
  const fallbackMeetingTime = m => parseLoose(m.meta?.heldAt ?? m.due ?? m.createdAt)?.getTime() ?? 0
  const meetingsForActions = stats.meetings.slice().sort((a, b) => fallbackMeetingTime(a) - fallbackMeetingTime(b))
  // projectStats = rollup totals, with project-level fields (projects list, my tasks) scoped
  // Summary numbers mix both views: `tasks`/`completedInPeriod` are the scoped project's
  // numbers (the report subject), everything else is the all-projects rollup.
  const projectStats = {
    ...totals,
    projects: stats.projects,
    meetings: meetingsForActions,
    overview: {
      ...totals.overview,
      projects: stats.projects.length,
      tasks: stats.overview.tasks,
      activeTasks: stats.overview.activeTasks,
      completedInPeriod: stats.overview.completedInPeriod,
    },
  }
  // "my project" numbers (scoped) vs "all projects" numbers (rollup)
  const my = { tasks: projectStats.overview.tasks, completedInPeriod: projectStats.overview.completedInPeriod }
  const rates = (() => {
    const t = my.tasks
    const active = t.todo + t.doing + t.review
    return { completion: t.total ? Math.round((t.done / t.total) * 100) : null, active }
  })()
  const summary = {
    projects: projectStats.overview.projects,
    myProject: { ...my, ...rates },
    tasks: projectStats.overview.tasks,
    completedInPeriod: projectStats.overview.completedInPeriod,
    overdue: projectStats.overview.overdue,
    openRisks: projectStats.overview.openRisks,
    totalHours: projectStats.totalHours,
    meetingsInPeriod: projectStats.overview.meetingsInPeriod,
    openFollowups: projectStats.overview.openFollowups,
  }
  const actions = aggregateReportActions(stats)

  const dateBase = projectId ? `${projectNameMap.get(projectId) ?? projectId} ` : ''
  const title = String(input.title ?? `${dateBase}${PERIOD_LABEL[period]} ${dateLabel}`)

  if (!persist) {
    return decorateReport({
      persisted: false,
      ok: true, reportId: null, duplicate: false, record: null,
      report: {
        id: null, title, projectId, period, dateLabel, range: { start: isoStart, end: isoEnd },
        templateId: template.id, templateName: template.name, markdown, sections: sectionList,
        summary, actions, stats: projectStats,
      },
      items: input.extract === true ? actions.map(a => ({ title: a.title, ownerId: a.ownerId ?? null, due: a.due ?? null, detail: a.detail ?? null })) : undefined,
    })
  }

  const meta = stripUndefined({
    report: true,
    type: 'report',
    period,
    periodLabel: PERIOD_LABEL[period],
    date: dateLabel,
    range: { start: isoStart, end: isoEnd, label: dateLabel },
    templateId: template.id,
    templateName: template.name,
    ...(template.id === 'custom' ? { template: { sections: template.sections } } : {}),
    ...(template.unknownTemplate ? { unknownTemplate: template.unknownTemplate } : {}),
    projectId: projectId ?? null,
    source: input.source ?? (input.trigger ? 'auto' : 'manual'),
    trigger: input.trigger ?? undefined,
    requestId: requestId ?? undefined,
    sections: sectionList,
    summary,
    actions,
    stats: projectStats,
  })
  const recordInput = stripUndefined({
    kind: 'report',
    title,
    projectId: projectId ?? undefined,
    status: 'open',
    detail: markdown,
    meta,
  })
  const payload = { op: 'create', record: recordInput }
  if (actor) payload.actor = actor
  if (requestId) payload.requestId = requestId
  let record
  try {
    record = dispatchWrite(store, payload)
  } catch (err) {
    // A store-level requestId replay (same requestId, different project context) returns the original result.
    if (requestId && /REQUEST_CONFLICT|已用于/.test(String(err.code) + String(err.message))) {
      const existing = findByIdempotency(snapshot(store), requestId, null)
      if (existing) return decorateReport({ ok: true, duplicate: true, reportId: existing.id, record: existing, report: reportFromRecord(existing) })
    }
    throw err
  }
  const report = {
    id: record.id, title, projectId, period, dateLabel, range: { start: isoStart, end: isoEnd },
    templateId: template.id, templateName: template.name, markdown, sections: sectionList, summary, actions, stats: projectStats,
  }
  return decorateReport({
    ok: true, duplicate: false, reportId: record.id, record, report,
    items: input.extract === true ? actions.map(a => ({ title: a.title, ownerId: a.ownerId ?? null, due: a.due ?? null, detail: a.detail ?? null })) : undefined,
  })
}

// ---------------------------------------------------------------------------
// op: report with kind:'meeting' — create/update a meeting record from UI
// ---------------------------------------------------------------------------

function upsertMeeting(store, input) {
  const records = snapshot(store)
  const raw = isObject(input.record) ? input.record : {}
  const id = input.id ?? raw.id ?? null
  const existing = id ? records.find(r => r.id === id) : null
  const projectIdInput = input.projectId ?? raw.projectId ?? existing?.projectId ?? null
  if (!projectIdInput) throw fail('E_VALIDATION', '会议记录必须指定 projectId')
  if (!records.some(r => r.id === projectIdInput && r.kind === 'project')) throw fail('E_PROJECT', `项目不存在: ${projectIdInput}`)
  if (id && !existing) throw fail('E_NOT_FOUND', `会议记录不存在: ${id}`)
  if (existing && existing.kind !== 'meeting') throw fail('E_VALIDATION', `记录 ${id} 不是会议`)
  if (existing && existing.projectId !== projectIdInput) throw fail('E_VALIDATION', `会议 ${id} 不属于项目 ${projectIdInput}`)
  const actor = input.actor ?? null
  const requestId = input.requestId ?? null

  const metaIn = isObject(raw.meta) ? raw.meta : {}
  const metaPrev = existing?.meta || {}
  const actionsRaw = Array.isArray(metaIn.actionItems) ? metaIn.actionItems
    : Array.isArray(input.actionItems) ? input.actionItems
      : existing ? (metaPrev.actionItems ?? []) : []
  const prevActions = existing ? meetingActionItems(existing) : []
  // Merge: keep task linkage (taskId/confirmed) from existing items matched by id/key/title.
  const mergedActions = toList(actionsRaw).map((a, i) => {
    const item = isObject(a) ? a : null
    if (!item) return null
    const title = String(item.title ?? item.text ?? item.content ?? '').trim()
    if (!title) return null
    const key = item.key ?? item.id ?? `t-${hashKey(title)}`
    const prev = prevActions.find(p => (item.id != null && p.id === item.id) || p.key === String(key) || (p.title === title && (item.id == null)))
    const ownerId = item.ownerId ?? item.assigneeId ?? item.assignee ?? prev?.ownerId ?? null
    const base = {
      key: String(key),
      title,
      ownerId: ownerId ?? null,
      assigneeId: item.assigneeId ?? ownerId ?? null,
      due: item.due ?? prev?.due ?? null,
      detail: item.detail ?? prev?.detail ?? null,
      confirmed: item.confirmed === true || item.status === 'approved' || prev?.confirmed === true,
      done: item.done === true || item.status === 'done' || prev?.done === true,
      taskId: item.taskId ?? prev?.taskId ?? null,
    }
    if (item.status === 'approved' && !base.taskId) {
      // UI marked an item approved — record it, but task creation stays explicit via op:'extract'.
      base.approved = true
    }
    return base
  }).filter(Boolean)

  const attendees = toList(metaIn.attendees ?? input.attendees ?? raw.members ?? existing?.meta?.attendees).map(String)
  const heldAt = metaIn.heldAt ?? input.heldAt ?? raw.due ?? existing?.due ?? null
  const meta = stripUndefined({
    ...metaPrev,
    ...metaIn,
    attendees,
    actionItems: mergedActions,
    heldAt,
  })
  let record
  if (existing) {
    const fields = stripUndefined({
      title: raw.title ?? input.title ?? existing.title,
      detail: raw.detail ?? input.detail,
      due: heldAt ?? undefined,
      ownerId: raw.ownerId ?? input.ownerId,
      members: attendees.length ? attendees : undefined,
      meta,
    })
    // members must be existing contacts in the store; drop unknown ones
    if (fields.members) {
      const contactIds = new Set(records.filter(r => r.kind === 'contact').map(r => r.id))
      const valid = fields.members.filter(m => contactIds.has(m))
      if (valid.length) fields.members = valid
      else delete fields.members
    }
    const payload = { op: 'update', id: existing.id, version: existing.version, record: fields }
    if (actor) payload.actor = actor
    record = dispatchWrite(store, payload)
  } else {
    const title = String(raw.title ?? input.title ?? '').trim()
    if (!title) throw fail('E_VALIDATION', '会议记录需要 title')
    const contactIds = new Set(records.filter(r => r.kind === 'contact').map(r => r.id))
    const ownerId = raw.ownerId ?? input.ownerId ?? null
    if (ownerId && !contactIds.has(ownerId)) throw fail('E_VALIDATION', `会议 ownerId 必须是联系人: ${ownerId}`)
    const validMembers = attendees.filter(m => contactIds.has(m))
    const recordInput = stripUndefined({
      kind: 'meeting',
      title,
      projectId: projectIdInput,
      ownerId: ownerId ?? undefined,
      status: 'open',
      due: heldAt ?? undefined,
      detail: raw.detail ?? input.detail,
      meta,
      members: validMembers.length ? validMembers : undefined,
    })
    const payload = { op: 'create', record: recordInput }
    if (actor) payload.actor = actor
    if (requestId) payload.requestId = requestId
    record = dispatchWrite(store, payload)
  }
  // members only: store members contain valid contacts; full attendees stay in meta.attendees
  const out = computeMeetingRecordOutput(snapshot(store), record)
  const metaOut = { ...record.meta, actions: out.actions, attendees: out.attendees }
  const items = mergedActions.map(a => ({ key: a.key, title: a.title, ownerId: a.ownerId ?? null, due: a.due ?? null, detail: a.detail ?? null }))
  return decorateReport({ ok: true, duplicate: false, reportId: null, record: { ...record, meta: metaOut }, report: null, items })
}

// ---------------------------------------------------------------------------
// op: extract — meeting action items → tasks (human-confirmed, deduplicated)
// ---------------------------------------------------------------------------

function normalizeActionItem(raw, index, meetingId) {
  if (typeof raw === 'string') return { index, title: raw.trim(), meetingId, confirmed: undefined }
  const o = isObject(raw) ? raw : {}
  const ownerId = o.ownerId ?? o.assigneeId ?? o.assignee ?? null
  return {
    index,
    title: String(o.title ?? o.text ?? o.content ?? '').trim(),
    id: o.id ?? null,
    key: o.key ?? o.id ?? null,
    ownerId,
    due: o.due ?? null,
    detail: o.detail ?? o.description ?? null,
    projectId: o.projectId ?? null,
    priority: o.priority ?? null,
    confirmed: o.confirmed === true || o.status === 'approved' ? true : (o.confirmed === false || o.status === 'rejected' ? false : undefined),
    meetingId: o.meetingId ?? meetingId ?? null,
    dependsOn: toList(o.dependsOn),
    members: toList(o.members),
  }
}

function actionKeyOf(item, meetingId) {
  const mid = item.meetingId ?? meetingId ?? ''
  if (item.key != null) return String(item.key)
  if (item.id != null) return String(item.id)
  return `t-${hashKey(`${mid}|${item.title}`)}`
}

function findTaskForAction(tasks, item, key) {
  const meetingId = item.meetingId ?? null
  return tasks.find(t => {
    const m = t.meta || {}
    if (m.source !== 'meeting-action') return false
    if ((m.meetingId ?? null) !== meetingId) return false
    if (m.actionKey && String(m.actionKey) === key) return true
    if (item.id != null && m.actionItemId === item.id) return true
    // rename-proof fallback: the same action text in the same meeting is the same action
    return !!item.title && String(m.sourceText ?? '') === item.title
  }) || null
}

function normalizeTaskDue(v) {
  if (v == null || v === '') return undefined
  const s = String(v).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    parseDate(s, 'due') // validates
    return s
  }
  const d = parseDate(s, 'due')
  return d.toISOString()
}

function normalizeTaskStatus(v) {
  if (v == null) return 'todo'
  const s = String(v).trim()
  if (TASK_STATUSES.includes(s)) return s
  if (TASK_STATUS_ALIAS[s] != null) return TASK_STATUS_ALIAS[s]
  if (TASK_STATUS_ALIAS[s.toLowerCase()] != null) return TASK_STATUS_ALIAS[s.toLowerCase()]
  return 'todo'
}

function extractActionItems(store, input) {
  const actor = input.actor ?? null
  // Only a human (actor 'user') confirmation may create tasks; any other caller gets a preview.
  const previewOnly = actor !== 'user'
  const records = snapshot(store)

  const requestId = input.requestId ?? null
  const now = input.now ? parseDate(input.now, 'now') : new Date()

  let meetingId = input.id ?? input.meetingId ?? input.record?.id ?? input.record?.meetingId ?? null
  let meeting = null
  if (meetingId) {
    meeting = records.find(r => r.id === meetingId) || null
    if (!meeting || meeting.kind !== 'meeting') throw fail('E_MEETING', `会议记录不存在: ${meetingId}`)
  } else if (input.record && input.record.kind === 'meeting') {
    // meeting record not yet stored: look up by title in the same project
    const p = input.record.projectId ?? input.projectId
    meeting = records.find(r => r.kind === 'meeting' && r.projectId === p && r.title === input.record.title) || null
    meetingId = meeting?.id ?? null
  }

  // Explicit action items from the caller (AI extraction result).
  let source = null
  let explicit = false
  for (const field of ['actionItems', 'actions']) {
    if (Array.isArray(input[field])) { source = input[field]; explicit = true; break }
  }
  // Meeting items read from the record have no confirmation flag yet (confirmed:false from
  // meetingActionItems means "not yet linked to a task"), so the call-level decision applies.
  if (!explicit && meeting) source = meetingActionItems(meeting).map(a => ({ ...a, confirmed: undefined }))
  if (!Array.isArray(source)) throw fail('E_ITEMS', '缺少行动项：请传入 actionItems（AI 提取结果）或会议 id')
  if (!meeting && source.length && !Array.isArray(input.actionItems) && !Array.isArray(input.actions)) {
    throw fail('E_MEETING', '会议记录不存在')
  }

  const projectId = input.projectId ?? meeting?.projectId ?? (isObject(input.record) ? input.record.projectId : null) ?? null
  if (projectId && !records.some(r => r.id === projectId && r.kind === 'project')) throw fail('E_PROJECT', `项目不存在: ${projectId}`)
  const contactIds = new Set(records.filter(r => r.kind === 'contact').map(r => r.id))
  const existingProjectProjects = new Set(records.filter(r => r.kind === 'project').map(r => r.id))

  // Human confirmation rules:
  // - an explicit `confirmed` boolean on the call is the human decision (true → create, false → never);
  // - otherwise a `selected` list marks the chosen items;
  // - otherwise items flagged `confirmed:true` / `status:'approved'` are created;
  // - everything else stays pending.
  const confirmFlag = typeof input.confirmed === 'boolean' ? input.confirmed : null
  const selection = Array.isArray(input.selected) ? new Set(input.selected.map(String)) : null
  const defaultAssignee = input.assigneeId ?? input.ownerId ?? null
  const taskStatusInput = input.taskStatus ?? (typeof input.status === 'string' ? input.status : null)
  const tasks = records.filter(r => r.kind === 'task')

  // Snapshot of the store-level requestId log is not available; track created records in this call.
  const results = []
  const pendingCreates = []

  source.forEach((raw, index) => {
    const item = normalizeActionItem(raw, index, meetingId)
    if (!item.title) {
      results.push({ index, key: null, title: '', status: 'invalid', taskId: null, reason: '行动项标题为空' })
      return
    }
    const key = actionKeyOf(item, meetingId)
    const selected = selection == null ? null : (selection.has(String(index)) || selection.has(key) || (item.id != null && selection.has(String(item.id))))
    let confirmed
    if (confirmFlag === true) confirmed = item.confirmed !== false
    else if (confirmFlag === false) confirmed = false
    else if (selected != null) confirmed = selected
    else confirmed = item.confirmed === true
    if (!confirmed) {
      results.push({ index, key, title: item.title, status: 'pending_confirmation', taskId: null, reason: '待人工确认' })
      return
    }
    const assignee = item.ownerId ?? defaultAssignee
    if (!assignee) {
      results.push({ index, key, title: item.title, status: 'invalid', taskId: null, reason: '缺少负责人（ownerId/assigneeId）' })
      return
    }
    if (!contactIds.has(String(assignee))) {
      results.push({ index, key, title: item.title, status: 'invalid', taskId: null, reason: `负责人不是联系人记录: ${assignee}` })
      return
    }
    const itemProjectId = item.projectId ?? projectId
    if (!itemProjectId) {
      results.push({ index, key, title: item.title, status: 'invalid', taskId: null, reason: '缺少 projectId' })
      return
    }
    if (!existingProjectProjects.has(itemProjectId)) {
      results.push({ index, key, title: item.title, status: 'invalid', taskId: null, reason: `项目不存在: ${itemProjectId}` })
      return
    }
    let due
    try {
      due = normalizeTaskDue(item.due)
    } catch {
      results.push({ index, key, title: item.title, status: 'invalid', taskId: null, reason: `截止日期无效: ${item.due}` })
      return
    }
    const itemMeetingId = item.meetingId ?? meetingId ?? null
    const itemKey = actionKeyOf({ ...item, meetingId: itemMeetingId }, null)
    if (previewOnly) {
      results.push({ index, key: itemKey, title: item.title, status: 'preview', taskId: null, reason: '预览模式（仅 actor=user 的确认会创建任务）' })
      return
    }
    const existing = findTaskForAction(tasks, { ...item, meetingId: itemMeetingId }, itemKey)
    if (existing) {
      results.push({ index, key: itemKey, title: item.title, status: 'duplicate', taskId: existing.id, reason: '已存在相同行动项任务' })
      return
    }
    if (pendingCreates.some(p => p.meta.actionKey === itemKey && (p.meta.meetingId ?? null) === itemMeetingId)) {
      results.push({ index, key: itemKey, title: item.title, status: 'duplicate', taskId: null, reason: '本次输入中重复' })
      return
    }
    const validMembers = item.members.filter(m => contactIds.has(m))
    const nullRecord = {
      kind: 'task',
      title: item.title.slice(0, 200),
      projectId: itemProjectId,
      ownerId: String(assignee),
      status: normalizeTaskStatus(taskStatusInput),
      ...(due !== undefined ? { due } : {}),
      ...(item.detail != null ? { detail: String(item.detail) } : {}),
      meta: stripUndefined({
        source: 'meeting-action',
        meetingId: itemMeetingId,
        actionKey: itemKey,
        actionItemId: item.id != null ? String(item.id) : undefined,
        meetingTitle: itemMeetingId ? (meeting?.title ?? undefined) : undefined,
        sourceText: item.title,
        confirmed: true,
        confirmedAt: now.toISOString(),
        confirmedBy: input.confirmedBy ? String(input.confirmedBy) : (actor ? String(actor) : 'user'),
        ...(item.priority != null ? { priority: item.priority } : {}),
        ...(requestId ? { requestId: String(requestId) } : {}),
      }),
      ...(item.dependsOn.length ? { dependsOn: item.dependsOn.filter(d => tasks.some(t => t.id === d)) } : {}),
      ...(validMembers.length ? { members: validMembers } : {}),
    }
    // dependsOn must only reference tasks that already exist in the same project
    if (nullRecord.dependsOn) {
      nullRecord.dependsOn = nullRecord.dependsOn.filter(d => {
        const dep = tasks.find(t => t.id === d)
        return dep && dep.projectId === itemProjectId
      })
      if (!nullRecord.dependsOn.length) delete nullRecord.dependsOn
    }
    pendingCreates.push(nullRecord)
    results.push({ index, key: itemKey, title: item.title, status: 'planned', taskId: null })
  })

  const created = []
  const createdByTitle = new Map()
  pendingCreates.forEach((rec, i) => {
    let task
    try {
      const payload = { op: 'create', record: rec }
      if (actor) payload.actor = actor
      // Do NOT reuse the caller's requestId directly: one confirmation call may create several tasks.
      task = dispatchWrite(store, payload)
    } catch (err) {
      // A duplicate constraint from the store is treated as a duplicate, not a failure.
      const r = results.find(x => x.status === 'planned' && x.key === rec.meta.actionKey && !createdByTitle.has(x.key))
      if (err && /DUP|duplicate|已存在/i.test(`${err.code} ${err.message}`) && r) {
        r.status = 'duplicate'
        r.reason = '已存在相同行动项任务'
        createdByTitle.set(r.key, null)
        return
      }
      throw err
    }
    created.push(task)
    const r = results.find(x => x.status === 'planned' && x.key === rec.meta.actionKey)
    if (r) { r.status = 'created'; r.taskId = task.id }
  })

  // Link the created tasks back to the meeting's action items (best effort, optimistic version retry).
  if (meeting && created.length) {
    linkMeetingActions(store, meeting.id, created, actor)
  }

  // Final statuses: planned entries that were not processed (e.g. aborted) become 'failed' — should not happen normally.
  for (const r of results) if (r.status === 'planned') { r.status = 'invalid'; r.reason = r.reason ?? '未能创建任务' }

  const counts = { total: source.length, created: created.length, pending: 0, duplicate: 0, invalid: 0, preview: 0 }
  for (const r of results) {
    if (r.status === 'created') continue
    if (r.status === 'pending_confirmation') counts.pending += 1
    else if (r.status === 'duplicate') counts.duplicate += 1
    else if (r.status === 'invalid') counts.invalid += 1
    else if (r.status === 'preview') counts.preview += 1
  }
  return {
    ok: true,
    op: 'extract',
    preview: previewOnly,
    meetingId: meeting?.id ?? meetingId ?? null,
    projectId,
    results,
    created: created.map(t => ({ id: t.id, title: t.title, ownerId: t.ownerId, due: t.due ?? null, status: t.status, projectId: t.projectId })),
    createdIds: created.map(t => t.id),
    counts,
  }
}

/**
 * Store `meta.actionItems` back on the meeting record for every created task.
 * Items passed explicitly by the caller that were not yet part of the meeting record are
 * appended, so a later op:'extract' of the meeting finds them as duplicates/pending again.
 */
function linkMeetingActions(store, meetingId, createdTasks, actor) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = snapshot(store).find(r => r.id === meetingId)
    if (!current || current.kind !== 'meeting') return
    const raw = Array.isArray(current.meta?.actionItems) ? current.meta.actionItems.filter(isObject) : []
    let changed = false
    const next = raw.map(a => {
      const title = String(a.title ?? a.text ?? a.content ?? '').trim()
      const key = String(a.key ?? a.id ?? `t-${hashKey(title)}`)
      const task = createdTasks.find(t => {
        const m = t.meta || {}
        if (m.meetingId !== meetingId) return false
        if (m.actionKey === key) return true
        if (m.actionItemId != null && String(m.actionItemId) === String(a.id ?? '')) return true
        return title === t.title
      })
      if (!task || a.taskId === task.id) return a
      changed = true
      return { ...a, taskId: task.id, confirmed: true, status: 'created' }
    })
    for (const t of createdTasks) {
      const m = t.meta || {}
      if (m.meetingId !== meetingId) continue
      if (next.some(a => String(a.key ?? a.id ?? '') === m.actionKey || (a.title && a.title === t.title))) continue
      next.push({ id: m.actionItemId ?? m.actionKey, key: m.actionKey, title: t.title, ownerId: t.ownerId, due: t.due ?? null, confirmed: true, status: 'created', taskId: t.id })
      changed = true
    }
    if (!changed) return
    const meta = { ...(current.meta || {}), actionItems: next }
    const payload = { op: 'update', id: current.id, version: current.version, record: { meta } }
    if (actor) payload.actor = actor
    try {
      dispatchWrite(store, payload)
      return
    } catch (err) {
      if (String(err?.code) === 'VERSION_CONFLICT' && attempt === 0) continue
      return
    }
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Synchronous project report / meeting action-item API.
 * @param {{ dispatch: Function }} store
 * @param {object} input { op:'report'|'extract', projectId?, period?, date?, template?, id?, ... }
 */
export function projectReport(store, input = {}) {
  if (!isObject(input)) throw fail('E_INPUT', 'input 必须是对象')
  const op = input.op ?? 'report'
  if (op === 'report') {
    const res = generateReport(store, input)
    // kind:'extract' inside op:'report' returns the extract result shape already
    return res && res.op === 'extract' ? res : decorateReport(res)
  }
  if (op === 'extract') return extractActionItems(store, input)
  throw fail('E_OP', `不支持的 op: ${op}`)
}

export default projectReport
