import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { auditCanvasArtifact, inferCanvasKind } from '../src/check-canvas.js'
import { assembleSandboxHtml, transpileLiteJsx } from '../src/sandbox-runtime.js'
import { createCanvasStore, detectHtmlStorageKey } from '../src/store.js'
import { buildAgentTools } from '../host.js'

test('inferCanvasKind & auditCanvasArtifact catch broken relative links and module-scoped inline handlers', () => {
  assert.equal(inferCanvasKind('board.html', '<!DOCTYPE html>'), 'html')
  assert.equal(inferCanvasKind('App.tsx', 'export default function App() {}'), 'react')

  const badHtml = `<!DOCTYPE html><html><head><link rel="stylesheet" href="local.css"></head>
  <body><button id="dup" onclick="secretRun()">Go</button><div id="dup"></div>
  <script type="module">function secretRun() { alert("hi") }</script></body></html>`
  const audit = auditCanvasArtifact({ filename: 'bad.html', content: badHtml })
  assert.equal(audit.ok, false)
  assert.ok(audit.errors.some(e => e.code === 'MODULE_SCOPED_HANDLER'))
  assert.ok(audit.warnings.some(w => w.code === 'RELATIVE_ASSET'))
  assert.ok(audit.warnings.some(w => w.code === 'DUPLICATE_ID'))
})

test('transpileLiteJsx compiles functional React JSX components cleanly', () => {
  const jsx = `export default function Counter() {
    const [n, setN] = useState<number>(1)
    return <div className="p-4"><button onClick={() => setN(n + 1)}>Count: {n}</button></div>
  }`
  const html = assembleSandboxHtml({ docId: 'demo-react', kind: 'react', title: 'Counter', content: jsx })
  assert.ok(html.includes('React.createElement'))
  assert.ok(html.includes('data-dsh-canvas-bridge="1"'))
  const transpiled = transpileLiteJsx('<Card title="价值" active><span /></Card>')
  assert.ok(transpiled.includes('React.createElement(Card'))
})

test('CanvasStore supports Strategy Whiteboard import, two-way state.json sync, incremental patch, and version rollback', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'dk-dsh-canvas-test-'))
  try {
    const store = createCanvasStore({ root: tempRoot })
    const sampleHtmlPath = join(tempRoot, 'strategy_whiteboard.html')
    const sampleBackupPath = join(tempRoot, 'backup.json')

    const sampleHtml = `<!DOCTYPE html><html><head><title>战略白板 · Strategy Whiteboard</title></head>
<body><div id="board">v1</div><script>
  const STORAGE_KEY = 'strategy-board-v34';
  const raw = localStorage.getItem(STORAGE_KEY);
</script></body></html>`
    const sampleState = {
      activePage: 'root',
      cards: [{ id: 'v1', title: '价值', face: '可复用资产沉淀' }],
      edges: [],
    }
    await writeFile(sampleHtmlPath, sampleHtml, 'utf8')
    await writeFile(sampleBackupPath, JSON.stringify(sampleState), 'utf8')

    assert.equal(detectHtmlStorageKey(sampleHtml), 'strategy-board-v34')

    const tools = Object.fromEntries(buildAgentTools(store).map(t => [t.name, t]))

    const opened = await tools.canvas_open.execute({
      docId: 'strategy-whiteboard',
      filePath: sampleHtmlPath,
      stateJsonPath: sampleBackupPath,
      summary: '导入战略白板 v38',
    }, { agent: { session: { id: 'sess_1' } } })

    assert.equal(opened.docId, 'strategy-whiteboard')
    assert.equal(opened.version, 1)
    assert.deepEqual(opened.storageKeys, ['strategy-board-v34'])

    await store.writeState({
      docId: 'strategy-whiteboard',
      snapshot: {
        'strategy-board-v34': JSON.stringify({
          activePage: 'plan',
          cards: [
            { id: 'v1', title: '价值', face: '可复用资产沉淀' },
            { id: 'b_changsha', title: '长沙调研分支', status: 'doing' },
          ],
          edges: [],
        }),
      },
    })

    const liveState = await tools.canvas_read_state.execute({ docId: 'strategy-whiteboard' })
    assert.equal(liveState.state['strategy-board-v34'].activePage, 'plan')
    assert.equal(liveState.state['strategy-board-v34'].cards.length, 2)
    assert.equal(liveState.state['strategy-board-v34'].cards[1].title, '长沙调研分支')

    const patched = await tools.canvas_patch.execute({
      docId: 'strategy-whiteboard',
      edits: [{ oldText: '<div id="board">v1</div>', newText: '<div id="board">v2-patched</div>' }],
      summary: '升级画布标记到 v2',
    }, { agent: { session: { id: 'sess_1' } } })
    assert.equal(patched.version, 2)

    const docV2 = await store.readDoc({ docId: 'strategy-whiteboard' })
    assert.ok(docV2.content.includes('v2-patched'))
    assert.ok(docV2.assembledHtml.includes('长沙调研分支'))

    const rolled = await store.restoreVersion({ docId: 'strategy-whiteboard', version: 1 })
    assert.equal(rolled.version, 3)
    const docV3 = await store.readDoc({ docId: 'strategy-whiteboard' })
    assert.ok(docV3.content.includes('<div id="board">v1</div>'))
    assert.ok(docV3.storage['strategy-board-v34'].includes('长沙调研分支'))
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})

test('Real Strategy Whiteboard v38 smoke verification', async t => {
  const realHtml = process.env.CANVAS_TEST_HTML
  const realBackup = process.env.CANVAS_TEST_BACKUP
  if (!realHtml || !realBackup) return t.skip('Set CANVAS_TEST_HTML and CANVAS_TEST_BACKUP to run')

  const tempRoot = await mkdtemp(join(tmpdir(), 'dk-dsh-canvas-real-wb-'))
  try {
    const store = createCanvasStore({ root: tempRoot })
    const tools = Object.fromEntries(buildAgentTools(store).map(t => [t.name, t]))

    const opened = await tools.canvas_open.execute({
      docId: 'real-strategy-whiteboard',
      filePath: realHtml,
      stateJsonPath: realBackup,
      summary: '实测真实战略白板 v38 导入',
    }, { agent: { session: { id: 'sess_real' } } })

    assert.equal(opened.audit.ok, true)
    assert.deepEqual(opened.storageKeys, ['strategy-board-v34'])

    const liveState = await tools.canvas_read_state.execute({ docId: 'real-strategy-whiteboard' })
    const boardState = liveState.state['strategy-board-v34']
    assert.ok(boardState && typeof boardState === 'object')

    const readBack = await store.readDoc({ docId: 'real-strategy-whiteboard' })
    assert.ok(readBack.assembledHtml.includes('data-dsh-canvas-bridge="1"'))
    assert.ok(readBack.assembledHtml.includes('strategy-board-v34'))
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})
