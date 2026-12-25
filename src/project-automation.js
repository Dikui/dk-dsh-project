/**
 * Project Automation: in-DSH schedulable follow-up & rule engine.
 *
 *   createProjectAutomation({ store, send, report }) -> { start(), close(), tick(), run(id) }
 *
 * Rules live in the project store as `kind: 'rule'` records (status active | paused). Their
 * `meta` follows the UI rule-editor schema:
 *   meta = {
 *     trigger: { type: 'schedule'|'periodic'|'silent'|'event'|'promise'|'timeout',
 *                at?, everyMs?, quietMinutes?, event?, dueAt?, afterMs?, onStatus? },
 *     action:  { type: 'notify'|'escalate'|'create-followup'|'report'|'transition',
 *                to?, title?, body?, ownerId?, target?, to?, kind?, projectId?, period? },
 *     enabled?: boolean,
 *   }
 * Watch triggers (silent/event/promise/timeout) look at `meta.trigger.recordId` or, when it
 * is absent, at the rule's `matterId`/`parentId` and the records under it.
 *
 * Every execution attempt is persisted as a `kind: 'log'` record with meta
 * { ruleId, requestId, trigger, action, status: 'ok'|'failed'|'escalated', detail, error?,
 *   attempts, occurrenceAt, occurrence, reportRecordId?, followupRecordId? }.
 * The `requestId` is a deterministic occurrence key, so a restarted process never repeats a
 * succeeded side effect; failed attempts retry with backoff up to `maxAttempts`.
 * Outbound effects only ever go through the injected `send` / `report` callbacks; with
 * neither injected nothing leaves the process (failures are recorded, never thrown).
 */

const UNITS = { ms: 1, s: 1000, sec: 1000, second: 1000, m: 60_000, min: 60_000, minute: 60_000, h: 3_600_000, hour: 3_600_000, d: 86_400_000, day: 86_400_000 }
const PENDING = new Set(['open', 'waiting', 'todo', 'doing', 'review'])
const COMPLETED = new Set(['closed', 'done', 'fulfilled', 'completed'])
const TRIGGER_TYPES = new Set(['schedule', 'periodic', 'silent', 'event', 'promise', 'timeout'])
const DEFAULT_RETRY_BASE_MS = 60_000

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function first(...values) {
  for (const v of values) if (v !== undefined && v !== null) return v
  return undefined
}

/** Parse epoch ms numbers, Date objects, ISO strings, or short durations like '30m', '2h', '1d'. */
function toMs(value) {
  if (value === undefined || value === null || value === '') return undefined
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : undefined
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text)
  const d = /^\+?(\d+(?:\.\d+)?)\s*(ms|s|sec|second|m|min|minute|h|hour|d|day)s?$/i.exec(text)
  if (d) return Number(d[1]) * UNITS[d[2].toLowerCase()]
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) ? parsed : undefined
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (isObj(value)) {
    return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function shortHash(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36).padStart(7, '0')
}

/** Human-readable reason from an { ok:false, error } result or thrown value. */
function errorText(error, fallback) {
  if (typeof error === 'string' && error) return error
  if (isObj(error)) return error.message || error.code || fallback
  return error ? String(error) : fallback
}

/** Stable idempotency key for one rule occurrence. */
export function occurrenceKey(ruleId, occurrence) {
  return `auto:${ruleId}:${shortHash(stable(occurrence))}`
}

/** Normalise a rule record into { rule, meta, trigger, action, projectId }. */
export function normalizeRule(rule) {
  const meta = isObj(rule.meta) ? rule.meta : {}
  const trigger = isObj(meta.trigger) ? { ...meta.trigger } : {}
  trigger.type = String(trigger.type || '').toLowerCase()
  const action = isObj(meta.action) ? { ...meta.action } : {}
  action.type = String(first(action.type, 'notify')).toLowerCase()
  return { rule, meta, trigger, action, projectId: first(rule.projectId, trigger.projectId, action.projectId, meta.projectId) }
}

function reportPeriod(value) {
  const p = String(value || 'day').toLowerCase()
  if (p === 'weekly' || p === 'week') return 'week'
  if (p === 'monthly' || p === 'month') return 'month'
  return 'day'
}

/**
 * @param {{
 *   store: { dispatch: Function },
 *   send?: Function,
 *   report?: Function,
 *   clock?: (() => number) | { now: () => number },
 *   intervalMs?: number,
 *   maxAttempts?: number,
 *   retryBaseMs?: number,
 *   actor?: string,
 * }} options
 */
export function createProjectAutomation(options = {}) {
  if (!isObj(options) || !options.store || typeof options.store.dispatch !== 'function') {
    throw new TypeError('createProjectAutomation requires a store with dispatch()')
  }
  const { store, send, report, clock, intervalMs = 60_000, maxAttempts = 4, retryBaseMs = DEFAULT_RETRY_BASE_MS, actor = 'automation' } = options
  let timer = null
  let closed = false
  // Highest clock value already processed. A clock that moves backwards must not make
  // time-based triggers fire early (or re-enter a slot); we advance from the high-water mark.
  let lastNow

  function logicalNow(at) {
    const raw = at === undefined ? nowMs() : at
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return lastNow ?? Date.now()
    if (lastNow !== undefined && raw < lastNow) return lastNow
    lastNow = raw
    return raw
  }

  function nowMs() {
    if (typeof clock === 'function') return clock()
    if (clock && typeof clock.now === 'function') return clock.now()
    return Date.now()
  }

  async function snapshot() {
    const result = await store.dispatch({ op: 'snapshot' })
    const records = Array.isArray(result) ? result : (isObj(result) && Array.isArray(result.records) ? result.records : [])
    return records.filter(isObj)
  }

  async function createRecord(record, status) {
    // The store owns id/version/timestamps and only accepts the kind's default status at
    // create time; a non-default status is reached by a follow-up transition.
    const { id: _id, version: _v, createdAt: _c, updatedAt: _u, status: inlineStatus, ...body } = record || {}
    // Drop empty optional fields the store would reject as invalid references.
    for (const key of ['projectId', 'ownerId', 'matterId', 'parentId', 'due', 'detail']) {
      if (body[key] === undefined || body[key] === null || body[key] === '') delete body[key]
    }
    const wanted = inlineStatus ?? status
    const created = unwrap(await store.dispatch({ op: 'create', record: body, actor }))
    if (created && typeof wanted === 'string' && created.status !== wanted) {
      try { return unwrap(await store.dispatch({ op: 'transition', id: created.id, status: wanted, actor })) } catch { return created }
    }
    return created
  }

  function unwrap(result) {
    return isObj(result) && isObj(result.record) ? result.record : result
  }

  async function updateRecord(id, patch, version, baseMeta) {
    // The store replaces `meta` wholesale, so merge it here; everything else is a partial patch.
    const input = { op: 'update', id, actor, record: patch }
    if (patch && isObj(patch.meta) && isObj(baseMeta)) input.record = { ...patch, meta: { ...baseMeta, ...patch.meta } }
    if (version !== undefined) input.version = version
    return unwrap(await store.dispatch(input))
  }

  async function transitionRecord(id, status) {
    return unwrap(await store.dispatch({ op: 'transition', id, status, actor }))
  }

  /** The project a rule belongs to, when it exists; archived projects stop all automation. */
  function projectOfRule(rule, all) {
    const id = rule.projectId
    if (!id) return null
    const hit = all.projects.get(id)
    return hit || { id, status: 'active', missing: true }
  }

  /** Same-project check for references the automation follows (undefined when either side is unknown). */
  function sameProject(ruleProjectId, record) {
    if (!ruleProjectId || !record || !record.projectId) return true
    return record.projectId === ruleProjectId
  }

  /** Active rule in a project that is not archived (a project not in the snapshot is not gated). */
  function isRuleLive(info, all) {
    if (!info.rule || info.rule.status !== 'active' || info.meta.enabled === false) return false
    const project = projectOfRule(info.rule, all)
    if (project && project.status === 'archived') return false
    return true
  }

  function indexRecords(records) {
    const rules = []
    const others = []
    const logs = new Map()
    for (const rec of records) {
      if (rec.kind === 'rule') rules.push(rec)
      else if (rec.kind === 'log') {
        const key = rec.meta?.requestId
        if (typeof key === 'string' && !logs.has(key)) logs.set(key, rec)
      } else others.push(rec)
    }
    const projects = new Map()
    for (const rec of records) if (rec.kind === 'project') projects.set(rec.id, rec)
    return { rules, others, logs, projects }
  }

  /** Latest successful occurrence time for a rule (only occurrences of the same trigger type count). */
  function lastSuccessAt(logs, ruleId, triggerType) {
    let best
    for (const log of logs.values()) {
      const m = log.meta || {}
      if (m.ruleId !== ruleId || m.trigger !== triggerType) continue
      if (m.status !== 'ok' && m.status !== 'escalated') continue
      const at = toMs(m.occurrence?.at ?? m.occurrenceAt)
      if (at !== undefined && (best === undefined || at > best)) best = at
    }
    return best
  }

  /** Find the record a watch trigger watches. */
  function findWatched(info, others) {
    const { rule, trigger } = info
    const projectId = info.projectId || rule.projectId
    const id = trigger.recordId || rule.matterId || rule.parentId
    if (id) {
      const hit = others.find(r => r.id === id)
      // A record in another project is never watched, even if the id was copied into the rule.
      if (hit && sameProject(projectId, hit)) return hit
    }
    const matterId = rule.matterId || rule.parentId
    if (matterId) {
      const pool = others.filter(r => r.kind === 'followup' && r.matterId === matterId && PENDING.has(r.status) && sameProject(projectId, r))
      if (pool.length === 1) return pool[0]
    }
    return null
  }

  /**
   * Compute the due occurrence for a rule at time `now`, or null when nothing is due.
   * Returns { at, occurrence }; `occurrence` is the deterministic key payload.
   */
  function dueOccurrence(info, others, now, lastOk) {
    const { rule, trigger, action, meta } = info
    const created = first(toMs(rule.createdAt), now)
    switch (trigger.type) {
      case 'schedule': {
        const at = toMs(first(trigger.at, trigger.dueAt, rule.due))
        if (at === undefined || at > now) return null
        return { at, occurrence: { type: 'schedule', at } }
      }
      case 'periodic': {
        const every = toMs(first(trigger.everyMs, trigger.intervalMs, trigger.interval, meta.everyMs))
        if (!every || every <= 0) return null
        const anchor = first(toMs(trigger.at), created)
        if (now < anchor) return null
        let at = anchor + Math.floor((now - anchor) / every) * every
        if (lastOk !== undefined && at <= lastOk) {
          at = anchor + (Math.floor((lastOk - anchor) / every) + 1) * every
          if (at > now) return null
        }
        return { at, occurrence: { type: 'periodic', at, period: first(trigger.period, action.period) } }
      }
      case 'silent': {
        const silence = toMs(first(trigger.silenceMs, trigger.quietMinutes !== undefined ? Number(trigger.quietMinutes) * 60_000 : undefined))
        if (!silence || silence < 0) return null
        const watched = findWatched(info, others)
        const lastActivity = first(toMs(trigger.since),
          watched ? toMs(first(watched.updatedAt, watched.meta?.lastActivityAt)) : undefined, created)
        if (now - lastActivity < silence) return null
        return { at: lastActivity + silence, occurrence: { type: 'silent', recordId: watched?.id, since: lastActivity } }
      }
      case 'event': {
        const watched = findWatched(info, others)
        if (!watched) return null
        const ev = watched.meta?.lastEvent
        if (!ev) return null
        const evType = typeof ev === 'string' ? ev : first(ev.type, ev.name, ev.event)
        if (trigger.event && evType !== trigger.event) return null
        if (trigger.onStatus) {
          const statuses = Array.isArray(trigger.onStatus) ? trigger.onStatus : [trigger.onStatus]
          if (!statuses.includes(watched.status)) return null
        }
        const evAt = first(toMs(typeof ev === 'object' ? ev.at : undefined), toMs(watched.meta?.lastEventAt), toMs(watched.updatedAt), created)
        if (evAt > now) return null
        return { at: evAt, occurrence: { type: 'event', recordId: watched.id, event: evType, at: evAt } }
      }
      case 'promise': {
        const watched = findWatched(info, others)
        const due = toMs(first(trigger.dueAt, trigger.at, rule.due, watched?.due))
        if (due === undefined || due > now) return null
        if (watched && !PENDING.has(watched.status)) return null
        return { at: due, occurrence: { type: 'promise', recordId: watched?.id, due } }
      }
      case 'timeout': {
        const watched = findWatched(info, others)
        if (!watched) return null
        const after = toMs(first(trigger.afterMs, trigger.timeoutMs, trigger.escalateAfterMs, meta.escalateAfterMs))
        // Reference start: explicit trigger start, else the watched record's startedAt/createdAt.
        // The rule's own createdAt is NOT used: the watched record predates the rule and its own
        // clock is the meaningful anchor (records from another clock are handled at the deadline).
        const rawSince = first(toMs(trigger.startedAt), toMs(watched.meta?.startedAt), toMs(watched.createdAt), created)
        const start = rawSince
        // With no explicit duration, time out at the watched record's due date (or trigger.dueAt).
        const dueAt = toMs(first(trigger.dueAt, watched.due))
        let deadline = after !== undefined ? start + after : (dueAt !== undefined ? dueAt : undefined)
        if (deadline === undefined) return null
        // A clock mismatch (record created in the future relative to now) acts as "time has come".
        if (deadline > now && start > now) deadline = now
        if (deadline > now) return null
        const afterMs = deadline - start
        if (trigger.onStatus) {
          const statuses = Array.isArray(trigger.onStatus) ? trigger.onStatus : [trigger.onStatus]
          if (!statuses.includes(watched.status)) return null
        } else if (!PENDING.has(watched.status)) {
          return null
        }
        return { at: deadline, occurrence: { type: 'timeout', recordId: watched.id, since: start, after: afterMs } }
      }
      default:
        return null
    }
  }

  function buildMessage(info, watched, requestId) {
    const { rule, action, trigger } = info
    const to = first(action.to, rule.ownerId)
    return {
      to: isObj(to) ? { ...to } : to,
      kind: 'reminder',
      title: action.title || rule.title,
      body: action.body || `${rule.title}（${rule.projectId || watched?.projectId || ''}）`,
      projectId: first(rule.projectId, watched?.projectId),
      matterId: first(watched?.kind === 'matter' ? watched.id : undefined, rule.matterId, watched?.matterId),
      ruleId: rule.id,
      requestId,
      meta: isObj(action.meta) ? { ...action.meta } : undefined,
    }
  }

  async function executeRule(info, watched, all, occurrence, key, now) {
    const { rule, action, trigger, meta } = info
    const existing = all.logs.get(key)
    if (existing) {
      if (existing.meta?.status !== 'failed') return { ruleId: rule.id, requestId: key, status: 'duplicate' }
      const previousAttempts = Number(existing.meta?.attempts || 1)
      if (previousAttempts >= maxAttempts) return { ruleId: rule.id, requestId: key, status: 'exhausted' }
      const lastAttempt = toMs(existing.meta?.lastAttemptAt)
      const delay = retryBaseMs * 2 ** Math.max(0, previousAttempts - 1)
      if (lastAttempt !== undefined && now - lastAttempt < delay) return { ruleId: rule.id, requestId: key, status: 'backoff' }
    }
    const attempts = existing ? Number(existing.meta?.attempts || 1) + 1 : 1
    let logRecord = existing || null

    const writeLog = async (patch) => {
      const metaFields = {
        ruleId: rule.id, requestId: key, trigger: trigger.type, action: action.type,
        occurrenceAt: occurrence.at, occurrence: occurrence.occurrence, attempts,
        ...patch,
      }
      try {
        if (logRecord) {
          return (logRecord = await updateRecord(logRecord.id, { title: `[rule] ${rule.title}: ${action.type}`, meta: metaFields }, logRecord.version, logRecord.meta))
        }
        return (logRecord = await createRecord({
          kind: 'log',
          projectId: info.projectId || watched?.projectId,
          ownerId: rule.ownerId,
          title: `[rule] ${rule.title}: ${action.type}`,
          detail: patch.detail || patch.error,
          meta: metaFields,
        }, patch.status === 'failed' ? 'open' : 'closed'))
      } catch {
        return null // recording failure never crashes the engine
      }
    }

    try {
      const kind = action.type
      let result
      if (kind === 'report') {
        if (typeof report !== 'function') throw new Error('report callback not configured')
        result = await report({
          op: 'report',
          projectId: first(rule.projectId, watched?.projectId),
          period: reportPeriod(first(action.period, trigger.period)),
          date: first(action.date, trigger.date) || new Date(now - new Date(now).getTimezoneOffset() * 60000).toISOString().slice(0, 10),
          title: action.title,
          template: action.template,
          source: 'auto',
          trigger: { ruleId: rule.id, runId: key, requestId: key },
          requestId: key,
          actor,
        })
        if (result && result.ok === false) throw new Error(errorText(result.error, 'report failed'))
        // With action.to the generated report is pushed to that recipient; a rejected send fails the run.
        if (action.to !== undefined && action.to !== null && action.to !== '') {
          if (typeof send !== 'function') throw new Error('send callback not configured')
          const pushed = await send({
            to: action.to,
            kind: 'report',
            title: first(action.title, result?.report?.title),
            body: first(result?.report?.body, result?.report?.markdown, action.body, `${rule.title}`),
            projectId: first(rule.projectId, watched?.projectId),
            ruleId: rule.id,
            requestId: key,
          })
          if (pushed && pushed.ok === false) throw new Error(errorText(pushed.error, 'send failed'))
          result = { ...result, sent: pushed }
        }
      } else if (kind === 'transition') {
        const target = first(action.target, watched?.id, trigger.recordId)
        const toStatus = action.status || action.to
        if (!target || !toStatus) throw new Error('transition action requires target and to')
        const projectId = info.projectId || rule.projectId
        const targetRecord = all.others.find(r => r.id === target)
        if (targetRecord && !sameProject(projectId, targetRecord)) throw new Error('transition target belongs to another project')
        result = await transitionRecord(target, toStatus)
      } else if (kind === 'create-followup' || kind === 'followup') {
        const record = await createRecord({
          kind: 'followup',
          title: action.title || `${rule.title} follow-up`,
          projectId: first(rule.projectId, watched?.projectId),
          ownerId: first(action.ownerId, watched?.ownerId, rule.ownerId),
          due: action.due || new Date(now + (toMs(action.dueIn) ?? 86_400_000)).toISOString(),
          matterId: first(watched?.kind === 'matter' ? watched.id : undefined, watched?.matterId, rule.matterId),
          detail: action.body,
          meta: { ruleId: rule.id, sourceId: watched?.id, requestId: key, reason: trigger.type, level: 1 },
        })
        result = { ok: true, record }
        const log = await writeLog({ status: 'ok', detail: record?.title, followupRecordId: record?.id })
        return { ruleId: rule.id, requestId: key, status: 'ok', record: log }
      } else if (kind === 'escalate') {
        if (typeof send !== 'function') throw new Error('send callback not configured')
        const msg = buildMessage(info, watched, key)
        msg.kind = 'escalation'
        const level = Math.max(Number(action.level || 1), Number(watched?.meta?.level || 0) + 1)
        msg.escalation = { level, ruleId: rule.id, sourceId: watched?.id, reason: trigger.type }
        const sent = await send(msg)
        if (sent && sent.ok === false) throw new Error(errorText(sent.error, 'send failed'))
        result = { ok: true, sent }
        if (action.transition !== false && watched) {
          const nextMeta = { ...(watched.meta || {}), level, escalatedAt: new Date(now).toISOString(), escalatedBy: rule.id }
          try {
            if (watched.kind === 'followup') {
              if (watched.status !== 'escalated') await transitionRecord(watched.id, 'escalated')
              await updateRecord(watched.id, { meta: nextMeta }, undefined, watched.meta)
            } else if (watched.kind === 'risk' || watched.kind === 'issue') {
              await updateRecord(watched.id, { meta: nextMeta }, watched.version, watched.meta)
            }
          } catch { /* escalation state update is best effort */ }
        }
        if (action.ownerId) {
          try {
            // matterId must point at a matter record, so only copy an actual matter reference.
            const matterRef = first(watched?.kind === 'matter' ? watched.id : undefined, watched?.matterId, rule.matterId)
            await createRecord({
              kind: 'followup',
              title: `升级跟进：${rule.title}`,
              projectId: first(rule.projectId, watched?.projectId),
              ownerId: action.ownerId,
              matterId: matterRef,
              detail: msg.body,
              meta: { ruleId: rule.id, sourceId: watched?.id, requestId: key, reason: 'escalation', level },
            })
          } catch { /* followup creation is best effort */ }
        }
      } else if (kind === 'notify' || kind === 'send') {
        if (typeof send !== 'function') throw new Error('send callback not configured')
        const sent = await send(buildMessage(info, watched, key))
        if (sent && sent.ok === false) throw new Error(errorText(sent.error, 'send failed'))
        result = { ok: true, sent }
      } else {
        throw new Error(`unsupported action: ${kind || '(none)'}`)
      }
      const reportRecordId = first(result?.report?.id, result?.reportId, result?.record?.id)
      const detail = first(action.body, result?.report?.title, result?.record?.title, result?.report?.markdown?.slice(0, 200))
      const log = await writeLog({ status: kind === 'escalate' ? 'escalated' : 'ok', detail, reportRecordId, lastAttemptAt: now })
      return { ruleId: rule.id, requestId: key, status: kind === 'escalate' ? 'escalated' : 'ok', record: log }
    } catch (err) {
      const error = errorText(err, 'automation failed')
      const log = await writeLog({ status: 'failed', error, detail: error, lastAttemptAt: now })
      return { ruleId: rule.id, requestId: key, status: 'failed', error, record: log }
    }
  }

  async function evaluateRule(rule, all, now) {
    const info = normalizeRule(rule)
    if (!isRuleLive(info, all)) return []
    if (!TRIGGER_TYPES.has(info.trigger.type)) return []
    const occurrence = dueOccurrence(info, all.others, now, lastSuccessAt(all.logs, rule.id, info.trigger.type))
    if (!occurrence) return []
    const key = occurrenceKey(rule.id, occurrence.occurrence)
    return [await executeRule(info, findWatched(info, all.others), all, occurrence, key, now)]
  }

  async function tick(at) {
    const now = logicalNow(at)
    if (closed) return { at: now, results: [], closed: true }
    const all = indexRecords(await snapshot())
    const results = []
    for (const rule of all.rules) {
      try {
        results.push(...await evaluateRule(rule, all, now))
      } catch (err) {
        results.push({ ruleId: rule.id, status: 'error', error: String(err?.message || err) })
      }
    }
    return { at: now, results }
  }

  /** Run a rule now; the occurrence key still deduplicates an already-completed slot. */
  async function run(id, at) {
    const now = logicalNow(at)
    const all = indexRecords(await snapshot())
    const rule = all.rules.find(r => r.id === id)
    if (!rule) return { id, results: [{ ruleId: id, status: 'missing', error: 'rule not found' }] }
    try {
      const info = normalizeRule(rule)
      if (!isRuleLive(info, all)) {
        // Paused/disabled rules (or rules in archived projects) never fire, even on an explicit run.
        const project = projectOfRule(info.rule, all)
        const reason = info.meta.enabled === false || info.rule.status !== 'active' ? 'paused' : (project?.status === 'archived' ? 'project-archived' : 'invalid')
        return { id, results: [{ ruleId: id, status: 'skipped', reason }] }
      }
      // Manual runs always use a manual occurrence key: an explicit run must not burn a
      // scheduled slot (the later tick should still fire it), while repeated manual runs dedupe.
      const occurrence = dueOccurrence(info, all.others, now, undefined)
      const occurrenceData = occurrence ?? { at: now, occurrence: { type: info.trigger.type, manual: true } }
      const key = occurrenceKey(rule.id, occurrenceData.occurrence)
      const outcome = await executeRule(info, findWatched(info, all.others), all, occurrenceData, key, now)
      return { id, results: [outcome] }
    } catch (err) {
      return { id, results: [{ ruleId: id, status: 'error', error: errorText(err, 'automation failed') }] }
    }
  }

  function start() {
    if (closed || timer) return
    const schedule = () => {
      if (closed) return
      timer = setTimeout(async () => {
        timer = null
        try { await tick() } catch { /* tick is failure-safe */ }
        schedule()
      }, intervalMs)
      if (typeof timer?.unref === 'function') timer.unref()
    }
    schedule()
  }

  function close() {
    closed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  return { start, close, tick, run }
}

export default createProjectAutomation
