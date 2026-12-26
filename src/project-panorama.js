import { randomUUID } from 'node:crypto'
import { renderPanorama } from './panorama-view.js'

const kinds = new Set(['milestone', 'matter', 'task', 'issue', 'risk', 'activity', 'decision', 'change', 'meeting', 'followup'])
const text = value => typeof value === 'string' ? value.trim() : ''
const byDue = (a, b) => a.deadline - b.deadline || a.title.localeCompare(b.title)

// A calendar deadline stays valid for the entire local day. Freeze this decision
// here so opening a historical version next month cannot change its flags.
function deadline(due) {
  if (!due) return Infinity
  const date = Date.parse(due.length === 10 ? `${due}T23:59:59.999` : due)
  return Number.isFinite(date) ? date : Infinity
}

function taskTree(rows) {
  const children = new Map()
  for (const row of rows) {
    const parent = row.parentId || row.matterId
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(row)
  }
  const ordered = [], seen = new Set()
  // Iterative traversal also handles deep subtask chains and orphaned links.
  for (const root of [...(children.get(undefined) || []), ...rows]) {
    const stack = [[root, 0]]
    while (stack.length) {
      const [node, depth] = stack.pop()
      if (seen.has(node.id)) continue
      seen.add(node.id)
      node.depth = depth
      ordered.push(node)
      const list = children.get(node.id) || []
      for (let i = list.length - 1; i >= 0; i--) stack.push([list[i], depth + 1])
    }
  }
  return ordered
}

// Only allowlisted display fields enter the HTML. No raw meta, channel addresses,
// unrelated contacts, rule configuration, logs, or cross-project records.
export function panoramaData(records, projectId, now = new Date()) {
  const project = records.find(r => r.kind === 'project' && r.id === projectId)
  if (!project) throw new Error('未找到指定项目，无法生成全景画布')
  const names = new Map(records.filter(r => r.kind === 'contact').map(r => [r.id, r.title]))
  const selected = records.filter(r => r.projectId === projectId && kinds.has(r.kind))
  const byId = new Map(selected.map(r => [r.id, r]))
  const rows = [project, ...selected].map(r => {
    const { id, kind, title, detail, due, status, updatedAt } = r
    const task = kind === 'task' && status !== 'done'
    const deps = (r.dependsOn || []).filter(id => byId.has(id))
    const end = deadline(due)
    return {
      id, kind, title, detail, due, status, updatedAt, owner: names.get(r.ownerId),
      parentId: byId.has(r.parentId) ? r.parentId : undefined,
      matterId: byId.has(r.matterId) ? r.matterId : undefined,
      deps: deps.length ? deps : undefined, deadline: end,
      blocked: task && deps.some(id => byId.get(id).status !== 'done'),
      overdue: (task || (['followup', 'milestone', 'matter'].includes(kind) && status !== 'closed')) && end < now.getTime(),
    }
  })
  const tasks = rows.filter(r => r.kind === 'task')
  const work = taskTree(rows.filter(r => ['matter', 'task'].includes(r.kind)).sort(byDue))
  const milestones = rows.filter(r => r.kind === 'milestone').sort(byDue)
  const alerts = rows.filter(r => (['risk', 'issue'].includes(r.kind) && r.status !== 'closed') || r.overdue || r.blocked).sort(byDue)
  const activity = rows.filter(r => ['activity', 'decision', 'change', 'meeting'].includes(r.kind)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const next = rows.filter(r => (r.kind === 'task' && r.status !== 'done') || (r.kind === 'followup' && r.status !== 'closed')).sort(byDue)
  const meta = project.meta || {}
  const ids = list => list.map(r => r.id)
  for (const row of rows) delete row.deadline
  return {
    capturedAt: now.toISOString(), projectId, rows,
    goal: text(meta.goal) || text(meta.objective) || text(project.detail),
    phase: text(meta.phase) || text(meta.stage) || text(meta.currentStage),
    members: (project.members || []).map(id => names.get(id)).filter(Boolean),
    total: tasks.length, done: tasks.filter(r => r.status === 'done').length,
    sections: { overview: [projectId], milestones: ids(milestones), work: ids(work), alerts: ids(alerts), activity: ids(activity), next: ids(next) },
  }
}

export async function generatePanorama(store, canvas, projectId, lang, sessionId) {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('请指定项目 ID')
  const { records } = store.dispatch({ op: 'snapshot' })
  const data = panoramaData(records, projectId)
  const english = lang === 'en'
  const title = `${data.rows[0].title} · ${english ? 'Project panorama' : '项目全景'}`
  const doc = await canvas.openOrSaveDoc({
    docId: `panorama-${projectId}`, kind: 'html', title, sessionId,
    summary: `${english ? 'Project snapshot' : '项目全景快照'} · ${data.done}/${data.total}`,
    content: renderPanorama({ ...data, snapshotId: randomUUID() }, english),
  }, projectId)
  return { docId: doc.docId, title, version: doc.version, capturedAt: data.capturedAt, audit: doc.audit }
}
