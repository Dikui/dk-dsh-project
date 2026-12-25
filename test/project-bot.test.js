import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectStore } from '../src/project-store.js'
import { createProjectBot, classifyMessage, CHANNELS } from '../src/project-bot.js'

function withBot(t, { adapters, config, ctx, getBackend, eventSink } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'project-bot-'))
  const store = createProjectStore({ root })
  t.after(() => { try { store.close() } catch {} ; rmSync(root, { recursive: true, force: true }) })
  const bot = createProjectBot({ store, adapters, config, getBackend, eventSink, ctx: ctx ?? {} })
  t.after(() => bot.close())
  return { store, bot }
}

function mockAdapter(name = 'weixin') {
  const sent = []
  return {
    name,
    configured: true,
    sent,
    contactId: 'contact-1',
    async send(payload) {
      sent.push(payload)
      return { ok: true, messageId: `${name}-${sent.length}` }
    },
  }
}

function seedProject(store, title = 'Alpha') {
  const contact = store.dispatch({
    op: 'create',
    record: { kind: 'contact', title: 'Alice', status: 'open', meta: { channel: 'weixin', address: 'wx-alice' } },
  }).record
  const project = store.dispatch({
    op: 'create',
    record: { kind: 'project', title, status: 'active', members: [contact.id], meta: { channels: { weixin: { chatKey: 'chat-1' } }, ownerContactId: contact.id } },
  }).record
  return { project, contact }
}

// The real store generates record ids, so tests that name a contact at call
// time resolve the id from a snapshot.
function contactIdOf(store) {
  return store.dispatch({ op: 'snapshot' }).records.find(r => r.kind === 'contact').id
}

test('channels are declared and unconfigured channels never send', async t => {
  assert.deepEqual(CHANNELS, ['web', 'feishu', 'weixin', 'wecom', 'telegram', 'dingtalk', 'slack', 'discord', 'qq', 'dkbots'])
  const { store, bot } = withBot(t)
  seedProject(store)
  const result = await bot.send({ to: contactIdOf(store), kind: 'reminder', body: 'ping', requestId: 'r1' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'BOT_NOT_CONFIGURED')
  assert.equal(bot.status().counters.sent, 0)
  const configuredFalse = createProjectBot({ store, config: { weixin: { configured: false, send: async () => { throw new Error('must not be called') } } } })
  const r2 = await configuredFalse.send({ to: contactIdOf(store), body: 'ping', requestId: 'r2' })
  assert.equal(r2.error.code, 'BOT_NOT_CONFIGURED')
  configuredFalse.close()
})

test('send resolves contact by record, id string, and explicit channel:address', async t => {
  const adapter = mockAdapter()
  const { store, bot } = withBot(t, { adapters: { weixin: adapter } })
  const { project, contact } = seedProject(store)
  const rec = store.dispatch({ op: 'snapshot' }).records.find(r => r.id === contact.id)
  const r1 = await bot.send({ to: rec, kind: 'reminder', title: 'T', body: 'B', projectId: project.id, requestId: 'r1' })
  assert.equal(r1.ok, true)
  assert.equal(r1.channel, 'weixin')
  assert.equal(r1.chatKey, 'wx-alice')
  assert.equal(r1.messageId, 'weixin-1')
  assert.equal(adapter.sent[0].text, 'T\nB')
  assert.equal(adapter.sent[0].target.address, 'wx-alice')
  const r2 = await bot.send({ to: contact.id, body: 'via id', requestId: 'r2' })
  assert.equal(r2.ok, true)
  assert.equal(r2.chatKey, 'wx-alice')
  const r3 = await bot.send({ to: 'weixin:chat-9', body: 'direct', requestId: 'r3' })
  assert.equal(r3.ok, true)
  assert.equal(r3.chatKey, 'chat-9')
  const r4 = await bot.send({ to: { channel: 'feishu', chatKey: 'oc_1' }, body: 'x', requestId: 'r4' })
  assert.equal(r4.ok, false)
  assert.equal(r4.error.code, 'BOT_NOT_CONFIGURED')
})

test('send validates recipients and message shape', async t => {
  const { store, bot } = withBot(t, { adapters: { weixin: mockAdapter() } })
  seedProject(store)
  const contactId = contactIdOf(store)
  const noTarget = await bot.send({ body: 'x', requestId: 'r1' })
  assert.equal(noTarget.ok, false)
  assert.equal(noTarget.error.code, 'TARGET_UNRESOLVED')
  const empty = await bot.send({ to: contactId, requestId: 'r2' })
  assert.equal(empty.error.code, 'EMPTY_MESSAGE')
  await assert.rejects(() => bot.send('bad'), TypeError)
})

test('send is idempotent per requestId and natural duplicate', async t => {
  const adapter = mockAdapter()
  const { store, bot } = withBot(t, { adapters: { weixin: adapter } })
  seedProject(store)
  const contactId = contactIdOf(store)
  const first = await bot.send({ to: contactId, body: 'same', requestId: 'req-1' })
  const again = await bot.send({ to: contactId, body: 'same', requestId: 'req-1' })
  assert.equal(again.ok, true)
  assert.equal(again.dedup, true)
  assert.equal(again.messageId, first.messageId)
  assert.equal(adapter.sent.length, 1)
  const natural = await bot.send({ to: contactId, body: 'same' })
  assert.equal(natural.dedup, true)
  assert.equal(adapter.sent.length, 1)
  const other = await bot.send({ to: contactId, body: 'different' })
  assert.equal(other.ok, true)
  assert.equal(other.dedup, false)
  assert.equal(adapter.sent.length, 2)
})

test('adapter exceptions and ok:false become failed results without throwing', async t => {
  let calls = 0
  const flaky = { name: 'weixin', configured: true, async send() { calls++; throw Object.assign(new Error('down'), { code: 'E_DOWN' }) } }
  const rejecter = { name: 'feishu', configured: true, async send() { return { ok: false, error: { code: 'E_REJECT', message: 'nope' } } } }
  const { store, bot } = withBot(t, { adapters: { weixin: flaky, feishu: rejecter } })
  seedProject(store)
  const contactId = contactIdOf(store)
  const r1 = await bot.send({ to: contactId, body: 'x', requestId: 'r1' })
  assert.deepEqual(r1, { ok: false, channel: 'weixin', chatKey: 'wx-alice', error: { code: 'E_DOWN', message: 'down' } })
  const r1b = await bot.send({ to: contactId, body: 'x', requestId: 'r1' })
  assert.equal(r1b.ok, false)
  assert.equal(r1b.dedup, true)
  assert.equal(calls, 1)
  const r2 = await bot.send({ to: { channel: 'feishu', chatKey: 'oc' }, body: 'x', requestId: 'r2' })
  assert.equal(r2.ok, false)
  assert.equal(r2.error.code, 'E_REJECT')
  assert.equal(bot.status().counters.failed, 2)
  const retry = await bot.send({ to: contactId, body: 'x', requestId: 'r1' }, { retryFailed: true })
  assert.equal(retry.ok, false)
  assert.equal(calls, 2)
})

test('receive normalises, routes to the bound project and files by intent', async t => {
  const { store, bot } = withBot(t)
  const { project } = seedProject(store)
  const out = await bot.receive({ channel: 'weixin', chat: { key: 'chat-1', kind: 'group' }, sender: { id: 'u1', name: 'Bob' }, text: '明天之前完成接口联调', messageId: 'm1' }, { reply: false })
  assert.equal(out.ok, true)
  assert.equal(out.intent, 'task')
  assert.equal(out.level, 'normal')
  assert.equal(out.projectId, project.id)
  assert.equal(out.projectHow, 'chat')
  assert.equal(out.kind, 'task')
  assert.equal(out.record.kind, 'task')
  assert.equal(out.record.status, 'todo')
  assert.equal(out.record.projectId, project.id)
  assert.equal(out.record.meta.channel, 'weixin')
  assert.equal(out.record.meta.senderId, 'u1')

  const risk = await bot.receive({ channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '这个风险阻塞了发布', messageId: 'm2' }, { reply: false })
  assert.equal(risk.intent, 'risk')
  assert.equal(risk.level, 'high')
  assert.equal(risk.record.kind, 'risk')

  const decision = await bot.receive({ channel: 'feishu', chatKey: 'chat-1', senderId: 'u1', text: '决定了，同意方案', messageId: 'm3' }, { reply: false })
  assert.equal(decision.intent, 'decision')
  // chat-1 is bound to the project only on weixin; on feishu it is unbound, so
  // the decision waits in the inbox instead of being guessed into a project.
  assert.equal(decision.projectId, null)
  assert.equal(decision.kind, 'inbox')
  assert.equal(decision.record.kind, 'inbox')
  const boundDecision = await bot.receive({ channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '决定了，同意方案', messageId: 'm3b' }, { reply: false })
  assert.equal(boundDecision.intent, 'decision')
  assert.equal(boundDecision.kind, 'decision')
  assert.equal(boundDecision.record.kind, 'decision')
  assert.equal(boundDecision.record.projectId, project.id)
  assert.ok(['pending', 'open'].includes(boundDecision.record.status))

  const issue = await bot.receive({ channel: 'web', senderId: 'u1', text: '接口报错异常', messageId: 'm4' }, { reply: false })
  assert.equal(issue.intent, 'issue')
  assert.equal(issue.projectId, null)
  assert.equal(issue.kind, 'inbox')
  assert.equal(issue.record.kind, 'inbox')

  const loose = await bot.receive({ channel: 'web', senderId: 'u1', text: '聊了聊进度', messageId: 'm5' }, { reply: false })
  assert.equal(loose.intent, 'activity')
  assert.equal(loose.unprojected, true)
  assert.equal(loose.record, null)
})

test('receive resolves project by explicit id, contact membership and #hint', async t => {
  const { store, bot } = withBot(t)
  const { project } = seedProject(store)
  const byId = await bot.receive({ channel: 'web', senderId: 'u9', projectId: project.id, text: '报错', messageId: 'a1' }, { reply: false })
  assert.equal(byId.projectHow, 'explicit')
  assert.equal(byId.projectId, project.id)
  const byHint = await bot.receive({ channel: 'web', senderId: 'u9', text: '请跟进 #Alpha', messageId: 'a2' }, { reply: false })
  assert.equal(byHint.projectHow, 'hint')
  assert.equal(byHint.projectId, project.id)
  const byContact = await bot.receive({ channel: 'web', senderId: contactIdOf(store), text: '我来处理', messageId: 'a3' }, { reply: false })
  assert.equal(byContact.projectHow, 'contact')
  assert.equal(byContact.projectId, project.id)
})

test('receive deduplicates redelivery by messageId and by content hash', async t => {
  const { store, bot } = withBot(t)
  seedProject(store)
  const raw = { channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '明天检查', messageId: 'm1' }
  const first = await bot.receive(raw, { reply: false })
  const again = await bot.receive({ ...raw }, { reply: false })
  assert.equal(first.duplicate, false)
  assert.equal(again.duplicate, true)
  assert.equal(again.recordId, first.recordId)
  const before = store.dispatch({ op: 'snapshot' }).records.length
  const noId = { channel: 'weixin', chatKey: 'chat-1', senderId: 'u2', text: '明天也检查' }
  await bot.receive(noId, { reply: false })
  const dup = await bot.receive({ ...noId }, { reply: false })
  assert.equal(dup.duplicate, true)
  const after = store.dispatch({ op: 'snapshot' }).records.length
  assert.equal(after - before, 1)
  assert.equal(bot.status().counters.duplicateIn, 2)
})

test('receive reports replies only when the channel is configured and correlates them', async t => {
  const adapter = mockAdapter()
  const { store, bot } = withBot(t, { adapters: { weixin: adapter } })
  const { project } = seedProject(store)
  const out = await bot.receive({ channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '明天完成', messageId: 'm1' })
  assert.equal(out.ok, true)
  assert.equal(out.reply.ok, true)
  assert.equal(out.reply.channel, 'weixin')
  assert.equal(out.reply.chatKey, 'chat-1')
  assert.equal(out.reply.messageId, 'weixin-1')
  assert.equal(adapter.sent.length, 1)
  assert.match(adapter.sent[0].text, /已记录/)
  assert.equal(adapter.sent[0].message.meta.replyTo, 'm1')
  assert.equal(adapter.sent[0].message.meta.replyToRequestId, out.requestId)
  assert.equal(adapter.sent[0].message.projectId, project.id)
  const nowhere = await bot.receive({ channel: 'web', senderId: 'u1', text: '明天完成', messageId: 'm2' })
  assert.equal(nowhere.reply, null)
  assert.equal(adapter.sent.length, 1)
  const custom = await bot.receive({ channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '报错', messageId: 'm3' }, { reply: '后台已收到故障报告' })
  assert.equal(adapter.sent.at(-1).text, '后台已收到故障报告')
  assert.equal(typeof custom.reply, 'object')
  const redeliver = await bot.receive({ channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '报错', messageId: 'm3' }, { reply: '后台已收到故障报告' })
  assert.equal(redeliver.duplicate, true)
  assert.equal(redeliver.reply, null)
  assert.equal(adapter.sent.length, 2)
})

test('receive rejects malformed input and classifies help', async t => {
  const { store, bot } = withBot(t)
  seedProject(store)
  const bad = await bot.receive('not-an-object', { reply: false })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'INVALID_INBOUND')
  const help = await bot.receive({ channel: 'web', senderId: 'u1', text: '/help', messageId: 'h1' }, { reply: false })
  assert.equal(help.intent, 'help')
  assert.equal(help.record, null)
})

test('configure/close lifecycle and status report configured channels', async t => {
  const { store, bot } = withBot(t)
  seedProject(store)
  assert.deepEqual(bot.status().configured, [])
  bot.configure({ weixin: mockAdapter(), bogus: mockAdapter('bogus') })
  assert.deepEqual(bot.status().configured, ['weixin'])
  assert.equal((await bot.send({ to: contactIdOf(store), body: 'x', requestId: 'r1' })).ok, true)
  bot.configure({ weixin: null })
  assert.deepEqual(bot.status().configured, [])
  bot.close()
  assert.equal(bot.status().closed, true)
  await assert.rejects(() => bot.send({ to: contactIdOf(store), body: 'x', requestId: 'r2' }), /closed/)
  await assert.rejects(() => bot.receive({ text: 'x' }), /closed/)
})

test('auto-generated reply requestId makes duplicate sends idempotent across replays', async t => {
  const adapter = mockAdapter()
  const { store, bot } = withBot(t, { adapters: { weixin: adapter } })
  seedProject(store)
  const outcome = { channel: 'weixin', chatKey: 'chat-1', messageId: 'm1', requestId: 'bot-in:abc', projectId: null }
  const a = await bot.reply(outcome, 'hello')
  const b = await bot.reply(outcome, 'hello')
  assert.equal(a.ok, true)
  assert.equal(b.dedup, true)
  assert.equal(adapter.sent.length, 1)
  assert.equal(adapter.sent[0].message.meta.replyTo, 'm1')
})

test('classifyMessage covers the documented intents', () => {
  assert.equal(classifyMessage('').intent, 'empty')
  assert.equal(classifyMessage('/help').intent, 'help')
  assert.equal(classifyMessage('这个风险严重').intent, 'risk')
  assert.equal(classifyMessage('decision approved').intent, 'decision')
  assert.equal(classifyMessage('接口报错').intent, 'issue')
  assert.equal(classifyMessage('今天先做这个').intent, 'task')
  assert.equal(classifyMessage('怎么处理？').intent, 'question')
  assert.equal(classifyMessage('随便聊聊').intent, 'activity')
})

// --- dkBots opt-in adapter (delivers to AI Bots, never to humans) ---------

function mockBackend() {
  const calls = []
  return {
    calls,
    async sendMessage(args) {
      calls.push(args)
      return { botId: args.botId, sessionId: 's1', requestId: args.requestId ?? 'generated', alreadyAdmitted: false, durable: true }
    },
  }
}

test('dkbots is never configured by default and needs an explicit backend', async t => {
  const { store, bot } = withBot(t)
  const contact = store.dispatch({ op: 'create', record: { kind: 'contact', title: 'BotA', status: 'open', meta: { channel: 'dkbots', botId: 'bot-a' } } }).record
  const r1 = await bot.send({ to: contact.id, body: 'hello', requestId: 'r1' })
  assert.equal(r1.ok, false)
  assert.equal(r1.error.code, 'BOT_NOT_CONFIGURED')
  assert.notEqual(r1.error.code, 'TARGET_UNRESOLVED')
  assert.deepEqual(bot.status().configured, [])
  // A getter returning an object without sendMessage does not unlock it either.
  const wrong = createProjectBot({ store, getBackend: () => ({}) })
  const r2 = await wrong.send({ to: contact.id, body: 'hello', requestId: 'r2' })
  assert.equal(r2.error.code, 'BOT_NOT_CONFIGURED')
  wrong.close()
})

test('dkbots sendMessage is used only through getBackend and keeps requestId', async t => {
  const backend = mockBackend()
  const { store, bot } = withBot(t, { getBackend: () => backend })
  const contact = store.dispatch({ op: 'create', record: { kind: 'contact', title: 'BotA', status: 'open', meta: { channel: 'dkbots', botId: 'bot-a' } } }).record
  const r = await bot.send({ to: contact.id, kind: 'reminder', title: 'T', body: 'do it', requestId: 'req-1' })
  assert.equal(r.ok, true)
  assert.equal(r.channel, 'dkbots')
  assert.equal(r.chatKey, 'bot-a')
  assert.equal(r.messageId, 'req-1')
  assert.equal(backend.calls.length, 1)
  assert.deepEqual(backend.calls[0].botId, 'bot-a')
  assert.equal(backend.calls[0].requestId, 'req-1')
  assert.match(backend.calls[0].text, /do it/)
  // Idempotent per requestId; backend not called again.
  const dup = await bot.send({ to: contact.id, kind: 'reminder', title: 'T', body: 'do it', requestId: 'req-1' })
  assert.equal(dup.dedup, true)
  assert.equal(backend.calls.length, 1)
  // Explicit channel:address and botId object also resolve to dkbots.
  const r2 = await bot.send({ to: 'dkbots:bot-b', body: 'hi', requestId: 'req-2' })
  assert.equal(r2.ok, true)
  assert.equal(backend.calls.at(-1).botId, 'bot-b')
  const r3 = await bot.send({ to: { channel: 'dkbots', botId: 'bot-c' }, body: 'hi', requestId: 'req-3' })
  assert.equal(r3.ok, true, JSON.stringify(r3))
  assert.equal(backend.calls.at(-1).botId, 'bot-c')
  // A dkbots contact never leaks to any external adapter.
  const external = mockAdapter('weixin')
  bot.configure({ weixin: external })
  const r4 = await bot.send({ to: contact.id, body: 'only bot', requestId: 'req-4' })
  assert.equal(r4.channel, 'dkbots')
  assert.equal(external.sent.length, 0)
  assert.deepEqual([...bot.status().configured].sort(), ['dkbots', 'weixin'])
})

test('dkbots selected by meta.channel only; other channels stay fail-closed', async t => {
  const backend = mockBackend()
  const { store, bot } = withBot(t, { getBackend: () => backend, adapters: { feishu: mockAdapter('feishu') } })
  const contact = store.dispatch({ op: 'create', record: { kind: 'contact', title: 'F', status: 'open', meta: { channel: 'feishu' } } }).record
  const r = await bot.send({ to: contact.id, body: 'x', requestId: 'r1' })
  assert.equal(r.channel, 'feishu')
  assert.equal(backend.calls.length, 0)
})

test('dkbots send failure returns an error result, never throws', async t => {
  const backend = { async sendMessage() { throw Object.assign(new Error('Unknown Bot'), { code: 'bot/not-found' }) } }
  const { store, bot } = withBot(t, { getBackend: () => backend })
  const r = await bot.send({ to: 'dkbots:missing', body: 'x', requestId: 'r1' })
  assert.equal(r.ok, false)
  assert.equal(r.error.code, 'bot/not-found')
})

// --- cross-restart inbound dedupe & project ambiguity ----------------------

test('inbound redelivery after a restart is deduped from the stored record', async t => {
  const root = mkdtempSync(join(tmpdir(), 'project-bot-restart-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store1 = createProjectStore({ root })
  const bot1 = createProjectBot({ store: store1 })
  store1.dispatch({ op: 'create', record: { kind: 'project', title: 'Alpha', status: 'active', meta: { channels: { weixin: { chatKey: 'chat-1' } } } } })
  const raw = { channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '明天检查', messageId: 'm-restart' }
  const first = await bot1.receive(raw, { reply: false })
  assert.equal(first.duplicate, false)
  assert.equal(first.record.kind, 'task')
  bot1.close()
  store1.close()

  // Fresh store + fresh bot: only the SQLite records survive.
  const store2 = createProjectStore({ root })
  t.after(() => { try { store2.close() } catch {} })
  const bot2 = createProjectBot({ store: store2 })
  t.after(() => bot2.close())
  const again = await bot2.receive(raw, { reply: false })
  assert.equal(again.ok, true)
  assert.equal(again.duplicate, true)
  assert.equal(again.recordId, first.recordId)
  assert.equal(again.duplicateOf, first.recordId)
  const count = store2.dispatch({ op: 'snapshot' }).records.filter(r => r.meta?.messageId === 'm-restart').length
  assert.equal(count, 1)

  // Hash-deduped (no messageId) redelivery also survives the restart.
  const noId = { channel: 'weixin', chatKey: 'chat-1', senderId: 'u1', text: '今天先做' }
  const a = await bot2.receive(noId, { reply: false })
  assert.equal(a.duplicate, false)
  bot2.close(); store2.close()
  const store3 = createProjectStore({ root })
  t.after(() => { try { store3.close() } catch {} })
  const bot3 = createProjectBot({ store: store3 })
  t.after(() => bot3.close())
  const b = await bot3.receive(noId, { reply: false })
  assert.equal(b.duplicate, true)
  assert.equal(b.recordId, a.recordId)
  const tasksBefore = a.recordId
  assert.ok(store3.dispatch({ op: 'snapshot' }).records.some(r => r.id === tasksBefore))
})

test('ambiguous project identification files the item into the inbox', async t => {
  const { store, bot } = withBot(t)
  // Two projects share the same chat binding and the same partial title.
  store.dispatch({ op: 'create', record: { kind: 'project', title: 'Alpha 一期', status: 'active', meta: { channels: { weixin: { chatKey: 'shared-chat' } } } } })
  store.dispatch({ op: 'create', record: { kind: 'project', title: 'Alpha 二期', status: 'active', meta: { channels: { weixin: { chatKey: 'shared-chat' } } } } })
  const out = await bot.receive({ channel: 'weixin', chatKey: 'shared-chat', senderId: 'u1', text: '明天完成接口', messageId: 'amb-1' }, { reply: false })
  assert.equal(out.ok, true)
  assert.equal(out.projectId, null)
  assert.equal(out.projectHow, 'ambiguous')
  assert.equal(out.projectCandidates.length, 2)
  assert.equal(out.kind, 'inbox')
  assert.equal(out.record.kind, 'inbox')
  assert.equal(out.record.meta.needsTriage, true)
  assert.equal(out.record.projectId, undefined)

  // Ambiguous #hint also goes to inbox; unambiguous hint still files as task.
  const hint = await bot.receive({ channel: 'web', senderId: 'u2', text: '请跟进 #Alpha', messageId: 'amb-2' }, { reply: false })
  assert.equal(hint.projectHow, 'ambiguous')
  assert.equal(hint.kind, 'inbox')
  store.dispatch({ op: 'create', record: { kind: 'project', title: 'Beta', status: 'active' } })
  const clear = await bot.receive({ channel: 'web', senderId: 'u2', text: '请跟进 #Beta', messageId: 'amb-3' }, { reply: false })
  assert.equal(clear.projectHow, 'hint')
  assert.equal(clear.record.projectId, clear.projectId)
})

test('unprojected actionable message is kept in inbox for triage', async t => {
  const { store, bot } = withBot(t)
  store.dispatch({ op: 'create', record: { kind: 'project', title: 'Alpha', status: 'active' } })
  const out = await bot.receive({ channel: 'weixin', chatKey: 'unknown-chat', senderId: 'u1', text: '接口报错需要处理', messageId: 'np-1' }, { reply: false })
  assert.equal(out.projectId, null)
  assert.equal(out.projectHow, 'none')
  assert.equal(out.kind, 'inbox')
  assert.equal(out.record.kind, 'inbox')
  assert.equal(out.record.meta.needsTriage, true)
})
