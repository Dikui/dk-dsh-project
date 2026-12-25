import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { meetingActionItems, periodRange, projectReport } from '../src/project-reports.js'
import { createProjectStore } from '../src/project-store.js'

/** Minimal in-memory store implementing the shared dispatch contract. */
function memoryStore(seed = []) {
  let seq = 0
  const records = new Map()
  const requestLog = new Map()
  const nowIso = () => new Date().toISOString()
  const fail = (code, msg) => { const e = new Error(msg); e.code = code; throw e }
  for (const r of seed) {
    const id = r.id ?? `r${++seq}`
    records.set(id, { id, version: 1, status: 'open', ...r, createdAt: r.createdAt ?? nowIso(), updatedAt: r.updatedAt ?? nowIso() })
  }
  return {
    records,
    dispatch(input) {
      const { op } = input
      if (input.requestId && requestLog.has(input.requestId)) {
        const prev = requestLog.get(input.requestId)
        if (prev.op !== op) fail('REQUEST_CONFLICT', 'requestId 冲突')
        return prev.result
      }
      let result
      if (op === 'snapshot') result = { records: [...records.values()].map(r => ({ ...r, meta: r.meta ? JSON.parse(JSON.stringify(r.meta)) : r.meta })) }
      else if (op === 'create') {
        const raw = input.record
        if (!raw || !raw.kind || !raw.title) fail('VALIDATION', 'kind/title 必填')
        if (raw.duplicateKey && [...records.values()].some(r => r.meta?.dup === raw.duplicateKey)) fail('DUPLICATE', 'duplicate')
        const id = `rec-${++seq}`
        const rec = { ...raw, id, version: 1, status: raw.status ?? 'open', createdAt: nowIso(), updatedAt: nowIso() }
        if (raw.duplicateKey) rec.meta = { ...raw.meta, dup: raw.duplicateKey }
        records.set(id, rec)
        result = { record: JSON.parse(JSON.stringify(rec)) }
      } else if (op === 'update') {
        const cur = records.get(input.id)
        if (!cur) fail('NOT_FOUND', 'not found')
        if (input.version != null && input.version !== cur.version) fail('VERSION_CONFLICT', 'version')
        const next = { ...cur, ...input.record, version: cur.version + 1, updatedAt: nowIso() }
        records.set(cur.id, next)
        result = { record: JSON.parse(JSON.stringify(next)) }
      } else if (op === 'transition') {
        const cur = records.get(input.id)
        if (!cur) fail('NOT_FOUND', 'not found')
        const next = { ...cur, status: input.status, version: cur.version + 1 }
        records.set(cur.id, next)
        result = { record: JSON.parse(JSON.stringify(next)) }
      } else fail('VALIDATION', `unknown op ${op}`)
      if (input.requestId) requestLog.set(input.requestId, { op, result })
      return result
    },
  }
}

const ISO = (s) => new Date(s).toISOString()

function seedRecords(now = '2026-03-18T10:00:00Z') {
  return [
    { id: 'p1', kind: 'project', title: '长沙交付', status: 'active', ownerId: 'c1' },
    { id: 'p2', kind: 'project', title: '成都交付', status: 'active', ownerId: 'c2' },
    { id: 'c1', kind: 'contact', title: '张三', status: 'open' },
    { id: 'c2', kind: 'contact', title: '李四', status: 'open' },
    { id: 'c3', kind: 'contact', title: '王五', status: 'open' },
    {
      id: 't1', kind: 'task', title: '接口联调', projectId: 'p1', ownerId: 'c1', status: 'done', due: '2026-03-17',
      meta: { workLog: [{ date: '2026-03-16', hours: 4 }, { date: '2026-03-17', hours: 2 }], doneAt: ISO('2026-03-17T09:00:00Z') },
    },
    {
      id: 't6', kind: 'task', title: '接口联调回归', projectId: 'p1', ownerId: 'c1', status: 'todo',
      meta: { hours: 4, workLog: [{ date: '2026-03-16', hours: 1 }, { date: '2026-03-17', hours: 1 }] }, // 2h logged + 2h undated remainder
    },
    {
      id: 't2', kind: 'task', title: '现场培训', projectId: 'p1', ownerId: 'c2', status: 'doing', due: '2026-03-16',
      meta: { hours: 3, workLog: [{ date: '2026-03-18', hours: 3, memberId: 'c3' }] },
    },
    { id: 't3', kind: 'task', title: '验收文档', projectId: 'p1', ownerId: 'c1', status: 'todo', due: '2026-03-20' },
    { id: 't4', kind: 'task', title: '成都排期', projectId: 'p2', ownerId: 'c2', status: 'done', due: '2026-03-15', meta: { doneAt: ISO('2026-03-15T12:00:00Z') } },
    { id: 't5', kind: 'task', title: '成都待办', projectId: 'p2', ownerId: 'c2', status: 'todo', due: '2026-03-10' },
    { id: 'r1', kind: 'risk', title: '供应商延期', projectId: 'p1', ownerId: 'c1', status: 'open', due: '2026-03-12', meta: { level: 'high' } },
    { id: 'r2', kind: 'risk', title: '已关闭风险', projectId: 'p1', status: 'closed', meta: { level: 'high' } },
    { id: 'r3', kind: 'risk', title: '成都风险', projectId: 'p2', status: 'open', meta: { level: 'medium' } },
    { id: 'm1', kind: 'matter', title: '网络改造', projectId: 'p1', status: 'open', due: '2026-03-11' },
    { id: 'f1', kind: 'followup', title: '催验收单', projectId: 'p1', status: 'open', due: '2026-03-14', meta: { reason: 'overdue', level: 'high', ruleId: 'rule-1' } },
    {
      id: 'meet1', kind: 'meeting', title: '周例会', projectId: 'p1', ownerId: 'c1', status: 'open', due: '2026-03-16',
      members: ['c1', 'c2', 'c3'],
      meta: {
        heldAt: ISO('2026-03-16T02:00:00Z'),
        actionItems: [
          { id: 'a1', title: '补充测试报告', ownerId: 'c1', due: '2026-03-19' },
          { id: 'a2', title: '确认培训场地', ownerId: 'c2', due: '2026-03-18' },
          { id: 'a3', title: '已完成的行动项', ownerId: 'c3', done: true },
        ],
      },
    },
    { id: 'meet2', kind: 'meeting', title: '上月会议', projectId: 'p1', status: 'open', meta: { heldAt: ISO('2026-02-10T02:00:00Z'), actionItems: [] } },
    { id: 'd1', kind: 'decision', title: '采购方案', projectId: 'p1', status: 'pending' },
  ]
}

test('periodRange computes day/week(Mon start)/month ranges', () => {
  const ref = new Date('2026-03-18T10:30:00') // Wednesday
  const day = periodRange('day', ref)
  assert.equal(day.start.getDate(), 18)
  assert.equal(day.end.getDate(), 19)
  const week = periodRange('week', ref)
  assert.equal(week.start.getDate(), 16)
  assert.equal(week.end.getDate(), 23)
  const month = periodRange('month', ref)
  assert.equal(month.start.getDate(), 1)
  assert.equal(month.end.getMonth(), 3)
  assert.throws(() => periodRange('year', ref), /E_PERIOD|不支持/)
})

test('cross-project weekly report: stats, workload, risks/overdue, meetings', () => {
  const store = memoryStore(seedRecords())
  const res = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', requestId: 'req-w1' })
  assert.equal(res.ok, true)
  assert.equal(res.op, 'report')
  assert.equal(res.persisted, false) // cross-project reports are previews unless persist:true
  assert.equal(res.reportId, null)
  assert.equal(res.record, null)
  assert.equal([...store.records.values()].filter(r => r.kind === 'report').length, 0)

  const rep = res.report
  assert.match(rep.title, /^周报 2026-03-16~2026-03-22$/)
  assert.equal(rep.period, 'week')
  assert.equal(rep.range.start, ISO('2026-03-16T00:00:00+08:00'))
  assert.equal(rep.range.end, ISO('2026-03-23T00:00:00+08:00'))
  assert.match(rep.markdown, /# 周报（2026-03-16~2026-03-22）/)
  assert.equal(res.title, rep.title)
  assert.equal(res.body, rep.markdown)

  const o = rep.summary
  assert.equal(o.projects, 2)
  assert.equal(o.tasks.total, 6)
  assert.equal(o.tasks.done, 2)
  assert.equal(o.tasks.doing, 1)
  assert.equal(o.tasks.todo, 3)
  assert.equal(o.completedInPeriod, 1) // t1 done on 03-17; t4 done on 03-15 (previous week)
  // overdue at 2026-03-18T10:00Z: t2(03-16), t5(03-10), r1(03-12), m1(03-11), f1(03-14); t3 due 03-20, t6 no due
  assert.equal(o.overdue, 5)
  assert.deepEqual(rep.stats.overdue.map(x => x.id).sort(), ['f1', 'm1', 'r1', 't2', 't5'])
  assert.equal(rep.stats.overdue.find(x => x.id === 'r1').overdueDays, 6)
  assert.equal(rep.stats.risks.length, 2) // r1, r3 (r2 closed)
  assert.equal(rep.stats.risks[0].id, 'r1')
  assert.equal(rep.stats.risks[0].level, 'high')
  assert.equal(rep.stats.followups.length, 1)

  // workload: dated workLog entries count only in their own day; task-level meta.hours not
  // covered by dated entries (t6: 4h total - 2h dated = 2h) counts in the reported period.
  // t1: 4h(03-16)+2h(03-17), t6: 1h(03-16)+1h(03-17)+2h undated, t2: 3h(03-18, member c3)
  const byPerson = Object.fromEntries(rep.stats.workload.map(w => [w.memberId, w.hours]))
  assert.deepEqual(byPerson, { c1: 10, c3: 3 })
  assert.equal(rep.stats.totalHours, 13)

  // persisted when explicitly requested
  const stored = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', requestId: 'req-w2', persist: true })
  assert.equal(stored.persisted, true)
  assert.equal(stored.record.kind, 'report')
  assert.equal(stored.record.projectId, undefined)
  assert.equal(stored.record.title, '周报 2026-03-16~2026-03-22')
  assert.equal(stored.record.detail, stored.report.markdown)
  assert.equal(stored.record.meta.period, 'week')
  assert.equal(stored.record.meta.range.start, ISO('2026-03-16T00:00:00+08:00'))
  assert.deepEqual(stored.report.sections.map(s => s.id), ['overview', 'projects', 'workload', 'risks', 'meetings', 'followups'])
  assert.equal(stored.record.meta.sections[0].title, '概览')
  assert.ok(stored.record.meta.actions.length >= 3)
})

test('report markdown and sections cover project progress and meetings', () => {
  const store = memoryStore(seedRecords())
  const res = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false })
  const ids = res.report.sections.map(s => s.id)
  assert.deepEqual(ids, ['overview', 'projects', 'workload', 'risks', 'meetings', 'followups'])
  const md = res.report.markdown
  assert.match(md, /## 概览/)
  assert.match(md, /## 项目进展/)
  assert.match(md, /长沙交付（p1）/)
  assert.match(md, /成都交付（p2）/)
  assert.match(md, /## 人员工时/)
  assert.match(md, /## 风险与逾期/)
  assert.match(md, /【高】供应商延期/)
  assert.match(md, /逾期 6 天/) // r1 due 03-12, now 03-18
  assert.match(md, /## 会议与行动项/)
  assert.match(md, /周例会/)
  assert.doesNotMatch(md, /上月会议/) // outside the week
  assert.match(md, /补充测试报告/)
  assert.match(md, /## 待跟进/)
  assert.match(md, /催验收单/)
  assert.equal(res.report.sections.find(s => s.id === 'overview').body.includes('- 项目数：2'), true)
})

test('daily and monthly reports restrict the period correctly', () => {
  const store = memoryStore(seedRecords())
  const day = projectReport(store, { op: 'report', period: 'day', date: '2026-03-17', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(day.report.period, 'day')
  assert.equal(day.report.dateLabel, '2026-03-17')
  assert.equal(day.report.summary.completedInPeriod, 1)
  // 03-17: t1 2h + t6 1h dated; t6's 2h undated remainder belongs to the period containing
  // "now" (03-18), so it is NOT counted again in the 03-17 daily report
  assert.equal(day.report.summary.totalHours, 3)
  assert.equal(day.report.stats.meetings.length, 0)
  assert.match(day.report.markdown, /# 日报（2026-03-17）/)

  const month = projectReport(store, { op: 'report', period: 'month', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(month.report.dateLabel, '2026-03')
  assert.equal(month.report.summary.completedInPeriod, 2)
  assert.equal(month.report.stats.meetings.length, 1)
  assert.match(month.report.markdown, /# 月报（2026-03）/)

  const feb = projectReport(store, { op: 'report', period: 'month', date: '2026-02-15', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(feb.report.dateLabel, '2026-02')
  assert.equal(feb.report.stats.meetings.length, 1)
  assert.match(feb.report.markdown, /上月会议/)

  // kind aliases from the client
  const weekly = projectReport(store, { op: 'report', kind: 'weekly', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(weekly.report.period, 'week')
  const monthly = projectReport(store, { op: 'report', kind: 'monthly', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(monthly.report.period, 'month')
})

test('project-scoped report persists by default and keeps cross-project rollups accurate', () => {
  const store = memoryStore(seedRecords())
  const res = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: 'p1' })
  assert.equal(res.persisted, true)
  assert.equal(res.record.projectId, 'p1')
  assert.match(res.report.title, /^长沙交付 周报/)
  assert.equal(res.report.stats.projects.length, 1)
  assert.equal(res.report.summary.tasks.total, 4) // p1: t1, t2, t3, t6
  assert.equal(res.report.summary.completedInPeriod, 1)
  // rollup numbers include all projects
  assert.equal(res.report.stats.projects.length, 1)
  assert.equal(res.report.stats.overview.projects, 1)
  assert.equal(res.report.stats.risks.length, 2) // r1 (p1) + r3 (p2)
  assert.equal(res.report.stats.overdue.some(o => o.id === 't5'), true)
  assert.equal(res.report.stats.workload.some(w => w.memberId === 'c1'), true)
  assert.equal(res.report.stats.workload.some(w => w.memberId === 'c3'), true)
  // markdown shows only the requested project section
  assert.match(res.report.markdown, /长沙交付（p1）/)
  assert.doesNotMatch(res.report.markdown, /成都交付（p2）/)

  // explicit persist:false → preview
  const preview = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: 'p1', persist: false })
  assert.equal(preview.persisted, false)
  assert.equal([...store.records.values()].filter(r => r.kind === 'report').length, 1)

  assert.throws(() => projectReport(store, { op: 'report', projectId: 'nope', persist: false }), { code: 'E_PROJECT' })
})

test('requestId idempotency: repeated report returns the first record', () => {
  const store = memoryStore(seedRecords())
  const input = { op: 'report', period: 'day', date: '2026-03-18', now: '2026-03-18T10:00:00Z', requestId: 'req-1', persist: true, trigger: { ruleId: 'rule-1', runId: 'run-1', requestId: 'req-1' }, source: 'auto' }
  const a = projectReport(store, input)
  const b = projectReport(store, input)
  assert.equal(a.duplicate, false)
  assert.equal(b.duplicate, true)
  assert.equal(b.reportId, a.reportId)
  assert.equal([...store.records.values()].filter(r => r.kind === 'report').length, 1)
  // trigger.requestId alone also dedupes
  const c = projectReport(store, { ...input, requestId: undefined })
  assert.equal(c.duplicate, true)
  assert.equal(c.reportId, a.reportId)
  // different requestId creates a new report
  const d = projectReport(store, { ...input, requestId: 'req-2' })
  assert.equal(d.duplicate, false)
  assert.notEqual(d.reportId, a.reportId)
  assert.equal([...store.records.values()].filter(r => r.kind === 'report').length, 2)
})

test('templates: builtin, custom sections, raw template object, sections list', () => {
  const store = memoryStore(seedRecords())
  const brief = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', template: 'brief', persist: false })
  assert.deepEqual(brief.report.sections.map(s => s.id), ['overview', 'risks', 'followups'])
  assert.doesNotMatch(brief.report.markdown, /## 人员工时/)

  const custom = projectReport(store, {
    op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false,
    template: { id: 'pm', name: '项目经理模板', sections: ['summary', 'hours'], opening: '本周重点：', closing: '— 完 —' },
  })
  assert.equal(custom.report.templateId, 'pm')
  assert.deepEqual(custom.report.sections.map(s => s.id), ['overview', 'workload'])
  assert.match(custom.report.markdown, /本周重点：/)
  assert.match(custom.report.markdown, /— 完 —/)

  const sectionsInput = projectReport(store, { op: 'report', period: 'day', date: '2026-03-18', now: '2026-03-18T10:00:00Z', sections: ['overview', 'risks'], persist: false })
  assert.deepEqual(sectionsInput.report.sections.map(s => s.id), ['overview', 'risks'])

  // template referenced by id from input.templates
  const viaList = projectReport(store, {
    op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', template: 'ops', persist: false,
    templates: [{ id: 'ops', name: '运营模板', sections: ['overview', 'meetings'] }],
  })
  assert.equal(viaList.report.templateName, '运营模板')
  assert.deepEqual(viaList.report.sections.map(s => s.id), ['overview', 'meetings'])

  // unknown template falls back to standard and is recorded
  const unknown = projectReport(store, { op: 'report', period: 'day', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: 'p1', template: 'nope' })
  assert.equal(unknown.record.meta.templateId, 'standard')
  assert.equal(unknown.record.meta.unknownTemplate, 'nope')
})

test('extract: agent call only previews; only actor=user confirms and creates tasks once', () => {
  const store = memoryStore(seedRecords())
  const before = [...store.records.values()].filter(r => r.kind === 'task').length

  // agent call with confirmed:true → preview, nothing written
  const agentTry = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'agent', confirmed: true,
    actionItems: [
      { id: 'x1', title: '补充测试报告', ownerId: 'c1', due: '2026-03-19' },
      { id: 'x2', title: '新提取的行动项', ownerId: 'c2', due: '2026-03-21T10:00:00Z', detail: '来自会议纪要' },
    ],
  })
  assert.equal(agentTry.preview, true)
  assert.deepEqual(agentTry.results.map(r => r.status), ['preview', 'preview'])
  assert.equal(agentTry.counts.created, 0)
  assert.equal(agentTry.counts.preview, 2)
  assert.equal([...store.records.values()].filter(r => r.kind === 'task').length, before)

  // user call without confirmed → pending, nothing written
  const pending = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'user',
    actionItems: [{ id: 'x1', title: '补充测试报告', ownerId: 'c1', due: '2026-03-19' }],
  })
  assert.equal(pending.preview, false)
  assert.deepEqual(pending.results.map(r => r.status), ['pending_confirmation'])
  assert.equal([...store.records.values()].filter(r => r.kind === 'task').length, before)

  // user confirms all → tasks created
  const done = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'user', confirmed: true, confirmedBy: 'user',
    actionItems: [
      { id: 'x1', title: '补充测试报告', ownerId: 'c1', due: '2026-03-19' },
      { id: 'x2', title: '新提取的行动项', assigneeId: 'c2', due: '2026-03-21T10:00:00Z', detail: '来自会议纪要' },
      { id: 'x3', title: '缺负责人', due: '2026-03-22' },
    ],
  })
  assert.equal(done.preview, false)
  assert.equal(done.counts.created, 2)
  assert.equal(done.counts.invalid, 1)
  assert.equal(done.results[2].status, 'invalid')
  assert.match(done.results[2].reason, /负责人/)
  assert.equal(done.created.length, 2)
  const createdTask = done.created.find(t => t.title === '新提取的行动项')
  assert.equal(createdTask.ownerId, 'c2')
  assert.equal(createdTask.projectId, 'p1')
  assert.equal(createdTask.status, 'todo')
  const stored = store.records.get(createdTask.id)
  assert.equal(stored.kind, 'task')
  assert.equal(stored.meta.source, 'meeting-action')
  assert.equal(stored.meta.meetingId, 'meet1')
  assert.equal(stored.meta.confirmed, true)
  assert.equal(stored.meta.confirmedBy, 'user')
  assert.equal(stored.status, 'todo')

  // meeting record stamped with taskId (link back)
  const meetingAfter = store.records.get('meet1')
  assert.equal(done.results[0].taskId != null, true)
  assert.equal(meetingAfter.meta.actionItems.find(a => a.title === '补充测试报告').taskId, done.results[0].taskId)

  // repeat → duplicates, no new tasks
  const again = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'user', confirmed: true,
    actionItems: [
      { id: 'x1', title: '补充测试报告', ownerId: 'c1', due: '2026-03-19' },
      { title: '新提取的行动项', assigneeId: 'c2' },
    ],
  })
  assert.equal(again.counts.created, 0)
  assert.equal(again.counts.duplicate, 2)
  assert.equal(again.results[0].taskId, done.results[0].taskId)
  assert.equal(again.results[1].taskId, createdTask.id)
  assert.equal([...store.records.values()].filter(r => r.kind === 'task').length, before + 2)

  // selection mode: only the selected item (by index) gets created
  const sel = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'user', selected: [1],
    actionItems: [
      { id: 's1', title: '选中项一', ownerId: 'c1' },
      { id: 's2', title: '选中项二', ownerId: 'c3', due: '2026-03-25' },
    ],
  })
  assert.deepEqual(sel.results.map(r => r.status), ['pending_confirmation', 'created'])
  assert.equal(sel.counts.created, 1)

  // per-item confirmed:false beats batch confirm
  const batch = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'user', confirmed: true,
    actionItems: [
      { id: 'b1', title: '批准确认项', ownerId: 'c1' },
      { id: 'b2', title: '明确拒绝项', ownerId: 'c1', confirmed: false },
    ],
  })
  assert.deepEqual(batch.results.map(r => r.status), ['created', 'pending_confirmation'])

  // actor=user cannot request a preview of a confirmation call; preview is implicit for non-user actors
  const userPreview = projectReport(store, { op: 'extract', id: 'meet1', actor: 'user', preview: true, actionItems: [{ title: '预览项', ownerId: 'c1' }] })
  assert.equal(userPreview.results[0].status, 'pending_confirmation')
})

test('extract: meeting record items without explicit list stay pending until a user confirms', () => {
  const store = memoryStore(seedRecords())
  // stored meeting items a1/a2/a3; a3 is done and has no task yet
  const agentCall = projectReport(store, { op: 'extract', id: 'meet1', actor: 'agent' })
  assert.equal(agentCall.counts.created, 0)
  assert.equal(agentCall.counts.pending, 3)
  const res = projectReport(store, { op: 'extract', id: 'meet1', actor: 'user', confirmed: true })
  assert.equal(res.meetingId, 'meet1')
  assert.equal(res.counts.created, 3)
  assert.deepEqual(res.created.map(t => t.title).sort(), ['已完成的行动项', '确认培训场地', '补充测试报告'])
  // repeat → duplicates
  const again = projectReport(store, { op: 'extract', id: 'meet1', actor: 'user', confirmed: true })
  assert.equal(again.counts.created, 0)
  assert.equal(again.counts.duplicate, 3)
  // not confirmed → pending
  const store2 = memoryStore(seedRecords())
  const p = projectReport(store2, { op: 'extract', id: 'meet1', actor: 'user' })
  assert.equal(p.counts.pending, 3)
  assert.equal(p.counts.created, 0)
})

test('extract validation: missing items, unknown meeting, bad due, foreign assignee', () => {
  const store = memoryStore(seedRecords())
  assert.throws(() => projectReport(store, { op: 'extract' }), { code: 'E_ITEMS' })
  assert.throws(() => projectReport(store, { op: 'extract', id: 'nope', actionItems: [] }), { code: 'E_MEETING' })
  const res = projectReport(store, {
    op: 'extract', projectId: 'p1', id: 'meet1', actor: 'user', confirmed: true,
    actionItems: [
      { title: '坏日期', ownerId: 'c1', due: 'not-a-date' },
      { title: '陌生人', ownerId: 'ghost' },
      { title: '没有项目', ownerId: 'c1', projectId: 'p9' },
      { title: '   ', ownerId: 'c1' },
    ],
  })
  assert.deepEqual(res.results.map(r => r.status), ['invalid', 'invalid', 'invalid', 'invalid'])
  assert.match(res.results[0].reason, /截止日期/)
  assert.match(res.results[1].reason, /负责人/)
  assert.match(res.results[2].reason, /项目不存在/)
  assert.match(res.results[3].reason, /标题为空/)
  assert.equal(res.counts.invalid, 4)
})

test('extract through report op: kind extract and extract:true', () => {
  const store = memoryStore(seedRecords())
  const res = projectReport(store, {
    op: 'report', kind: 'extract', projectId: 'p1', id: 'meet1', actor: 'user',
    actionItems: [{ title: '报告提取项', ownerId: 'c1', due: '2026-03-22' }],
  })
  assert.equal(res.op, 'extract')
  // report with extract:true returns items from the report's meetings
  const rep = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: 'p1', extract: true })
  assert.ok(Array.isArray(rep.items))
  assert.ok(rep.items.some(i => i.title === '补充测试报告' && i.ownerId === 'c1'))
  assert.ok(rep.record.meta.actions.length >= 3)
  // duplicate report keeps items when extract requested
  const dup = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: 'p1', extract: true, requestId: 'rep-x' })
  const dup2 = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: 'p1', extract: true, requestId: 'rep-x' })
  assert.equal(dup2.duplicate, true)
  assert.ok(dup2.items.length >= 3)
})

test('meeting upsert through report op (create then update), actions merged with task links', () => {
  const store = memoryStore(seedRecords())
  const created = projectReport(store, {
    op: 'report', kind: 'meeting', projectId: 'p1', actor: 'user', requestId: 'meet-req-1',
    record: {
      title: '需求评审会', due: '2026-03-19', members: ['c1', 'c2'],
      meta: {
        attendees: ['c1', 'c2', 'not-a-contact'],
        actionItems: [{ id: 'n1', title: '整理需求文档', ownerId: 'c1', due: '2026-03-22' }],
      },
    },
  })
  assert.equal(created.ok, true)
  const meet = created.record
  assert.equal(meet.kind, 'meeting')
  assert.equal(meet.title, '需求评审会')
  assert.equal(meet.projectId, 'p1')
  assert.equal(meet.meta.actions.length, 1)
  assert.equal(meet.meta.actions[0].status, 'pending')
  assert.deepEqual(meet.meta.attendees, ['c1', 'c2', 'not-a-contact'])
  assert.deepEqual(meet.members, ['c1', 'c2'])
  assert.equal(meet.meta.actions[0].status, 'pending')
  assert.equal(created.items[0].title, '整理需求文档')

  // confirm item → task created and stamped back to the meeting
  const ex = projectReport(store, { op: 'extract', id: meet.id, projectId: 'p1', actor: 'user', confirmed: true })
  assert.equal(ex.counts.created, 1)
  assert.ok(ex.createdIds[0])
  const after = store.records.get(meet.id)
  assert.equal(after.meta.actionItems[0].taskId, ex.createdIds[0])

  // update the meeting: replace action list; existing linkage is kept by id
  const updated = projectReport(store, {
    op: 'report', kind: 'meeting', projectId: 'p1', actor: 'user', id: meet.id,
    record: { meta: { actionItems: [{ id: 'n1', title: '整理需求文档', ownerId: 'c1' }, { id: 'n2', title: '准备演示环境', ownerId: 'c2' }] } },
  })
  assert.equal(updated.record.id, meet.id)
  assert.equal(updated.record.version, after.version + 1)
  assert.equal(updated.record.meta.actions.length, 2)
  assert.equal(updated.record.meta.actions.find(a => a.key === 'n1').taskId, ex.createdIds[0])
  assert.equal(updated.record.meta.actions.find(a => a.key === 'n2').status, 'pending')

  assert.throws(() => projectReport(store, { op: 'report', kind: 'meeting', projectId: 'p1', record: { title: 'x' }, id: 'missing' }), { code: 'E_NOT_FOUND' })
  assert.throws(() => projectReport(store, { op: 'report', kind: 'meeting', projectId: 'p1', record: { title: '' } }), { code: 'E_VALIDATION' })
  assert.throws(() => projectReport(store, { op: 'report', kind: 'meeting', projectId: 'p2', id: 'meet1' }), { code: 'E_VALIDATION' })
})

test('meeting upsert without title uses input.title and dedupes by requestId', () => {
  const store = memoryStore(seedRecords())
  const a = projectReport(store, { op: 'report', kind: 'meeting', projectId: 'p1', title: '站会', record: {}, requestId: 'meet-same' })
  const b = projectReport(store, { op: 'report', kind: 'meeting', projectId: 'p1', title: '站会', record: {}, requestId: 'meet-same' })
  assert.equal(a.record.title, '站会')
  assert.equal(b.record.id, a.record.id)
  assert.equal([...store.records.values()].filter(r => r.kind === 'meeting' && r.title === '站会').length, 1)
})

test('meetingActionItems normalizes strings/objects', () => {
  const items = meetingActionItems({ meta: { actionItems: ['A', { text: 'B', ownerId: 'c1', due: '2026-03-20' }, { title: '' }] } })
  assert.equal(items.length, 2)
  assert.equal(items[0].title, 'A')
  assert.equal(items[1].ownerId, 'c1')
  assert.equal(items[1].confirmed, false)
})

test('invalid inputs throw typed errors', () => {
  const store = memoryStore(seedRecords())
  assert.throws(() => projectReport(store, { op: 'nope' }), { code: 'E_OP' })
  assert.throws(() => projectReport(store, null), { code: 'E_INPUT' })
  assert.throws(() => projectReport(store, { op: 'report', period: 'year' }), { code: 'E_PERIOD' })
  assert.throws(() => projectReport(store, { op: 'report', date: '2026-02-30' }), { code: 'E_DATE' })
  assert.throws(() => projectReport(null, { op: 'report' }), { code: 'E_STORE' })
})

test('kind=log work logs (meta.hours + meta.date/createdAt) count as period hours, rule logs do not', () => {
  const store = memoryStore([
    { id: 'p1', kind: 'project', title: '长沙交付', status: 'active' },
    { id: 'p2', kind: 'project', title: '成都交付', status: 'active' },
    { id: 'c1', kind: 'contact', title: '张三', status: 'open' },
    { id: 'c2', kind: 'contact', title: '李四', status: 'open' },
    { id: 'w1', kind: 'log', title: '工作日志：接口联调', projectId: 'p1', ownerId: 'c1', status: 'open', meta: { hours: 3, date: '2026-03-17' } },
    // no meta.date → createdAt date is used
    { id: 'w2', kind: 'log', title: '工作日志：现场培训', projectId: 'p1', ownerId: 'c2', status: 'open', createdAt: ISO('2026-03-18T03:00:00Z'), meta: { hours: 2 } },
    { id: 'w3', kind: 'log', title: '工作日志：上次交付', projectId: 'p2', ownerId: 'c2', status: 'open', meta: { hours: 5, date: '2026-03-10' } },
    // rule / automation logs: no hours or a stray number → never workload
    { id: 'rl1', kind: 'log', title: '[rule] notify', projectId: 'p1', ownerId: 'c1', status: 'open', meta: { ruleId: 'r1', action: { type: 'report' }, status: 'ok' }, createdAt: ISO('2026-03-17T04:00:00Z') },
    { id: 'rl2', kind: 'log', title: '[rule] escalate', projectId: 'p1', status: 'open', meta: { ruleId: 'r1', hours: 9, count: 2 }, createdAt: ISO('2026-03-17T05:00:00Z') },
  ])

  // day 03-17: w1 3h; w2 (03-18) and w3 (03-10) excluded; rule logs excluded
  const day17 = projectReport(store, { op: 'report', period: 'day', date: '2026-03-17', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(day17.report.stats.totalHours, 3)
  assert.deepEqual(day17.report.stats.workload.map(w => [w.memberId, w.hours]), [['c1', 3]])
  assert.deepEqual(day17.report.stats.workLogs.map(l => l.id), ['w1'])
  assert.equal(day17.report.stats.workLogs[0].dateLabel, '2026-03-17')

  // day 03-18: w2 2h via createdAt
  const day18 = projectReport(store, { op: 'report', period: 'day', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(day18.report.stats.totalHours, 2)
  assert.deepEqual(day18.report.stats.workLogs.map(l => l.id), ['w2'])

  // week 03-16..03-22: w1 + w2; w3 (previous week) excluded
  const week = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false, projectId: 'p1' })
  assert.equal(week.report.stats.totalHours, 5)
  assert.deepEqual(Object.fromEntries(week.report.stats.workload.map(w => [w.memberId, w.hours])), { c1: 3, c2: 2 })
  assert.deepEqual(week.report.stats.workLogs.map(l => l.id).sort(), ['w1', 'w2'])
  // logs show up in the report content
  assert.match(week.report.markdown, /工作日志：接口联调（张三，长沙交付，3 小时）/)
  assert.match(week.report.markdown, /工作日志：现场培训（李四，长沙交付，2 小时）/)
  assert.match(week.report.markdown, /工作日志：2 条（5 小时）/)
  assert.doesNotMatch(week.report.markdown, /\[rule\]/)
  // project p1 hours include its logs
  assert.equal(week.report.stats.projects[0].hours, 5)

  // week 03-09..03-15: only w3 (5h, p2)
  const prev = projectReport(store, { op: 'report', period: 'week', date: '2026-03-11', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(prev.report.stats.totalHours, 5)
  assert.deepEqual(prev.report.stats.workLogs.map(l => l.id), ['w3'])

  // month 03: w1+w2+w3 = 10h, each log once
  const month = projectReport(store, { op: 'report', period: 'month', date: '2026-03-18', now: '2026-03-18T10:00:00Z', persist: false })
  assert.equal(month.report.stats.totalHours, 10)
  assert.equal(month.report.stats.workLogs.length, 3)
})

test('undated task hours are counted in exactly one period (no double counting across day/week/month)', () => {
  const base = [
    { id: 'p1', kind: 'project', title: 'P', status: 'active' },
    { id: 'c1', kind: 'contact', title: 'C1', status: 'open' },
  ]
  // (a) open task with meta.hours and no dates → anchored to "now" only
  const storeA = memoryStore([...base, { id: 't1', kind: 'task', title: '无日期任务', projectId: 'p1', ownerId: 'c1', status: 'todo', meta: { hours: 4 } }])
  const now = '2026-03-18T10:00:00Z'
  const periods = [
    ['day', '2026-03-17'], ['day', '2026-03-18'], ['week', '2026-03-11'], ['week', '2026-03-18'],
    ['week', '2026-03-25'], ['month', '2026-02-15'], ['month', '2026-03-18'], ['month', '2026-04-15'],
  ]
  const counted = periods.map(([period, date]) => projectReport(storeA, { op: 'report', period, date, now, projectId: 'p1', persist: false }).report.stats.totalHours)
  assert.deepEqual(counted, [0, 4, 0, 4, 0, 0, 4, 0]) // only the periods containing now (03-18 day, its week, 03 month)
  assert.deepEqual(periods.filter((_, i) => counted[i] > 0).map(([p]) => p), ['day', 'week', 'month']) // same instant, nested periods

  // (b) done task with an explicit done date in the past → anchored to that date
  const storeB = memoryStore([...base, {
    id: 't2', kind: 'task', title: '已完成任务', projectId: 'p1', ownerId: 'c1', status: 'done', meta: { hours: 6, doneAt: ISO('2026-03-10T08:00:00Z') },
  }])
  const doneCounts = [['day', '2026-03-10'], ['week', '2026-03-11'], ['week', '2026-03-18'], ['month', '2026-03-18']].map(([period, date]) =>
    projectReport(storeB, { op: 'report', period, date, now, projectId: 'p1', persist: false }).report.stats.totalHours)
  assert.deepEqual(doneCounts, [6, 6, 0, 6])

  // (c) task-level hours partly covered by dated workLog: dated parts count in their own day,
  // the undated remainder only in the anchored period
  const storeC = memoryStore([...base, {
    id: 't3', kind: 'task', title: '部分记录', projectId: 'p1', ownerId: 'c1', status: 'todo',
    meta: { hours: 4, workLog: [{ date: '2026-03-16', hours: 1 }, { date: '2026-03-17', hours: 1 }] },
  }])
  const c16 = projectReport(storeC, { op: 'report', period: 'day', date: '2026-03-16', now, projectId: 'p1', persist: false }).report.stats.totalHours
  const c17 = projectReport(storeC, { op: 'report', period: 'day', date: '2026-03-17', now, projectId: 'p1', persist: false }).report.stats.totalHours
  const c18 = projectReport(storeC, { op: 'report', period: 'day', date: '2026-03-18', now, projectId: 'p1', persist: false }).report.stats.totalHours
  assert.deepEqual([c16, c17, c18], [1, 1, 2]) // 1 + 1 + 2 remainder; none repeated
  assert.equal(c16 + c17 + c18, 4)
})

test('real store + work logs: 工作日志计入周期工时，规则日志不计入，无日期任务不跨周期重复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dk-report-log-test-'))
  const store = createProjectStore({ root: dir })
  try {
    const mk = (record) => store.dispatch({ op: 'create', record }).record
    const p = mk({ kind: 'project', title: '演示项目', status: 'active' })
    const c = mk({ kind: 'contact', title: '张三' })
    // work log with meta.date
    mk({ kind: 'log', title: '工作日志：需求梳理', projectId: p.id, ownerId: c.id, meta: { hours: 3, date: '2026-03-17' } })
    // work log with meta.hours only → counted on its createdAt day (real createdAt = today)
    mk({ kind: 'log', title: '工作日志：当天记录', projectId: p.id, ownerId: c.id, meta: { hours: 2 } })
    // rule logs: no hours / stray number, must not count
    mk({ kind: 'log', title: '[rule] report', projectId: p.id, meta: { ruleId: 'r1', hours: 8, status: 'ok' } })
    // undated task-level hours
    mk({ kind: 'task', title: '无日期任务', projectId: p.id, ownerId: c.id, meta: { hours: 5 } })

    const day17 = projectReport(store, { op: 'report', period: 'day', date: '2026-03-17', now: '2026-03-18T10:00:00Z', projectId: p.id, persist: false })
    assert.equal(day17.report.stats.totalHours, 3)
    assert.deepEqual(day17.report.stats.workLogs.map(l => l.title), ['工作日志：需求梳理'])
    assert.match(day17.report.markdown, /工作日志：需求梳理（张三，演示项目，3 小时）/)

    // 03-18 period: the undated 5h task is anchored to now (03-18); the second log has no
    // meta.date, so it is counted on the real createdAt day (today), not in the 03-18 report
    const day18 = projectReport(store, { op: 'report', period: 'day', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: p.id, persist: false })
    assert.equal(day18.report.stats.totalHours, 5)
    assert.equal(day18.report.stats.workLogs.length, 0)
    // the log without meta.date shows up on its createdAt day (real today)
    const today = new Date()
    const p2 = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    const dayToday = projectReport(store, { op: 'report', period: 'day', date: p2, now: '2026-03-18T10:00:00Z', projectId: p.id, persist: false })
    assert.equal(dayToday.report.stats.workLogs.length, 1)
    assert.equal(dayToday.report.stats.workLogs[0].title, '工作日志：当天记录')
    assert.equal(dayToday.report.stats.workLogs[0].hours, 2)
    // week 03-16..03-22: 3h dated log + 5h undated task = 8h; the undated log belongs to today
    // (real createdAt) which may fall in this or another week, so only its own report shows it.
    const week = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: p.id, persist: false })
    assert.equal(week.report.stats.totalHours, 8)
    assert.equal(week.report.stats.workLogs.length, 1)
    assert.doesNotMatch(week.report.markdown, /\[rule\]/)
    assert.match(week.report.markdown, /工作日志：1 条（3 小时）/)
    // a later week does not count the undated task again
    const nextWeek = projectReport(store, { op: 'report', period: 'week', date: '2026-03-25', now: '2026-03-18T10:00:00Z', projectId: p.id, persist: false })
    assert.equal(nextWeek.report.stats.totalHours, 0)

    const snap = store.dispatch({ op: 'snapshot', kind: 'log' }).records
    assert.equal(snap.length, 3)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('works with the real SQLite project store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dk-report-test-'))
  const store = createProjectStore({ root: dir })
  try {
    const mk = (record) => store.dispatch({ op: 'create', record }).record
    const p = mk({ kind: 'project', title: '演示项目', status: 'active' })
    const c = mk({ kind: 'contact', title: '负责人' })
    const tDone = mk({ kind: 'task', title: '完成任务', projectId: p.id, ownerId: c.id, status: 'todo', due: '2026-03-17', meta: { hours: 4 } })
    store.dispatch({ op: 'transition', id: tDone.id, version: tDone.version, status: 'done' })
    mk({ kind: 'task', title: '逾期任务', projectId: p.id, ownerId: c.id, status: 'todo', due: '2026-03-16' })
    mk({ kind: 'risk', title: '关键风险', projectId: p.id, status: 'open', due: '2026-03-15', meta: { level: 'high' } })
    mk({ kind: 'meeting', title: '评审会', projectId: p.id, members: [c.id], meta: { heldAt: ISO('2026-03-16T03:00:00Z'), actionItems: [{ id: 'm1', title: '确认验收标准', ownerId: c.id, due: '2026-03-20' }] } })
    const res = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: p.id, requestId: 'real-1', actor: 'user' })
    assert.equal(res.ok, true)
    assert.equal(res.report.summary.myProject.tasks.done, 1)
    assert.equal(res.report.stats.overdue.length, 2)
    // tDone has no workLog; its 4 task-level hours are undated and anchored to now (03-18 week)
    assert.equal(res.report.stats.totalHours, 4)
    assert.match(res.report.markdown, /评审会/)
    assert.match(res.report.markdown, /确认验收标准/)
    // stored record
    const snap = store.dispatch({ op: 'snapshot', kind: 'report' }).records
    assert.equal(snap.length, 1)
    assert.equal(snap[0].detail, res.report.markdown)
    // idempotent replay
    const again = projectReport(store, { op: 'report', period: 'week', date: '2026-03-18', now: '2026-03-18T10:00:00Z', projectId: p.id, requestId: 'real-1', actor: 'user' })
    assert.equal(again.duplicate, true)
    assert.equal(again.reportId, res.reportId)
    // extract meeting items → task
    const meetId = store.dispatch({ op: 'snapshot', kind: 'meeting' }).records[0].id
    const ex = projectReport(store, { op: 'extract', id: meetId, actor: 'user', confirmed: true })
    assert.equal(ex.counts.created, 1)
    assert.ok(ex.createdIds[0])
    const tasks = store.dispatch({ op: 'snapshot', kind: 'task' }).records
    assert.ok(tasks.some(t => t.id === ex.createdIds[0] && t.meta.meetingId === meetId))
    // meeting stamped
    const meet = store.dispatch({ op: 'snapshot', kind: 'meeting' }).records.find(m => m.id === meetId)
    assert.equal(meet.meta.actionItems[0].taskId, ex.createdIds[0])
    // repeat → duplicate
    const ex2 = projectReport(store, { op: 'extract', id: meetId, actor: 'user', confirmed: true })
    assert.equal(ex2.counts.created, 0)
    assert.equal(ex2.counts.duplicate, 1)
    // upsert meeting via report op
    const newMeet = projectReport(store, { op: 'report', kind: 'meeting', projectId: p.id, record: { title: '新的会议', meta: { actionItems: [{ title: '行动A', ownerId: c.id }] } } })
    assert.equal(newMeet.record.kind, 'meeting')
    assert.equal(newMeet.record.version, 1)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
