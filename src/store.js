/**
 * Persistent Disk-Backed Canvas Document, Version & Two-Way State Store.
 *
 * Every Canvas document (`docId`) stores:
 * - Current source file (`<root>/<docId>/<filename>`) + optional linked external `sourcePath`
 * - Append-only version snapshots (`<root>/<docId>/versions/v001.txt`, ...) so users can
 *   step backward/forward across `v1 -> v2 -> v3` or diff iterations
 * - Live two-way `localStorage` state JSON (`<root>/<docId>/state.json`) automatically
 *   flushed whenever the user drags/edits cards inside the Canvas (e.g. Strategy Whiteboard),
 *   and readable directly by the DSH Agent via `canvas_read_state`!
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { auditCanvasArtifact, inferCanvasKind } from './check-canvas.js'
import { assembleSandboxHtml } from './sandbox-runtime.js'

const DOC_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/
const MAX_VERSIONS_PER_DOC = 60
const MAX_SOURCE_BYTES = 4 * 1024 * 1024

function defaultRootDir() {
  const dshHome = process.env.DSH_HOME && isAbsolute(process.env.DSH_HOME)
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(dshHome, 'dk-dsh-canvas')
}

export function slugifyDocId(raw = '') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72)
  return cleaned && DOC_ID_RE.test(cleaned) ? cleaned : `canvas-${Date.now().toString(36)}`
}

function defaultFilenameFor(docId, kind) {
  const ext = kind === 'react' ? '.jsx' : kind === 'markdown' ? '.md' : kind === 'svg' ? '.svg' : '.html'
  return `${docId}${ext}`
}

function sha256(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)
}

async function atomicWriteJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.tmp`
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
    await rename(tmp, filePath)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}

async function atomicWriteText(filePath, text) {
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.tmp`
  try {
    await writeFile(tmp, String(text ?? ''), 'utf8')
    await rename(tmp, filePath)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}

/**
 * Create a Canvas Store instance.
 * @param {{ root?: string }} [options]
 */
export function createCanvasStore(options = {}) {
  const rootDir = options.root && isAbsolute(options.root) ? resolve(options.root) : defaultRootDir()
  const docsDir = join(rootDir, 'docs')
  const sessionPointerFile = join(rootDir, 'sessions.json')

  // Monotonic event sequence so Client UI tabs auto-open/hot-refresh when an Agent tool mutates Canvas
  let globalRevision = 1
  let lastActiveEvent = null
  let writeChain = Promise.resolve()

  const serialize = (fn) => {
    const next = writeChain.then(fn, fn)
    writeChain = next.catch(() => {})
    return next
  }

  function docDir(docId) {
    if (!DOC_ID_RE.test(docId)) throw new Error(`无效的 Canvas 文档 ID：${docId}`)
    return join(docsDir, docId)
  }

  async function readMeta(docId) {
    try {
      const raw = await readFile(join(docDir(docId), 'meta.json'), 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  async function readStorageMap(docId) {
    try {
      const raw = await readFile(join(docDir(docId), 'state.json'), 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  async function readSessionPointers() {
    try {
      const raw = await readFile(sessionPointerFile, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  async function bindSessionDoc(sessionId, docId) {
    if (!sessionId || typeof sessionId !== 'string') return
    const map = await readSessionPointers()
    map[sessionId] = { docId, updatedAt: Date.now(), revision: globalRevision }
    await atomicWriteJson(sessionPointerFile, map)
  }

  function bumpEvent(type, docId, sessionId, extra = {}) {
    globalRevision += 1
    lastActiveEvent = {
      revision: globalRevision,
      type,
      docId,
      sessionId: sessionId || null,
      at: Date.now(),
      ...extra,
    }
    return lastActiveEvent
  }

  /**
   * List all Canvas documents sorted by `updatedAt` descending.
   */
  async function listDocs({ sessionId } = {}) {
    await mkdir(docsDir, { recursive: true })
    const entries = await readdir(docsDir, { withFileTypes: true }).catch(() => [])
    const items = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !DOC_ID_RE.test(entry.name)) continue
      const meta = await readMeta(entry.name)
      if (!meta) continue
      const storage = await readStorageMap(entry.name)
      items.push({
        docId: meta.docId,
        title: meta.title,
        filename: meta.filename,
        kind: meta.kind,
        version: meta.version,
        versionCount: Array.isArray(meta.versions) ? meta.versions.length : 1,
        ...(meta.panoramaProjectId && { panoramaProjectId: meta.panoramaProjectId }),
        sourcePath: meta.sourcePath || null,
        stateFilePath: meta.stateFilePath || join(docDir(meta.docId), 'state.json'),
        storageKeys: Object.keys(storage),
        sessionId: meta.sessionId || null,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        audit: meta.lastAudit || { ok: true, errors: [], warnings: [] },
      })
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    const pointers = await readSessionPointers()
    const activeDocId = (sessionId && pointers[sessionId]?.docId) || items[0]?.docId || null
    return {
      rootDir,
      revision: globalRevision,
      lastEvent: lastActiveEvent,
      activeDocId,
      items,
    }
  }

  /**
   * Open or create/update a Canvas document from inline content or an existing local file.
   */
  function openOrSaveDoc(input = {}, panoramaProjectId) {
    return serialize(async () => {
      let {
        docId,
        title,
        filename,
        kind,
        content,
        filePath,
        stateJsonPath,
        initialStorage,
        sessionId,
        summary,
        syncToSourceFile = false,
      } = input

      let resolvedSourcePath = null
      if (typeof filePath === 'string' && filePath.trim()) {
        if (!isAbsolute(filePath.trim())) {
          throw new Error('filePath 必须是本机绝对路径')
        }
        resolvedSourcePath = resolve(filePath.trim())
        const info = await stat(resolvedSourcePath)
        if (!info.isFile()) throw new Error(`路径不是普通文件：${resolvedSourcePath}`)
        if (info.size > MAX_SOURCE_BYTES) throw new Error(`文件超过 4 MiB 上限：${resolvedSourcePath}`)
        if (content === undefined) {
          content = await readFile(resolvedSourcePath, 'utf8')
        }
        if (!filename) filename = basename(resolvedSourcePath)
      }

      const resolvedDocId = docId && DOC_ID_RE.test(docId)
        ? docId
        : slugifyDocId(docId || filename || title || 'canvas-app')

      const existing = await readMeta(resolvedDocId)
      // Only the project runtime can assign provenance. Check under the write lock.
      if (panoramaProjectId && existing && (existing.panoramaProjectId !== panoramaProjectId || existing.sourcePath)) {
        throw new Error('全景画布标识已被其他作品占用，未覆盖原件')
      }
      if (input.createOnly && existing) throw new Error('画布已存在，请重新新建')
      if (input.expectedVersion !== undefined && input.expectedVersion !== existing?.version) throw new Error('版本已变化，请先导出草稿再刷新')
      if (content === undefined && existing) {
        content = await readFile(join(docDir(resolvedDocId), existing.filename), 'utf8')
      }
      if (typeof content !== 'string') {
        throw new Error('必须提供 content 字符串或有效的本地 filePath')
      }
      if (Buffer.byteLength(content, 'utf8') > MAX_SOURCE_BYTES) {
        throw new Error('Canvas 源码超过 4 MiB 上限')
      }

      const resolvedKind = kind || inferCanvasKind(filename || existing?.filename || '', content)
      const resolvedFilename = filename || existing?.filename || defaultFilenameFor(resolvedDocId, resolvedKind)
      if (/[\\/\0]/.test(resolvedFilename) || /^(?:\.{1,2}|meta\.json|state\.json|versions)$/i.test(resolvedFilename)) throw new Error('无效的画布文件名')
      const resolvedTitle = (typeof title === 'string' && title.trim())
        || existing?.title
        || extractHtmlTitle(content)
        || resolvedFilename.replace(extname(resolvedFilename), '')

      let prevContent
      if (existing) {
        prevContent = await readFile(join(docDir(resolvedDocId), existing.filename), 'utf8').catch(() => undefined)
      }

      const audit = auditCanvasArtifact({
        filename: resolvedFilename,
        content,
        kind: resolvedKind,
        previousContent: prevContent,
      })

      const dir = docDir(resolvedDocId)
      const versionsDir = join(dir, 'versions')
      await mkdir(versionsDir, { recursive: true })

      const now = Date.now()
      const digest = sha256(content)
      const versions = Array.isArray(existing?.versions) ? [...existing.versions] : []
      const lastVer = versions.at(-1)
      let versionNum = existing?.version || 0

      if (!lastVer || lastVer.digest !== digest) {
        versionNum += 1
        const verTag = `v${String(versionNum).padStart(3, '0')}`
        const verFile = `${verTag}${extname(resolvedFilename) || '.txt'}`
        await atomicWriteText(join(versionsDir, verFile), content)
        versions.push({
          version: versionNum,
          file: verFile,
          digest,
          bytes: Buffer.byteLength(content, 'utf8'),
          summary: typeof summary === 'string' && summary.trim() ? summary.trim().slice(0, 200) : (versionNum === 1 ? '初始创建' : '更新内容'),
          at: now,
        })
        while (versions.length > MAX_VERSIONS_PER_DOC) {
          const dropped = versions.shift()
          if (dropped?.file) await rm(join(versionsDir, dropped.file), { force: true }).catch(() => {})
        }
      }

      await atomicWriteText(join(dir, resolvedFilename), content)

      const targetSourcePath = resolvedSourcePath || existing?.sourcePath || null
      if (syncToSourceFile && targetSourcePath && existsSync(dirname(targetSourcePath))) {
        await atomicWriteText(targetSourcePath, content)
      }

      // Hydrate or merge initialStorage / external backup JSON (e.g. strategy-whiteboard-backup-*.json)
      let storageMap = await readStorageMap(resolvedDocId)
      if (typeof stateJsonPath === 'string' && stateJsonPath.trim()) {
        if (!isAbsolute(stateJsonPath.trim())) throw new Error('stateJsonPath 必须是绝对路径')
        const rawBackup = await readFile(resolve(stateJsonPath.trim()), 'utf8')
        const parsedBackup = JSON.parse(rawBackup)
        const detectedKey = detectHtmlStorageKey(content) || 'canvas-state'
        storageMap[detectedKey] = JSON.stringify(parsedBackup)
      }
      if (initialStorage && typeof initialStorage === 'object' && !Array.isArray(initialStorage)) {
        for (const [k, v] of Object.entries(initialStorage)) {
          storageMap[String(k)] = typeof v === 'string' ? v : JSON.stringify(v)
        }
      }
      if (Object.keys(storageMap).length > 0) {
        await atomicWriteJson(join(dir, 'state.json'), storageMap)
      }

      const meta = {
        docId: resolvedDocId,
        panoramaProjectId: panoramaProjectId || existing?.panoramaProjectId,
        title: resolvedTitle,
        filename: resolvedFilename,
        kind: resolvedKind,
        version: versionNum,
        versions,
        sourcePath: targetSourcePath,
        stateFilePath: join(dir, 'state.json'),
        sessionId: sessionId || existing?.sessionId || null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        lastAudit: audit,
      }
      await atomicWriteJson(join(dir, 'meta.json'), meta)
      if (sessionId) await bindSessionDoc(sessionId, resolvedDocId)
      // The project page navigates directly; don't also pop out every session's sidebar.
      const event = bumpEvent(panoramaProjectId && !sessionId ? 'panorama' : 'open', resolvedDocId, sessionId, { version: versionNum, title: resolvedTitle })

      return {
        docId: resolvedDocId,
        title: resolvedTitle,
        filename: resolvedFilename,
        kind: resolvedKind,
        version: versionNum,
        sourcePath: meta.sourcePath,
        stateFilePath: meta.stateFilePath,
        storageKeys: Object.keys(storageMap),
        audit,
        revision: event.revision,
      }
    })
  }

  /**
   * Apply exact search/replace patches on an existing Canvas document without retyping the whole file.
   */
  function patchDoc({ docId, edits, summary, sessionId, syncToSourceFile = true } = {}) {
    return serialize(async () => {
      const meta = await readMeta(docId)
      if (!meta) throw new Error(`未找到 Canvas 文档：${docId}`)
      if (!Array.isArray(edits) || edits.length === 0) {
        throw new Error('edits 必须是非空的替换数组 [{ oldText, newText }]')
      }
      const filePath = join(docDir(docId), meta.filename)
      let current = await readFile(filePath, 'utf8')
      for (let idx = 0; idx < edits.length; idx++) {
        const item = edits[idx]
        const oldText = item?.oldText
        const newText = item?.newText
        if (typeof oldText !== 'string' || oldText.length === 0 || typeof newText !== 'string') {
          throw new Error(`第 ${idx + 1} 项补丁必须包含非空 oldText 和字符串 newText`)
        }
        const firstIdx = current.indexOf(oldText)
        if (firstIdx === -1) {
          throw new Error(`第 ${idx + 1} 项补丁未能在文档 "${docId}" 中匹配到 oldText 片段`)
        }
        if (!item.replaceAll && current.indexOf(oldText, firstIdx + oldText.length) !== -1) {
          throw new Error(`第 ${idx + 1} 项补丁在文档 "${docId}" 中匹配到多处，请补充上下文或设 replaceAll=true`)
        }
        current = item.replaceAll
          ? current.split(oldText).join(newText)
          : current.slice(0, firstIdx) + newText + current.slice(firstIdx + oldText.length)
      }
      return openOrSaveDocInternal({
        meta,
        content: current,
        summary: summary || `增量修改 (${edits.length} 处)`,
        sessionId,
        syncToSourceFile,
      })
    })
  }

  async function openOrSaveDocInternal({ meta, content, summary, sessionId, syncToSourceFile }) {
    const dir = docDir(meta.docId)
    const prevContent = await readFile(join(dir, meta.filename), 'utf8').catch(() => undefined)
    const audit = auditCanvasArtifact({
      filename: meta.filename,
      content,
      kind: meta.kind,
      previousContent: prevContent,
    })
    const now = Date.now()
    const digest = sha256(content)
    const versions = Array.isArray(meta.versions) ? [...meta.versions] : []
    let versionNum = meta.version || 1
    if (versions.at(-1)?.digest !== digest) {
      versionNum += 1
      const verTag = `v${String(versionNum).padStart(3, '0')}`
      const verFile = `${verTag}${extname(meta.filename) || '.txt'}`
      await atomicWriteText(join(dir, 'versions', verFile), content)
      versions.push({
        version: versionNum,
        file: verFile,
        digest,
        bytes: Buffer.byteLength(content, 'utf8'),
        summary: summary || '增量补丁',
        at: now,
      })
    }
    await atomicWriteText(join(dir, meta.filename), content)
    if (syncToSourceFile && meta.sourcePath && existsSync(dirname(meta.sourcePath))) {
      await atomicWriteText(meta.sourcePath, content)
    }
    const updated = {
      ...meta,
      version: versionNum,
      versions,
      updatedAt: now,
      lastAudit: audit,
    }
    await atomicWriteJson(join(dir, 'meta.json'), updated)
    if (sessionId) await bindSessionDoc(sessionId, meta.docId)
    const event = bumpEvent('patch', meta.docId, sessionId, { version: versionNum, title: meta.title })
    return {
      docId: meta.docId,
      title: meta.title,
      filename: meta.filename,
      kind: meta.kind,
      version: versionNum,
      audit,
      revision: event.revision,
    }
  }

  /**
   * Read full Canvas document source, assembled iframe HTML, version history, and live persisted state.
   */
  async function readDoc({ docId, version } = {}) {
    const meta = await readMeta(docId)
    if (!meta) throw new Error(`未找到 Canvas 文档：${docId}`)
    const dir = docDir(docId)
    let content
    let selectedVersion = meta.version
    if (Number.isInteger(version) && version !== meta.version) {
      const entry = (meta.versions || []).find(v => v.version === version)
      if (!entry) throw new Error(`未找到版本 v${version}`)
      content = await readFile(join(dir, 'versions', entry.file), 'utf8')
      selectedVersion = entry.version
    } else {
      content = await readFile(join(dir, meta.filename), 'utf8')
    }
    const storage = await readStorageMap(docId)
    const assembledHtml = assembleSandboxHtml({
      docId: meta.docId,
      kind: meta.kind,
      title: meta.title,
      content,
      initialStorage: storage,
    })
    return {
      docId: meta.docId,
      title: meta.title,
      filename: meta.filename,
      kind: meta.kind,
      version: selectedVersion,
      latestVersion: meta.version,
      versions: meta.versions || [],
      sourcePath: meta.sourcePath || null,
      stateFilePath: meta.stateFilePath || join(dir, 'state.json'),
      content,
      assembledHtml,
      storage,
      audit: meta.lastAudit || { ok: true, errors: [], warnings: [] },
      updatedAt: meta.updatedAt,
      revision: globalRevision,
    }
  }

  /**
   * Restore a historical version as the current head version.
   */
  function restoreVersion({ docId, version, sessionId, expectedVersion, syncToSourceFile = true } = {}) {
    return serialize(async () => {
      const meta = await readMeta(docId)
      if (!meta) throw new Error(`未找到 Canvas 文档：${docId}`)
      if (expectedVersion !== undefined && expectedVersion !== meta.version) throw new Error('版本已变化，请刷新后再恢复')
      const entry = (meta.versions || []).find(v => v.version === Number(version))
      if (!entry) throw new Error(`未找到历史版本 v${version}`)
      const content = await readFile(join(docDir(docId), 'versions', entry.file), 'utf8')
      return openOrSaveDocInternal({
        meta,
        content,
        summary: `回滚自 v${entry.version}`,
        sessionId,
        syncToSourceFile,
      })
    })
  }

  /**
   * Persist live `localStorage` mutations coming from the user interacting with the Canvas UI
   * OR from the Agent programmatically updating structured state JSON!
   */
  function writeState({ docId, key, value, snapshot, merge = true, actor = 'user', sessionId } = {}) {
    return serialize(async () => {
      const meta = await readMeta(docId)
      if (!meta) throw new Error(`未找到 Canvas 文档：${docId}`)
      const dir = docDir(docId)
      let next = merge ? await readStorageMap(docId) : {}

      if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
        next = {}
        for (const [k, v] of Object.entries(snapshot)) {
          next[String(k)] = typeof v === 'string' ? v : JSON.stringify(v)
        }
      } else if (typeof key === 'string' && key.length > 0) {
        if (value === null || value === undefined) delete next[key]
        else next[key] = typeof value === 'string' ? value : JSON.stringify(value)
      }

      const statePath = join(dir, 'state.json')
      await atomicWriteJson(statePath, next)

      let event = null
      if (actor === 'agent') {
        event = bumpEvent('state-update', docId, sessionId, { storageKeys: Object.keys(next) })
      }
      return {
        docId,
        stateFilePath: statePath,
        storageKeys: Object.keys(next),
        revision: event ? event.revision : globalRevision,
      }
    })
  }

  /**
   * Read parsed JSON state stored by the Canvas app (e.g., Strategy Whiteboard cards, branches & todos).
   */
  async function readState({ docId, key } = {}) {
    const meta = await readMeta(docId)
    if (!meta) throw new Error(`未找到 Canvas 文档：${docId}`)
    const rawMap = await readStorageMap(docId)
    const parsedMap = {}
    for (const [k, raw] of Object.entries(rawMap)) {
      try {
        parsedMap[k] = JSON.parse(raw)
      } catch {
        parsedMap[k] = raw
      }
    }
    if (typeof key === 'string' && key.trim()) {
      return {
        docId,
        key,
        exists: Object.hasOwn(parsedMap, key),
        state: parsedMap[key] ?? null,
        stateFilePath: join(docDir(docId), 'state.json'),
      }
    }
    const detectedKey = Object.keys(parsedMap)[0] || null
    return {
      docId,
      title: meta.title,
      detectedKey,
      storageKeys: Object.keys(parsedMap),
      state: parsedMap,
      stateFilePath: join(docDir(docId), 'state.json'),
    }
  }

  /**
   * Export Canvas source or state JSON directly to a local file path on disk.
   */
  function exportToFile({ docId, targetPath, what = 'source' } = {}) {
    return serialize(async () => {
      if (typeof targetPath !== 'string' || !isAbsolute(targetPath.trim())) {
        throw new Error('targetPath 必须是本机绝对路径')
      }
      const dest = resolve(targetPath.trim())
      const meta = await readMeta(docId)
      if (!meta) throw new Error(`未找到 Canvas 文档：${docId}`)
      const dir = docDir(docId)

      if (what === 'state') {
        const storage = await readStorageMap(docId)
        const keys = Object.keys(storage)
        const payload = keys.length === 1 ? safeParse(storage[keys[0]]) : Object.fromEntries(keys.map(k => [k, safeParse(storage[k])]))
        await atomicWriteJson(dest, payload)
      } else {
        const source = await readFile(join(dir, meta.filename), 'utf8')
        await atomicWriteText(dest, source)
      }
      return { ok: true, docId, targetPath: dest, what }
    })
  }

  /**
   * Delete a Canvas document and its history.
   */
  function deleteDoc({ docId } = {}) {
    return serialize(async () => {
      const dir = docDir(docId)
      await rm(dir, { recursive: true, force: true })
      bumpEvent('delete', docId, null)
      return { ok: true, docId }
    })
  }

  return {
    rootDir,
    listDocs,
    openOrSaveDoc,
    patchDoc,
    readDoc,
    restoreVersion,
    writeState,
    readState,
    exportToFile,
    deleteDoc,
    pollStatus: async (sessionId) => {
      const pointers = await readSessionPointers()
      return {
        revision: globalRevision,
        lastEvent: lastActiveEvent,
        sessionDocId: (sessionId && pointers[sessionId]?.docId) || null,
      }
    },
  }
}

function safeParse(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function extractHtmlTitle(html) {
  const m = /<title[^>]*>([^<]+)<\/title>/i.exec(String(html || ''))
  return m ? m[1].trim() : ''
}

export function detectHtmlStorageKey(html) {
  const constMatch = /\bSTORAGE_KEY\s*=\s*['"]([^'"]+)['"]/.exec(String(html || ''))
  if (constMatch) return constMatch[1]
  const setMatch = /localStorage\.(?:getItem|setItem)\s*\(\s*['"]([^'"]+)['"]/.exec(String(html || ''))
  return setMatch ? setMatch[1] : null
}
