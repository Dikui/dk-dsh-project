/**
 * Project Bot: a unified bot/channel seam for the project workspace.
 *
 * `createProjectBot({ ctx, store, adapters, config, getBackend, eventSink })` returns
 *   { send(message), receive(message), reply(outcome, text), close(), configure(adapters), status() }
 *
 * Channels: `CHANNELS` lists every channel, `EXTERNAL_CHANNELS` the IM/web ones.
 * `dkbots` is an explicit opt-in channel that delivers to an AI Bot through the
 * injected `getBackend()` (`backend.sendMessage({ botId, text, requestId, mode })`),
 * never to a human and never by default. Every other channel requires its own
 * configured adapter; without one `send` fails closed with BOT_NOT_CONFIGURED.
 *
 * Inbound receipts live in memory and are additionally backed by the stored
 * records (meta.botRequestId/textHash/messageId), so a redelivery after a
 * restart is deduplicated from the store. `eventSink(event)` is an optional
 * observer that receives each inbound outcome for durable journaling.
 *
 * Project resolution is deterministic: an ambiguous binding, contact or hint
 * never guesses a project; actionable items go to the inbox with
 * needsTriage=true instead.
 *
 * Adapter contract (one shape for every channel):
 *     { name, configured?, async send({ target, message, text }) -> { ok?, messageId?, id?, queued? } }
 *   `target` is derived from a contact record (meta.channel / meta.platform /
 *   meta.address / meta.chatKey ...), an explicit { channel, chatKey|address },
 *   or a "platform:address" string. Nothing leaves the process unless a
 *   configured adapter exists: `send` fails closed with BOT_NOT_CONFIGURED.
 *
 * `send` accepts the message shape the automation module builds:
 *   { to, kind, title, body|text, projectId, matterId, ruleId, requestId, meta }
 *   It is idempotent per requestId, returns { ok, channel, chatKey, messageId?,
 *   dedup?, queued? } or { ok:false, error:{ code, message } } (channel
 *   failures never throw).
 *
 * `receive` is the inbound seam: normalises (platform/chat/sender/messageId/
 * text/replyTo), de-duplicates, classifies + routes the message into the
 * store (log / task / followup / decision / issue / risk / inbox), keeps an
 * idempotent receipt by inbound requestId, and can reply through `send` with
 * reply correlation (only when the channel is configured).
 */
import { createHash } from 'node:crypto'

export const CHANNELS = ['web', 'feishu', 'weixin', 'wecom', 'telegram', 'dingtalk', 'slack', 'discord', 'qq', 'dkbots']

/** Channels that are external IM platforms; each needs an explicitly configured adapter. */
export const EXTERNAL_CHANNELS = ['web', 'feishu', 'weixin', 'wecom', 'telegram', 'dingtalk', 'slack', 'discord', 'qq']
const CHANNEL_ALIAS = {
  lark: 'feishu', wx: 'weixin', wechat: 'weixin', tg: 'telegram', '企业微信': 'wecom', 微信: 'weixin', 飞书: 'feishu',
  internal: 'web', dkbots: 'dkbots', 'dk-bots': 'dkbots', dkbot: 'dkbots',
}
const STATUS_KIND = { task: 'task', risk: 'risk', issue: 'issue', decision: 'decision', followup: 'followup', activity: 'log', help: 'log', question: 'log' }
const SETTLED_OUT = 500
const SETTLED_IN = 500

const normChannel = (raw) => {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  const key = raw.trim().toLowerCase()
  const resolved = CHANNEL_ALIAS[key] ?? key
  return CHANNELS.includes(resolved) ? resolved : undefined
}
const str = (v) => (typeof v === 'string' ? v.trim() : (typeof v === 'number' && Number.isFinite(v) ? String(v) : ''))
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const pick = (...vals) => { for (const v of vals) { const s = str(v); if (s) return s } return undefined }
const hashOf = (value, n = 12) => createHash('sha256').update(String(value)).digest('hex').slice(0, n)
const nowIso = () => new Date().toISOString()

function normalizeInbound(raw) {
  if (!isObj(raw)) { const e = new Error('inbound message must be an object'); e.code = 'INVALID_INBOUND'; throw e }
  const chat = isObj(raw.chat) ? raw.chat : {}
  const sender = isObj(raw.sender) ? raw.sender : {}
  const from = isObj(raw.from) ? raw.from : {}
  const meta = isObj(raw.meta) ? raw.meta : {}
  return {
    channel: normChannel(raw.channel ?? raw.platform ?? raw.via ?? meta.channel),
    chatKey: pick(raw.chatKey, raw.chatId, chat.key, raw.roomId, meta.chatKey),
    senderId: pick(raw.senderId, raw.userId, sender.id, from.id, meta.senderId),
    senderName: pick(raw.senderName, sender.name, from.name, meta.senderName),
    text: str(raw.text ?? raw.body ?? raw.content),
    messageId: pick(raw.messageId, raw.msgId, raw.id, meta.messageId),
    chatType: pick(raw.chatType, raw.type, chat.kind, meta.chatType),
    title: str(raw.title),
    replyTo: pick(raw.replyTo, raw.inReplyTo, raw.quoteId, meta.replyTo),
    projectId: pick(raw.projectId, raw.project, meta.projectId),
    at: raw.at ?? raw.time ?? raw.timestamp,
  }
}

/** Heuristic intent + urgency classification. Never authoritative; a hint only. */
export function classifyMessage(text) {
  const t = str(text)
  if (!t) return { intent: 'empty', level: 'info' }
  if (/^\/?(help|帮助|指令)\b/i.test(t)) return { intent: 'help', level: 'info' }
  if (/(风险|阻塞|blocked|blocker|严重|紧急)/i.test(t)) return { intent: 'risk', level: 'high' }
  if (/(决定了|决策|决定|decision|approved|批准|同意)/i.test(t)) return { intent: 'decision', level: 'high' }
  if (/(报错|错误|故障|bug|issue|失败|异常)/i.test(t)) return { intent: 'issue', level: 'high' }
  if (/(我的|我将|我来|todo|稍后|安排|计划|跟进|follow)/i.test(t)) return { intent: 'followup', level: 'normal' }
  if (/(今天|明天|周[一二三四五六日天]|截止|期限|deadline|due|之前)/i.test(t)) return { intent: 'task', level: 'normal' }
  if (/[?？]$/.test(t) || /(吗|什么|怎么|如何|何时)/.test(t)) return { intent: 'question', level: 'low' }
  return { intent: 'activity', level: 'info' }
}

export function createProjectBot({ ctx = {}, store, adapters, config, getBackend, eventSink, logger } = {}) {
  if (!store || typeof store.dispatch !== 'function') throw new TypeError('createProjectBot requires a store with dispatch(input)')
  const registered = new Map(Object.entries(isObj(adapters) ? adapters : {}).filter(([, v]) => v && typeof v.send === 'function'))
  const state = {
    closed: false,
    outbound: new Map(),     // requestId -> settled result
    outboundKeys: new Map(), // natural dedupe key -> requestId | result
    inboundSeen: new Map(),  // inbound dedupe key -> outcome
    receipts: new Map(),     // inbound requestId -> outcome (idempotent replay)
    sends: [],
    receives: [],
    counters: { sent: 0, failed: 0, duplicateOut: 0, duplicateIn: 0, received: 0, ignored: 0 },
  }
  // The dkBots backend is resolved lazily through the injected getter; it is
  // never discovered from ctx/global state and is only used by the dkbots channel.
  const backendOf = () => (typeof getBackend === 'function' ? getBackend() : undefined)
  // Small observer hook for hosts/tests that want a durable copy of each
  // inbound outcome; it never throws back into receive.
  const emit = (event) => { try { eventSink?.(event) } catch {} }
  if (isObj(config)) {
    for (const [k, v] of Object.entries(config)) {
      const ch = normChannel(k)
      if (ch && isObj(v) && !registered.has(ch)) {
        registered.set(ch, { name: ch, configured: false, ...v })
      }
    }
  }
  const log = (...a) => { try { (logger?.warn ?? ctx?.logger?.warn)?.(...a) } catch {} }

  function adapterFor(channel) {
    if (channel === 'dkbots') {
      // dkBots delivers to an AI Bot, not a human: it is never on by default.
      // It needs an explicit opt-in (config/channel flag, adapter entry, or the
      // dkbots.enabled() check) plus a working backend from getBackend().
      const b = backendOf()
      if (!b || typeof b.sendMessage !== 'function') return undefined
      const custom = registered.get('dkbots')
      if (custom && custom.configured === false) return undefined
      return custom && typeof custom.send === 'function'
        ? custom
        : { name: 'dkbots', configured: true, send: dkbotsSend }
    }
    const a = registered.get(channel)
    if (!a || typeof a.send !== 'function') return undefined
    if (a.configured === false) return undefined
    return a
  }

  async function dkbotsSend({ target, message, text }) {
    const botId = target.address ?? target.contactId
    const delivered = await backendOf().sendMessage({
      botId, text, requestId: message.requestId,
      ...(message.mode === 'steer' ? { mode: 'steer' } : {}),
    })
    return {
      ok: true,
      messageId: delivered?.requestId ?? message.requestId,
      queued: delivered?.durable !== true,
      delivered,
    }
  }

  function ensureOpen() {
    if (state.closed) { const e = new Error('project bot is closed'); e.code = 'BOT_CLOSED'; throw e }
  }

  function snapshot() {
    const out = store.dispatch({ op: 'snapshot' })
    return Array.isArray(out?.records) ? out.records : []
  }

  const remember = (map, key, value, cap = 1000) => {
    if (map.has(key)) map.delete(key)
    map.set(key, value)
    if (map.size > cap) map.delete(map.keys().next().value)
  }

  // --- recipient / target resolution ------------------------------------
  function contactTarget(rec) {
    const meta = isObj(rec.meta) ? rec.meta : {}
    const channel = normChannel(meta.channel ?? meta.platform ?? meta.via)
    return {
      channel,
      address: pick(meta.address, meta.chatKey, meta.chatId, meta.userId, meta.openId, meta.email, meta.botId, channel === 'dkbots' ? meta.botId : undefined, rec.id),
      contactId: rec.id,
      meta,
    }
  }

  function resolveTarget(to, records) {
    if (to === undefined || to === null) return {}
    if (typeof to === 'string') {
      const id = to.trim()
      if (!id) return {}
      const rec = records.find(r => r.id === id && r.kind === 'contact')
      if (rec) return contactTarget(rec)
      const colon = id.indexOf(':')
      if (colon > 0) {
        const ch = normChannel(id.slice(0, colon))
        if (ch) return { channel: ch, address: id.slice(colon + 1).trim() }
      }
      return { address: id }
    }
    if (!isObj(to)) return {}
    if (to.kind === 'contact' && typeof to.id === 'string') {
      const rec = records.find(r => r.id === to.id && r.kind === 'contact')
      if (rec) return contactTarget(rec)
      if (isObj(to.meta)) return contactTarget(to)
    }
    const channel = normChannel(to.channel ?? to.platform ?? to.via)
    return {
      channel,
      address: pick(to.address, to.chatKey, to.chatId, to.userId, to.openId, to.botId, to.id),
      contactId: pick(to.contactId, to.kind === 'contact' ? to.id : undefined),
      ...(channel === 'dkbots' && to.botId ? { address: pick(to.botId, to.address, to.id) } : {}),
    }
  }

  function shapeMessage(message) {
    if (!isObj(message)) throw new TypeError('send(message) expects an object')
    const title = str(message.title)
    const body = str(message.body ?? message.text ?? message.content)
    return {
      kind: str(message.kind) || 'notice',
      title,
      body,
      text: [title, body].filter(Boolean).join('\n').trim(),
      projectId: pick(message.projectId),
      matterId: pick(message.matterId),
      ruleId: pick(message.ruleId),
      requestId: pick(message.requestId),
      meta: isObj(message.meta) ? message.meta : undefined,
    }
  }

  // --- outbound ---------------------------------------------------------
  async function send(message, { retryFailed = false } = {}) {
    ensureOpen()
    const shape = shapeMessage(message)
    if (!shape.text) return { ok: false, error: { code: 'EMPTY_MESSAGE', message: 'message has no text' } }
    const records = snapshot()
    const resolved = resolveTarget(message.to, records)
    const channel = resolved.channel ?? normChannel(message.channel)
    const address = resolved.address
    const requestId = shape.requestId
    const natural = channel && address ? `${channel}|${address}|${shape.kind}|${hashOf(shape.text)}` : undefined
    if (requestId && state.outbound.has(requestId) && (!retryFailed || state.outbound.get(requestId).ok)) {
      state.counters.duplicateOut++
      return { ...state.outbound.get(requestId), dedup: true }
    }
    if (!requestId && natural) {
      const prevKey = state.outboundKeys.get(natural)
      if (prevKey && state.outbound.has(prevKey)) {
        state.counters.duplicateOut++
        const prev = state.outbound.get(prevKey)
        if (prev.ok) return { ...prev, dedup: true }
      }
    }
    const key = requestId ?? natural
    const settle = (result) => {
      if (key) remember(state.outbound, key, result, SETTLED_OUT)
      if (natural && key) remember(state.outboundKeys, natural, key, SETTLED_OUT)
      if (!result.ok) state.counters.failed++
      return result
    }
    if (!channel) return settle({ ok: false, channel, chatKey: address, error: { code: 'TARGET_UNRESOLVED', message: `cannot resolve a channel for recipient ${typeof message.to === 'string' ? message.to : '(none)'}` } })
    if (!address) return settle({ ok: false, channel, error: { code: 'TARGET_UNRESOLVED', message: `cannot resolve an address for ${channel}` } })
    const adapter = adapterFor(channel)
    if (!adapter) return settle({ ok: false, channel, chatKey: address, error: { code: 'BOT_NOT_CONFIGURED', message: `no ${channel} adapter is configured; nothing was sent` } })
    const target = { channel, address, chatKey: address, chatKind: resolved.meta?.chatType, contactId: resolved.contactId }
    let raw
    try {
      raw = await adapter.send({ target, message: shape, text: shape.text })
    } catch (error) {
      log('project-bot: send to %s failed: %s', channel, String(error?.message ?? error))
      return settle({ ok: false, channel, chatKey: address, error: { code: error?.code ?? 'SEND_FAILED', message: String(error?.message ?? error) } })
    }
    if (raw && raw.ok === false) {
      return settle({ ok: false, channel, chatKey: address, error: { code: raw.error?.code ?? 'SEND_FAILED', message: String(raw.error?.message ?? raw.error ?? 'send failed') } })
    }
    const messageId = isObj(raw) ? pick(raw.messageId, raw.id, raw.id?.messageId) : pick(raw)
    const result = {
      ok: true, channel, chatKey: address, contactId: resolved.contactId, kind: shape.kind,
      requestId, messageId, queued: isObj(raw) ? raw.queued === true : false, dedup: false,
    }
    state.counters.sent++
    state.sends.push({ at: nowIso(), channel, address, kind: shape.kind, requestId, projectId: shape.projectId, ok: true, messageId })
    if (state.sends.length > 200) state.sends.shift()
    return settle(result)
  }

  // --- inbound ----------------------------------------------------------
  const inboundDedupeKey = (inbound, text) => {
    const parts = [inbound.channel ?? '', inbound.chatKey ?? '', inbound.senderId ?? ''].join('|')
    return inbound.messageId ? `id:${parts}|${inbound.messageId}` : `hash:${parts}|${hashOf(text, 20)}`
  }

  const projectChatKeys = (project) => {
    const channels = isObj(project.meta?.channels) ? project.meta.channels : {}
    const out = []
    for (const [platform, v] of Object.entries(channels)) {
      if (isObj(v)) {
        const key = pick(v.chatKey, v.chatId, v.address, v.key)
        if (key) out.push({ platform: normChannel(platform), key })
      } else if (typeof v === 'string' && v.trim()) {
        out.push({ platform: normChannel(platform), key: v.trim() })
      }
    }
    return out
  }

  /**
   * Deterministic project resolution. Returns { project, how } when the
   * project is unambiguous, { project: undefined, how: 'none' } when nothing
   * matches, and { project: undefined, how: 'ambiguous', candidates } when the
   * signal points at several projects: ambiguous items always go to inbox for
   * human triage instead of guessing.
   */
  function findProject(records, inbound) {
    const projects = records.filter(r => r.kind === 'project')
    const explicit = str(inbound.projectId)
    if (explicit) {
      const p = projects.find(r => r.id === explicit)
      if (p) return { project: p, how: 'explicit' }
    }
    if (inbound.chatKey) {
      const bound = projects.filter(p => {
        const keys = projectChatKeys(p)
        const samePlatform = keys.filter(k => k.key === inbound.chatKey)
        if (samePlatform.length === 0) return false
        if (inbound.channel) return samePlatform.some(k => !k.platform || k.platform === inbound.channel)
        return true
      })
      if (bound.length === 1) return { project: bound[0], how: 'chat' }
      if (bound.length > 1) return { project: undefined, how: 'ambiguous', candidates: bound.map(p => p.id) }
    }
    if (inbound.senderId) {
      const byContact = projects.filter(r => isObj(r.meta) && r.meta.ownerContactId === inbound.senderId
        || (Array.isArray(r.members) && r.members.includes(inbound.senderId)))
      if (byContact.length === 1) return { project: byContact[0], how: 'contact' }
      if (byContact.length > 1) return { project: undefined, how: 'ambiguous', candidates: byContact.map(p => p.id) }
    }
    const asked = /^(?:项目|project)[:：\s]+([\p{L}\d_-]{2,})/iu.exec(inbound.text)?.[1]
      ?? /(?:^|\s)#([\p{L}\d_-]{2,})/u.exec(inbound.text)?.[1]
    if (asked) {
      const needle = asked.toLowerCase()
      const exact = projects.filter(p => p.id.toLowerCase() === needle || p.title.toLowerCase() === needle)
      if (exact.length === 1) return { project: exact[0], how: 'hint' }
      if (exact.length > 1) return { project: undefined, how: 'ambiguous', candidates: exact.map(p => p.id) }
      const partial = projects.filter(p => p.title.toLowerCase().includes(needle))
      if (partial.length === 1) return { project: partial[0], how: 'hint' }
      if (partial.length > 1) return { project: undefined, how: 'ambiguous', candidates: partial.map(p => p.id) }
      return { project: undefined, how: 'none', unmatchedHint: asked }
    }
    return { project: undefined, how: 'none' }
  }

  const actorOf = (inbound) => `bot:${inbound.channel ?? 'web'}:${inbound.senderName ?? inbound.senderId ?? 'unknown'}`.slice(0, 80)

  function fileInbound(inbound, classification, project, { requestId, projectHow, projectCandidates } = {}) {
    const actor = actorOf(inbound)
    const compact = (inbound.text || inbound.title || '(empty message)').replace(/\s+/g, ' ').trim()
    const title = compact.slice(0, 200)
    if (classification.intent === 'empty') return { kind: 'empty', record: null }
    if (classification.intent === 'help') return { kind: 'log', record: null, skipped: true }
    const kind = STATUS_KIND[classification.intent] ?? 'log'
    const meta = {
      source: 'bot', channel: inbound.channel, chatKey: inbound.chatKey, senderId: inbound.senderId,
      senderName: inbound.senderName, messageId: inbound.messageId, intent: classification.intent,
      level: classification.level, receivedAt: nowIso(), replyTo: inbound.replyTo,
      textHash: textHashOf(inbound.text), botRequestId: requestId, projectHow,
      ...(projectCandidates ? { projectCandidates } : {}),
    }
    if (!project) {
      // Without an unambiguous project the message must not be guessed into a
      // project record: non-trivial items wait in the inbox for triage, and a
      // plain chat line has nowhere to attach and is only reported.
      if (kind !== 'log') {
        const inbox = store.dispatch({
          op: 'create', actor,
          record: { kind: 'inbox', title, detail: inbound.text || undefined, status: 'open', meta: { ...meta, needsTriage: true, projectGuess: 'none', sourceChannel: inbound.channel } },
        })
        return { kind: 'inbox', record: inbox?.record ?? null, intent: classification.intent }
      }
      return { kind: 'log', record: null, unprojected: true }
    }
    const record = {
      kind, title, detail: inbound.text || undefined, projectId: project.id,
      status: kind === 'task' ? 'todo' : kind === 'decision' ? 'pending' : 'open', meta,
    }
    const out = store.dispatch({ op: 'create', actor, record })
    return { kind, record: out?.record ?? null, intent: classification.intent }
  }

  function textHashOf(text) { return hashOf(str(text), 20) }

  // Cross-restart inbound dedupe: the store keeps every bot-filed record, so a
  // redelivered message whose in-memory receipt was lost is recognised from
  // the stored record (source=bot + channel/chat/sender + messageId or textHash).
  function findStoredInbound(records, inbound, textHash) {
    const hasId = !!inbound.messageId
    for (const r of records) {
      const meta = isObj(r.meta) ? r.meta : {}
      if (meta.source !== 'bot') continue
      if ((meta.channel ?? '') !== (inbound.channel ?? '')) continue
      if ((meta.chatKey ?? '') !== (inbound.chatKey ?? '')) continue
      if ((meta.senderId ?? '') !== (inbound.senderId ?? '')) continue
      if (hasId) {
        if (String(meta.messageId ?? '') !== inbound.messageId) continue
      } else if (meta.textHash !== textHash) continue
      return r
    }
    return null
  }

  async function receive(rawMessage, options = {}) {
    ensureOpen()
    let inbound
    try { inbound = normalizeInbound(rawMessage) } catch (e) {
      state.counters.ignored++
      return { ok: false, ignored: true, reason: 'INVALID', error: { code: 'INVALID_INBOUND', message: String(e?.message ?? e) } }
    }
    state.counters.received++
    const dkey = inboundDedupeKey(inbound, inbound.text)
    const requestId = `bot-in:${hashOf(dkey, 24)}`
    const textHash = textHashOf(inbound.text)
    const records = snapshot()
    if (state.inboundSeen.has(dkey) || state.receipts.has(requestId)) {
      state.counters.duplicateIn++
      const seen = state.inboundSeen.get(dkey) ?? state.receipts.get(requestId)
      return { ...seen, ok: true, duplicate: true, reply: null }
    }
    const stored = findStoredInbound(records, inbound, textHash)
    if (stored) {
      state.counters.duplicateIn++
      const seen = { ok: true, duplicate: true, requestId, channel: inbound.channel, chatKey: inbound.chatKey,
        senderId: inbound.senderId, messageId: inbound.messageId, recordId: stored.id, duplicateOf: stored.id, reply: null }
      remember(state.inboundSeen, dkey, seen, SETTLED_IN)
      return seen
    }
    const classification = classifyMessage(inbound.text)
    const { project, how: projectHow, candidates } = findProject(records, inbound)
    let outcome
    try {
      const filed = fileInbound(inbound, classification, project, { requestId, projectHow, projectCandidates: candidates })
      outcome = {
        ok: true, duplicate: false, requestId, channel: inbound.channel, chatKey: inbound.chatKey,
        senderId: inbound.senderId, senderName: inbound.senderName, messageId: inbound.messageId,
        intent: classification.intent, level: classification.level, projectId: project?.id ?? null,
        projectHow, ...(candidates ? { projectCandidates: candidates } : {}),
        kind: filed.kind, unprojected: filed.unprojected === true,
        recordId: filed.record?.id ?? null, record: filed.record ?? null, reply: null,
      }
    } catch (error) {
      log('project-bot: inbound %s failed: %s', requestId, String(error?.message ?? error))
      return { ok: false, duplicate: false, requestId, channel: inbound.channel, error: { code: error?.code ?? 'RECORD_FAILED', message: String(error?.message ?? error) } }
    }
    remember(state.inboundSeen, dkey, { ...outcome, record: undefined }, SETTLED_IN)
    remember(state.receipts, requestId, { ...outcome, record: undefined }, SETTLED_IN)
    emit({ type: 'inbound', ...outcome, record: undefined, at: nowIso() })
    state.receives.push({ at: nowIso(), ...outcome, record: undefined })
    if (state.receives.length > 200) state.receives.shift()
    if (options.reply !== false) {
      const replyText = replyPort(options.reply === true || options.reply === undefined ? defaultReply(outcome) : options.reply, outcome)
      if (replyText && adapterFor(outcome.channel ?? '')) {
        outcome.reply = await reply(outcome, replyText)
      }
    }
    return outcome
  }

  function defaultReply(outcome) {
    if (outcome.intent === 'help') return 'project bot: send a message with a project name or #Project to file it.'
    if (outcome.unprojected) return '收到，但未识别到项目，已忽略（可带上项目名或 #项目名 重发）。'
    if (outcome.kind === 'inbox') return `已记录到收件箱（${outcome.intent}），等待分配项目。`
    return `已记录（${outcome.kind}/${outcome.intent}${outcome.projectId ? `，项目 ${outcome.projectId}` : ''}）。`
  }

  const replyPort = (reply, outcome) => {
    if (typeof reply === 'function') return reply(outcome)
    return reply
  }

  async function reply(outcome, text, extra = {}) {
    if (!outcome || !text) return null
    return send({
      to: extra.to ?? { channel: outcome.channel, chatKey: outcome.chatKey, address: outcome.chatKey },
      kind: extra.kind ?? 'notice',
      body: text,
      projectId: outcome.projectId ?? undefined,
      requestId: extra.requestId ?? `bot-reply:${outcome.requestId}`,
      meta: { replyTo: outcome.messageId, replyToRequestId: outcome.requestId, channel: outcome.channel },
    })
  }

  // --- lifecycle / introspection ---------------------------------------
  function configure(next) {
    if (isObj(next)) {
      for (const [k, v] of Object.entries(next)) {
        const ch = normChannel(k)
        if (!ch) continue
        if (v === null || v === undefined || v === false) registered.delete(ch)
        else if (v && typeof v.send === 'function') registered.set(ch, v)
      }
    }
    return CHANNELS.filter(ch => !!adapterFor(ch))
  }

  function status() {
    return {
      closed: state.closed,
      configured: CHANNELS.filter(ch => !!adapterFor(ch)),
      channels: CHANNELS,
      counters: { ...state.counters },
      lastSends: state.sends.slice(-20),
      lastReceives: state.receives.slice(-20),
    }
  }

  function close() {
    if (state.closed) return
    state.closed = true
    for (const a of registered.values()) { try { a.close?.() } catch {} }
  }

  return { send, receive, reply, close, configure, status }
}

export default createProjectBot
