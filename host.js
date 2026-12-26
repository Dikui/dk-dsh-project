/**
 * Host half of dk-dsh-canvas.
 *
 * 1. Registers Agent Tools (`canvas_restore`, `canvas_open`, `canvas_patch`, `canvas_read_state`,
 *    `canvas_write_state`, `canvas_list`) so DeepSeek / any DSH model can build,
 *    inspect, hot-patch, and read/write live user whiteboard states directly.
 * 2. Registers bundled runtime Skill `canvas-builder` with Quiet dark-mode whiteboard
 *    and self-contained Web App quality rules + static checker integration.
 * 3. Exposes same-origin authenticated JSON bridge `/api/dk-dsh-canvas/dispatch`
 *    (supporting both `ctx.connection.fetch` and `ctx.webServer` for Web + Desktop).
 */

import { readFileSync } from 'node:fs'
import { isAbsolute, parse, resolve } from 'node:path'
import { createCanvasStore } from './src/store.js'
import { canvasThread } from './src/thread.js'
import { createProjectRuntime, projectTools, projectSkill } from './src/project-runtime.js'

export const ROUTE_PATH = '/api/dk-dsh-canvas/dispatch'
const REQUEST_HEADER = 'x-dk-dsh-canvas'
const DESKTOP_HEADER = 'x-dk-dsh-canvas-desktop'
const MAX_BODY_BYTES = 6 * 1024 * 1024
const SKILL_NAME = 'canvas-builder'
const SKILL_FILE = new URL('./skills/canvas-builder.md', import.meta.url)

const ALLOWED_ACTIONS = new Set([
  'project',
  'poll',
  'list',
  'open',
  'patch',
  'read',
  'restoreVersion',
  'writeState',
  'readState',
  'exportFile',
  'delete',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validAbsolute(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0') && isAbsolute(value)
}

/** Standard Schema Host configuration */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dk-dsh-canvas',
    validate(raw) {
      const input = raw === undefined ? {} : raw
      if (!isRecord(input)) return { issues: [{ message: 'Host 配置必须是对象', path: [] }] }
      const issues = []
      for (const key of Object.keys(input)) {
        if (!['root','enableBotDelivery'].includes(key)) issues.push({ message: `未知配置项：${key}`, path: [key] })
      }
      let root
      if (input.root !== undefined) {
        if (!validAbsolute(input.root) || resolve(input.root) !== input.root || input.root === parse(input.root).root) {
          issues.push({ message: 'root 必须是规范化的绝对目录路径，且不能是文件系统根目录', path: ['root'] })
        } else {
          root = input.root
        }
      }
      if (input.enableBotDelivery !== undefined && typeof input.enableBotDelivery !== 'boolean') issues.push({ message: 'enableBotDelivery 必须是布尔值', path: ['enableBotDelivery'] })
      if (issues.length > 0) return { issues }
      return { value: { ...(root ? { root } : {}), ...(input.enableBotDelivery === true ? { enableBotDelivery: true } : {}) } }
    },
  },
}

export const inject = ['sessionProjections']

export async function apply(ctx, config = {}) {
  await ctx.sessionProjections.register(canvasThread)
  const settings = isRecord(config) ? config : {}
  const store = createCanvasStore({ root: settings.root })
  const projects = createProjectRuntime(ctx, store.rootDir, settings, store)
  ctx.effect(() => {
    projects.start()
    return () => projects.close()
  }, 'dk-dsh-canvas: project lifecycle')

  async function dispatch(action, input = {}, actor = 'user') {
    if (!ALLOWED_ACTIONS.has(action)) throw new Error(`不支持的操作：${action}`)
    const payload = isRecord(input) ? input : {}
    switch (action) {
      case 'project':
        return projects.dispatch(payload, actor)
      case 'poll':
        return store.pollStatus(payload.sessionId)
      case 'list':
        return store.listDocs({ sessionId: payload.sessionId })
      case 'open':
        return store.openOrSaveDoc(payload)
      case 'patch':
        return store.patchDoc(payload)
      case 'read':
        return store.readDoc(payload)
      case 'restoreVersion':
        return store.restoreVersion(payload)
      case 'writeState':
        return store.writeState({ ...payload, actor })
      case 'readState':
        return store.readState(payload)
      case 'exportFile':
        return store.exportToFile(payload)
      case 'delete':
        return store.deleteDoc(payload)
      default:
        throw new Error(`未知操作：${action}`)
    }
  }

  ctx.inject(['tools'], (child) => {
    for (const tool of [...buildAgentTools(store), ...projectTools(projects)]) {
      child.effect(() => child.tools.register(tool), `dk-dsh-canvas: tool ${tool.name}`)
    }
  })

  ctx.inject(['skills'], (child) => {
    child.effect(() => child.skills.register(projectSkill()), 'dk-dsh-canvas: skill project-assistant')
    child.effect(() => child.skills.register(runtimeSkill()), 'dk-dsh-canvas: skill canvas-builder')
  })

  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    child.effect(() => child.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleFetchBridge(request, dispatch),
    }), 'dk-dsh-canvas: connection.fetch route')
  })

  ctx.inject(['webServer'], (child) => {
    if (ctx.get?.('connection')?.fetch?.register) return
    const desktop = child.get?.('profileContext')?.name === 'desktop'
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: ROUTE_PATH,
      auth: 'required',
      handler: (req, res, peer) => handleNodeHttpBridge(child.webServer, req, res, peer, dispatch, desktop),
    }), 'dk-dsh-canvas: webServer route')
  })
}

function runtimeSkill() {
  return {
    name: SKILL_NAME,
    description: '在 DSH 右侧交互画布 (Canvas) 中构建、预览、热更新并双向协同编辑单文件 Web 应用、战略白板、架构下钻图、React 仪表盘、3D 场景与文档。',
    source: 'runtime',
    provider: 'dk-dsh-canvas',
    invocation: { modelInvocable: true, userInvocable: true },
    content: readFileSync(SKILL_FILE, 'utf8'),
  }
}

const jsonToolOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

function sessionOfExec(exec) {
  return exec?.agent?.session?.id ?? exec?.session?.id ?? exec?.agent?.id ?? undefined
}

export function buildAgentTools(store) {
  return [
    {
      name: 'canvas_open',
      description: '在 DSH 右侧交互画布 (Canvas) 中新建、覆盖打开或加载本地单文件交互应用（支持 HTML / 战略白板 / React .jsx/.tsx / SVG / Markdown）。会自动执行静态质量自检并通知前端即时展开右侧画布预览；可选传入 stateJsonPath 预灌入 JSON 备份状态。',
      parameters: {
        type: 'object',
        properties: {
          docId: {
            type: 'string',
            description: '稳定的画布标识（小写字母、数字、短横线，例如 strategy-whiteboard）。迭代同一应用时保持不变以保留历史版本与本地持久化状态。',
          },
          title: { type: 'string', description: '画布标签页显示的标题，例如“战略白板 · Strategy Whiteboard”' },
          filename: { type: 'string', description: '文件名（含后缀 .html / .jsx / .tsx / .svg / .md）' },
          kind: {
            type: 'string',
            enum: ['html', 'react', 'svg', 'markdown'],
            description: '画布内容类型；省略时按后缀或内容自动推断',
          },
          content: { type: 'string', description: '完整的单文件自包含源码字符串（若传了 filePath 可省略以直接读取磁盘文件）' },
          filePath: { type: 'string', description: '可选：直接加载本机已有的 HTML/JSX/MD 绝对路径文件进入画布' },
          stateJsonPath: { type: 'string', description: '可选：本机 JSON 备份文件绝对路径（如战略白板导出备份），会自动灌入画布 localStorage 并建立本地双向同步' },
          summary: { type: 'string', description: '本版本简短变更说明（显示在版本历史时间轴中）' },
          syncToSourceFile: { type: 'boolean', description: '当绑定了 filePath 时，是否同时把新源码写回原文件，默认 false' },
        },
        additionalProperties: false,
      },
      output: jsonToolOutput,
      async execute(args = {}, exec) {
        const sessionId = sessionOfExec(exec)
        return store.openOrSaveDoc({ ...args, sessionId })
      },
    },
    {
      name: 'canvas_patch',
      description: '对已存在的 Canvas 画布源码执行精确的增量搜索替换补丁，生成新版本快照并热刷新右侧画布，无需全量重输长文件，也不会丢失用户的持久化状态。',
      parameters: {
        type: 'object',
        properties: {
          docId: { type: 'string', description: '目标画布 docId' },
          edits: {
            type: 'array',
            description: '按顺序执行的精确字符串替换列表',
            items: {
              type: 'object',
              properties: {
                oldText: { type: 'string', description: '原文件中待替换的精确文本片段（需唯一匹配）' },
                newText: { type: 'string', description: '替换后的新文本片段' },
                replaceAll: { type: 'boolean', description: '是否替换全部匹配项，默认 false' },
              },
              required: ['oldText', 'newText'],
              additionalProperties: false,
            },
          },
          summary: { type: 'string', description: '本次补丁的简短版本说明' },
          syncToSourceFile: { type: 'boolean', description: '若该画布关联了本地源文件，是否同步写回原文件，默认 true' },
        },
        required: ['docId', 'edits'],
        additionalProperties: false,
      },
      output: jsonToolOutput,
      async execute(args = {}, exec) {
        const sessionId = sessionOfExec(exec)
        return store.patchDoc({ ...args, sessionId })
      },
    },
    {
      name: 'canvas_read_state',
      description: '读取用户在 Canvas 画布界面上实时交互产生并落盘的最新结构化 JSON 状态（例如用户在战略白板上刚刚拖拽、修改或新增的卡片、项目分支、里程碑与待办清单）。在分析或修改现有交互白板前务必先调用此工具获取最新状态！',
      parameters: {
        type: 'object',
        properties: {
          docId: { type: 'string', description: '目标画布 docId' },
          key: { type: 'string', description: '可选：指定读取某个 localStorage 键名；省略时返回全部已解析 JSON 状态字典' },
          includeSource: { type: 'boolean', description: '是否同时返回当前画布源码，默认 false' },
        },
        required: ['docId'],
        additionalProperties: false,
      },
      output: jsonToolOutput,
      async execute(args = {}) {
        const stateInfo = await store.readState({ docId: args.docId, key: args.key })
        if (args.includeSource) {
          const doc = await store.readDoc({ docId: args.docId })
          return { ...stateInfo, version: doc.version, filename: doc.filename, content: doc.content }
        }
        return stateInfo
      },
    },
    {
      name: 'canvas_write_state',
      description: '直接更新 Canvas 画布关联的结构化持久化状态 JSON（不改动 HTML/JSX UI 代码），并通知前端画布实时热重载最新业务数据（如批量新增白板卡片、更新分支进度或切换待办状态）。',
      parameters: {
        type: 'object',
        properties: {
          docId: { type: 'string', description: '目标画布 docId' },
          key: { type: 'string', description: '要写入的 localStorage 状态键名（例如 strategy-board-v34）' },
          value: { description: '要写入的 JSON 对象或字符串（会自动序列化并落盘到 state.json）' },
        },
        required: ['docId', 'key', 'value'],
        additionalProperties: false,
      },
      output: jsonToolOutput,
      async execute(args = {}, exec) {
        const sessionId = sessionOfExec(exec)
        return store.writeState({
          docId: args.docId,
          key: args.key,
          value: args.value,
          actor: 'agent',
          sessionId,
        })
      },
    },
    {
      name: 'canvas_restore',
      description: '仅在用户指定恢复时，将画布历史源码恢复为最新版；保留当前交互数据，不写回关联文件。',
      parameters: {
        type: 'object', required: ['docId', 'version', 'expectedVersion'], additionalProperties: false,
        properties: { docId: { type: 'string' }, version: { type: 'integer', minimum: 1 }, expectedVersion: { type: 'integer', minimum: 1, description: '当前最新版本号' } },
      },
      output: jsonToolOutput,
      async execute(args, exec) {
        return store.restoreVersion({ ...args, sessionId: sessionOfExec(exec), syncToSourceFile: false })
      },
    },
    {
      name: 'canvas_list',
      description: '列出当前本地保存的所有 Canvas 画布文档、当前会话关联的活跃画布 ID、版本号与已持久化的状态键列表。',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      output: jsonToolOutput,
      async execute(_args = {}, exec) {
        const sessionId = sessionOfExec(exec)
        return store.listDocs({ sessionId })
      },
    },
  ]
}

async function handleFetchBridge(request, dispatch) {
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: { code: 'method_not_allowed', message: '只支持 POST 请求' } }, 405)
  const ct = request.headers.get('content-type') ?? ''
  if (!ct.toLowerCase().startsWith('application/json') || request.headers.get(REQUEST_HEADER) !== '1') {
    return jsonResponse({ ok: false, error: { code: 'forbidden', message: '请求头校验未通过' } }, 403)
  }
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== 'null' && !origin.startsWith('dsh-app:')) {
    try {
      const src = new URL(origin)
      const host = request.headers.get('host') ?? new URL(request.url).host
      if (new URL(`${src.protocol}//${host}`).host !== src.host) {
        return jsonResponse({ ok: false, error: { code: 'forbidden', message: '跨源请求被拒绝' } }, 403)
      }
    } catch {
      return jsonResponse({ ok: false, error: { code: 'forbidden', message: '无效的 Origin' } }, 403)
    }
  }

  const raw = await request.text()
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: { code: 'payload_too_large', message: '请求体过大' } }, 413)
  }
  let body
  try {
    body = JSON.parse(raw)
  } catch {
    return jsonResponse({ ok: false, error: { code: 'invalid_json', message: '请求体不是有效 JSON' } }, 400)
  }
  if (!isRecord(body) || typeof body.action !== 'string') {
    return jsonResponse({ ok: false, error: { code: 'invalid_request', message: '缺少 action 字段' } }, 400)
  }
  try {
    const result = await dispatch(body.action, body.input ?? {}, 'user')
    return jsonResponse({ ok: true, result: result ?? null }, 200)
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: { code: 'request_failed', message: err instanceof Error ? err.message : String(err) },
    }, 400)
  }
}

function jsonResponse(payload, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function handleNodeHttpBridge(_server, req, res, peer, dispatch, desktop) {
  try {
    if (peer && peer.principal && peer.principal.kind !== 'owner') {
      return sendNodeJson(res, 403, { ok: false, error: { code: 'forbidden', message: '需要 DSH owner 权限' } })
    }
    if (req.method !== 'POST') {
      return sendNodeJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: '只支持 POST 请求' } })
    }
    if (req.headers?.[REQUEST_HEADER] !== '1') {
      return sendNodeJson(res, 403, { ok: false, error: { code: 'forbidden', message: '缺少 Canvas 请求头标记' } })
    }
    const fetchSite = req.headers?.['sec-fetch-site']
    if (typeof fetchSite === 'string' && !['same-origin', 'none'].includes(fetchSite.trim().toLowerCase())) {
      return sendNodeJson(res, 403, { ok: false, error: { code: 'forbidden', message: '跨站请求被拒绝' } })
    }
    if (desktop && req.headers?.[DESKTOP_HEADER] === '1') {
      const addr = req.socket?.remoteAddress || ''
      if (addr && addr !== '127.0.0.1' && addr !== '::1' && addr !== '::ffff:127.0.0.1') {
        return sendNodeJson(res, 403, { ok: false, error: { code: 'forbidden', message: '桌面代理仅限本机访问' } })
      }
    }

    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk)
      total += buf.length
      if (total > MAX_BODY_BYTES) {
        return sendNodeJson(res, 413, { ok: false, error: { code: 'payload_too_large', message: '请求体过大' } })
      }
      chunks.push(buf)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!isRecord(body) || typeof body.action !== 'string') {
      return sendNodeJson(res, 400, { ok: false, error: { code: 'invalid_request', message: '无效请求结构' } })
    }
    const result = await dispatch(body.action, body.input ?? {}, 'user')
    sendNodeJson(res, 200, { ok: true, result: result ?? null })
  } catch (err) {
    sendNodeJson(res, 400, {
      ok: false,
      error: { code: 'request_failed', message: err instanceof Error ? err.message : String(err) },
    })
  }
}

function sendNodeJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
  })
  res.end(body)
}
