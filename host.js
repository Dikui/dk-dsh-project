import { homedir } from 'node:os'
import { isAbsolute, join, parse, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { projectThread } from './src/thread.js'
import { isProjectStoreError } from './src/project-store.js'
import { createProjectRuntime, projectTools, projectSkill } from './src/project-runtime.js'
import { installOnDemand } from './on-demand.js'

// Keep the existing project bridge and database location across upgrades.
export const ROUTE_PATH = '/api/dk-dsh-canvas/dispatch'
const REQUEST_HEADER = 'x-dk-dsh-canvas'
const DESKTOP_HEADER = 'x-dk-dsh-canvas-desktop'
const MAX_BODY_BYTES = 6 * 1024 * 1024

function defaultProjectRoot() {
  const home = process.env.DSH_HOME
  return join(home && isAbsolute(home) ? home : join(homedir(), '.dsh'), 'dk-dsh-canvas')
}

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
    vendor: 'dk-dsh-project',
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

const OPEN_PROJECT_INSTRUCTIONS = readFileSync(new URL('./skills/project-assistant.md', import.meta.url), 'utf8')

export async function apply(ctx, config = {}) {
  await ctx.sessionProjections.register(projectThread)
  const settings = isRecord(config) ? config : {}
  const projects = createProjectRuntime(ctx, settings.root ?? defaultProjectRoot(), settings)
  ctx.effect(() => {
    projects.start()
    return () => projects.close()
  }, 'dk-dsh-project: project lifecycle')

  function dispatch(action, input) {
    if (action !== 'project') throw new Error(`不支持的操作：${action}`)
    return projects.dispatch(isRecord(input) ? input : {}, 'user')
  }

  ctx.inject(['tools'], (child) => {
    installOnDemand(child, {
      name: 'open_project',
      description: '查询或管理项目、联系人、任务、跟进和会议报告前，调用一次加载项目工具。',
      tools: projectTools(projects),
      instructions: OPEN_PROJECT_INSTRUCTIONS,
    })
  })

  ctx.inject(['skills'], (child) => {
    child.effect(() => child.skills.register(projectSkill()), 'dk-dsh-project: skill project-assistant')
  })

  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    child.effect(() => child.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleFetchBridge(request, dispatch),
    }), 'dk-dsh-project: connection.fetch route')
  })

  ctx.inject(['webServer'], (child) => {
    if (ctx.get?.('connection')?.fetch?.register) return
    const desktop = child.get?.('profileContext')?.name === 'desktop'
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: ROUTE_PATH,
      auth: 'required',
      handler: (req, res, peer) => handleNodeHttpBridge(child.webServer, req, res, peer, dispatch, desktop),
    }), 'dk-dsh-project: webServer route')
  })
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
    const result = await dispatch(body.action, body.input)
    return jsonResponse({ ok: true, result: result ?? null }, 200)
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: bridgeError(err),
    }, 400)
  }
}

function bridgeError(err) {
  return { code: isProjectStoreError(err) ? err.code : 'request_failed', message: err instanceof Error ? err.message : String(err) }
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
      return sendNodeJson(res, 403, { ok: false, error: { code: 'forbidden', message: '缺少项目请求头标记' } })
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
    const result = await dispatch(body.action, body.input)
    sendNodeJson(res, 200, { ok: true, result: result ?? null })
  } catch (err) {
    sendNodeJson(res, 400, {
      ok: false,
      error: bridgeError(err),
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
