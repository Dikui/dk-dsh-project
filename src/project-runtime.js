import { readFileSync } from 'node:fs'
import { createProjectStore } from './project-store.js'
import { createProjectBot } from './project-bot.js'
import { createProjectAutomation } from './project-automation.js'
import { projectReport } from './project-reports.js'

// The bridge and tools share the same operations. Never take the caller identity from JSON.
export function createProjectRuntime(ctx, root, settings = {}) {
  const store = createProjectStore({ root })
  const bot = createProjectBot({ ctx, store, getBackend: () => settings.enableBotDelivery === true ? ctx.get?.('dkBots') : undefined })
  const automation = createProjectAutomation({ store, send: message => bot.send(message, { retryFailed: true }),
    report: input => projectReport(store, { ...input, actor: 'automation' }) })
  let closed = false
  return {
    start() { automation.start() },
    receive: message => bot.receive(message, { reply: false }),
    configure: adapters => bot.configure(adapters),
    async close() {
      if (closed) return
      closed = true
      try { await automation.close() } finally {
        try { await bot.close() } finally { store.close() }
      }
    },
    async dispatch(input, actor = 'agent') {
      if (closed) throw new Error('项目工作台已关闭')
      const args = { ...input, actor }
      switch (args.op) {
        case 'collect': return bot.receive(args.message, { reply: false })
        case 'channels': return bot.status()
        case 'report':
        case 'extract':
          return projectReport(store, args)
        case 'snapshot':
        case 'search':
        case 'create':
        case 'update':
        case 'transition':
        case 'convert':
          return store.dispatch(args)
        default: throw new Error('不支持的项目操作')
      }
    },
  }
}

export function projectSkill() {
  return {
    name: 'project-assistant', source: 'runtime', provider: 'dk-dsh-canvas',
    description: '通过项目工作台管理项目、联系人、任务与事项，整理会议和项目动态，设置跟进、规则并生成进度报告。',
    invocation: { modelInvocable: true, userInvocable: true },
    content: readFileSync(new URL('../skills/project-assistant.md', import.meta.url), 'utf8'),
  }
}

const str = { type: 'string' }
const textList = { type: 'array', items: str }
const id = { ...str, description: '目标记录 ID' }
const projectId = { ...str, description: '项目 ID，不是项目名称' }
const kind = { type: 'string', enum: 'project contact milestone matter task activity requirement issue risk decision change asset inbox followup rule log meeting report delivery'.split(' ') }
const record = { type: 'object', additionalProperties: false, properties: {
  kind, title: str, detail: str, projectId, ownerId: str, matterId: str, parentId: str,
  due: { ...str, description: 'ISO 日期或带时区时间' }, members: textList, dependsOn: textList,
  meta: { type: 'object', additionalProperties: true, description: '业务扩展字段，按 project-assistant 约定使用' },
} }
const requestId = { ...str, description: '同一写入重试时复用的唯一键，不同操作须不同' }
const output = { schema: { type: 'object', additionalProperties: true },
  render: (_, result) => [{ type: 'text', text: JSON.stringify(result) }] }
function tool(name, description, properties, required, execute) {
  return { name, description, parameters: { type: 'object', properties, required, additionalProperties: false }, output, execute }
}

export function projectTools(runtime) {
  return [
    tool('project_collect', '把获准采集的 Bot 消息登记到项目，不自动回复。渠道不明时先询问，不虚构来源。', {
      channel: str, chatKey: str, messageId: str, senderId: str, text: str, replyTo: str, projectId,
    }, ['channel','chatKey','messageId','senderId','text'], async message => runtime.receive(message)),
    tool('project_query', '按名称、类型、项目或 ID 查找项目记录，返回版本及分页。以 ID 查看详情。', {
      id, projectId, kind, query: str, status: str, trace: { type: 'boolean' }, offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    }, [], async (args = {}) => {
      const { id, offset = 0, limit = 20, ...filters } = args
      const { records } = await runtime.dispatch({ ...filters, op: filters.query ? 'search' : 'snapshot' })
      const rows = id ? records.filter(r => r.id === id) : records
      const page = rows.slice(offset, offset + Math.min(50, limit))
      return { total: rows.length, next: offset + page.length < rows.length ? offset + page.length : null,
        records: id ? page : page.map(({id, title, kind, version, projectId, status, due, ownerId, matterId, updatedAt}) =>
          ({id, title, kind, version, projectId, status, due, ownerId, matterId, updatedAt})) }
    }),
    tool('project_write', '创建或更新项目记录、流转状态或将收集箱内容转为任务/事项。决策、变更审批仅限人工。', {
      op: { type: 'string', enum: ['create', 'update', 'transition', 'convert'] }, record, id,
      version: { type: 'integer', minimum: 1, description: '非新建时必填，取查询结果的最新版本' },
      status: str, projectId, kind, requestId,
    }, ['op'], async args => {
      if (!['create', 'update', 'transition', 'convert'].includes(args.op)) throw new Error('未知写入操作')
      if (args.op !== 'create' && (!args.id || !Number.isInteger(args.version))) throw new Error('请先查询 id 和 version')
      return runtime.dispatch(args, 'agent')
    }),
    tool('project_report', '生成项目或跨项目报告，或预览会议行动项。会议转任务由人确认。', {
      op: { type: 'string', enum: ['report', 'extract'] }, projectId, id,
      period: { type: 'string', enum: ['day', 'week', 'month'] }, date: str, template: str,
      persist: { type: 'boolean' }, requestId,
    }, ['op'], async args => {
      if (!['report','extract'].includes(args.op)) throw new Error('未知报告操作')
      return runtime.dispatch({ ...args, confirmed: false, persist: Boolean(args.projectId && args.persist) }, 'agent')
    }),
  ]
}
