import { z } from 'zod'

const rows = z.array(z.object({ doc: z.string(), project: z.string().optional(), question: z.string(), answer: z.string(), done: z.boolean() }))
const text = message => message?.content?.filter(b => b.type === 'text').map(b => b.text).join('\n') || ''

// Only expose replies to marked requests, never reasoning, tool calls or ordinary chat.
export const canvasThread = {
  key: 'dk-dsh-canvas.thread', stateVersion: 1, stateSchema: rows,
  init: () => [],
  wire: { summary: false, viewSchema: rows, view: state => state },
  apply(state, event) {
    const last = state.at(-1)
    const close = () => last && !last.done ? [...state.slice(0, -1), { ...last, done: true }] : state
    if (event.type === 'user/message') {
      const project = /^\[Project:([a-z0-9_-]+)\] .*\n([\s\S]+)/.exec(text(event.data))
      if (project) return [...close().slice(-29), { doc: '', project: project[1], question: project[2].slice(0,4000), answer: '', done: false }]
      const match = /^\[Canvas:([a-z0-9_-]+)\] .*\n([\s\S]+)/.exec(text(event.data))
      if (!match) return close()
      return [...close().slice(-29), { doc: match[1], question: match[2].replace(/\n定位信息："[^\n]*"$/, '').slice(0, 4000), answer: '', done: false }]
    }
    if (!last || last.done) return state
    if (event.type === 'turn/end') return close()
    if (event.type !== 'assistant/message' || event.data.interrupted) return state
    const reply = text(event.data.message)
    return reply ? [...state.slice(0,-1), { ...last, answer: reply.slice(0, 12000) }] : state
  },
}
