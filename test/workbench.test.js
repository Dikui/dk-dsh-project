import test from 'node:test'
import assert from 'node:assert/strict'
import { projectThread } from '../src/thread.js'

const user = text => ({ type: 'user/message', data: { content: [{ type: 'text', text }] } })
const answer = text => ({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'private' }, { type: 'text', text }] } } })
test('project projection ignores legacy canvas turns and ordinary chat', () => {
  const events = [user('normal'), answer('unrelated'), user('[Canvas:demo] instructions\nchange'), answer('ignored'), user('[Project:demo] context\nquestion'), answer('done'), {type:'turn/end'}, answer('other')]
  const rows = events.reduce(projectThread.apply, projectThread.init())
  assert.deepEqual(projectThread.wire.viewSchema.parse(projectThread.wire.view(rows)), [{ project:'demo', question:'question', answer:'done', done:true }])
})
test('projection keeps only the latest thirty prompts and isolates subsequent chat', () => {
  const events = Array.from({length:35}, (_,i) => user(`[Project:d-${i}] v1 instructions\nhello`))
  const rows = [...events, user('other'), answer('do not attach')].reduce(projectThread.apply, [])
  assert.equal(rows.length,30)
  assert.equal(rows[0].project,'d-5')
  assert.equal(rows.at(-1).answer,'')
})

test('queued inbox entries do not steal the active reply before admission', () => {
  const events = [user('[Project:first] context\nchange'),
    { type:'agent/inbox/spliced', data:{ inserted:[user('later').data] } },
    answer('first reply'), {type:'turn/end'}, user('later'), answer('other reply')]
  assert.deepEqual(events.reduce(projectThread.apply, []), [
    {project:'first', question:'change', answer:'first reply', done:true},
  ])
})
