// Standalone document: no host calls. The only mutable state is the card layout.
export function renderPanorama(data, english) {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c')
  return `<!doctype html><html lang="${english ? 'en' : 'zh-CN'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${english ? 'Project panorama' : '项目全景'}</title><style>${styles}</style></head>
<body><header><div><small id="stamp"></small><h1></h1></div><select id="jump"></select></header>
<main><div id="board"></div></main><nav></nav>
<dialog aria-labelledby="heading"><div class="bar"><h2 id="heading"></h2></div><div id="detail"></div></dialog>
<script type="application/json" id="snapshot">${json}</script><script>(${mount.toString()})()</script></body></html>`
}

const styles = `
*{box-sizing:border-box}body{margin:0;background:#11151c;color:#eef3fa;font:14px/1.5 system-ui,sans-serif;color-scheme:dark;display:flex;height:100dvh;flex-direction:column;overflow:hidden}
button,select{font:inherit;color:inherit;border:0;background:none;cursor:pointer;border-radius:7px;padding:6px 10px}button:hover,select:hover{background:#ffffff10}button:focus-visible,select:focus-visible{outline:2px solid #88ccff;outline-offset:-2px}
header,nav,.bar,.line,.summary{display:flex;align-items:center;gap:10px}header{padding:14px 22px;background:#181d26;border-bottom:1px solid #303744;justify-content:space-between}header div,.grow{min-width:0;flex:1}h1,h2,p{margin:0}h1{font-size:20px;letter-spacing:-.02em}h2{font-size:16px;overflow-wrap:anywhere}small,.muted,time,output{font-size:12px;color:#a6b2c5;font-variant-numeric:tabular-nums}#stamp{color:#91c8f9;letter-spacing:.05em}select{background:#242b37;max-width:42%;border:1px solid #3a4454}
main{position:relative;flex:1;min-height:0;overflow:hidden;background-image:radial-gradient(#343c49 1px,transparent 1px);background-size:18px 18px;cursor:grab;touch-action:none;user-select:none}#board{position:absolute;transform-origin:0 0}
article{position:absolute;width:336px;height:256px;display:flex;flex-direction:column;background:#1b222e;border:1px solid #364050;border-radius:16px;padding:10px 13px;box-shadow:0 10px 24px #0002;overflow:hidden}article .bar{cursor:move;border-bottom:1px solid #ffffff10;padding:3px 1px 10px;margin-bottom:5px}article .bar:before{content:'⠿';color:#73849b;font-size:17px}article h2{flex:1}article .bar button{font-size:12px;color:var(--accent);background:color-mix(in srgb,var(--accent) 9%,transparent)}
.line{padding:6px;width:100%;text-align:left;min-height:42px;flex:1}article .line{max-height:48px}h1,.clip,.line small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.line b{font-weight:500}.tag{font-size:11px;line-height:20px;padding:0 6px;border-radius:6px;background:#ffffff0b;color:#bfcce0;white-space:nowrap}.ok{color:#6de2c4}.warn{color:#ffab94}.live{color:#95caff}.dot{width:8px;height:8px;border-radius:50%;box-shadow:0 0 0 3px #ffffff0d;background:currentColor;flex:none}.timeline{position:relative}.timeline:not(:last-child):after{content:'';position:absolute;left:9px;top:calc(50% + 7px);height:calc(100% - 14px);width:1px;background:#465469}
.summary{width:100%;text-align:left;padding:8px 4px;gap:16px}.ring{width:78px;height:78px;flex:none;border-radius:50%;display:grid;place-items:center;background:conic-gradient(#62d7bd var(--pct),#34404e 0)}.ring b{display:grid;place-items:center;width:65px;height:65px;border-radius:50%;background:#1b222e;font-size:19px}.summary b.clip{font-size:16px}.summary small{display:block;margin-top:4px}.goal{margin:5px 4px;color:#cad4e3;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}.empty{margin:auto;color:#98a6bb;font-size:13px}
nav{flex:none;justify-content:center;border-top:1px solid #303744;background:#181d26;padding:7px;gap:4px}nav button{background:#232b38}output{min-width:48px;text-align:center}nav small{margin-right:14px}
dialog{background:#1b222e;color:inherit;border:1px solid #3b4759;border-radius:16px;width:min(560px,96vw);padding:0;max-height:89dvh;box-shadow:0 18px 80px #0007}dialog::backdrop{background:#050910aa}dialog .bar{position:sticky;top:0;padding:12px 16px;background:#202838;z-index:2;border-bottom:1px solid #384356}dialog h2{flex:1}#detail{padding:12px 16px 22px}#detail p{white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0}#detail .clip{white-space:normal;overflow-wrap:anywhere}#detail .line{padding-block:9px;border-bottom:1px solid #ffffff0c}.caption{display:block;margin:15px 0 3px;color:#91c8f9}dialog .bar button{background:#ffffff09}
.compact{display:none}dialog .bar button{flex:none}dialog h2{max-height:24dvh;overflow:auto}
@media(max-width:700px){nav{flex-wrap:wrap;font-size:12px}nav small{display:none}nav .compact{display:block;width:100%;text-align:center;margin:0;font-size:11px}header{padding:9px 12px;gap:5px}h1{font-size:16px}#stamp{font-size:10px}select{padding:5px;max-width:36%}nav button{padding:6px 8px}}
@media(prefers-color-scheme:light){
  body{color-scheme:light;color:#1c2c42;background:#f2f5fa}main{background-image:radial-gradient(#ccd4df 1px,transparent 1px)}
  header,nav,article,dialog,.ring b{background:#fff;border-color:#d2dbe8}article{box-shadow:0 6px 18px #223f6210}
  select,nav button,dialog .bar,dialog .bar button,.tag{background:#eef2f8;border-color:#d4dcea;color:#334661}
  small,.muted,output,.empty{color:#556982}.goal{color:#394d63}#stamp,.live,.caption{color:#1758a4}.warn{color:#ad3b25}.ok{color:#08705f}
  button:hover,select:hover{background:#e4ecf7}article .bar,#detail .line{border-color:#e1e8f1}
  article .bar button{color:color-mix(in srgb,var(--accent) 30%,#0e1e33);background:color-mix(in srgb,var(--accent) 24%,white)}
  .ring{background:conic-gradient(#13977c var(--pct),#e3e9f1 0)}.timeline:not(:last-child):after{background:#bdc9da}
}
`

function mount() {
  const $ = selector => document.querySelector(selector)
  const data = JSON.parse($('#snapshot').textContent)
  const en = document.documentElement.lang === 'en'
  const t = (zh, eng) => en ? eng : zh
  const labels = {
    overview: t('项目概览', 'Overview'), milestones: t('里程碑', 'Milestones'), work: t('事项与任务', 'Work breakdown'),
    alerts: t('风险与问题', 'Attention'), activity: t('项目动态', 'Activity'), next: t('下一步计划', 'Next steps'),
    project: t('项目', 'Project'), milestone: t('里程碑', 'Milestone'), matter: t('事项', 'Matter'), task: t('任务', 'Task'),
    issue: t('问题', 'Issue'), risk: t('风险', 'Risk'), decision: t('决策', 'Decision'), change: t('变更', 'Change'),
    meeting: t('会议', 'Meeting'), followup: t('跟进', 'Follow-up'), active: t('进行中', 'Active'), archived: t('已归档', 'Archived'),
    open: t('未关闭', 'Open'), closed: t('已关闭', 'Closed'), todo: t('待办', 'To do'), doing: t('进行中', 'Doing'),
    review: t('待验收', 'In review'), done: t('已完成', 'Done'), pending: t('待确认', 'Pending'), approved: t('已批准', 'Approved'),
    rejected: t('已驳回', 'Rejected'), waiting: t('等待中', 'Waiting'), escalated: t('已升级', 'Escalated'),
  }
  const byId = new Map(data.rows.map(row => [row.id, row]))
  const project = byId.get(data.projectId)
  const fmt = value => !value ? '' : value.length === 10 ? value : new Date(value).toLocaleString(en ? 'en-GB' : 'zh-CN', { dateStyle: 'short', timeStyle: 'short' })
  const join = parts => parts.filter(Boolean).join(' · ')
  const board = $('#board'), view = $('main'), jump = $('#jump'), dialog = $('dialog'), detail = $('#detail')
  function add(parent, tag, value, cls) {
    const el = document.createElement(tag)
    if (value != null) el.textContent = value
    if (cls) el.className = cls
    parent.append(el)
    return el
  }
  function button(parent, title, action, cls) {
    const el = add(parent, 'button', title, cls)
    el.onclick = action
    return el
  }
  $('h1').textContent = project.title
  $('#stamp').textContent = join([t('全景快照', 'Snapshot'), fmt(data.capturedAt)])
  const overdue = t('已逾期', 'Overdue'), blocked = t('等待前置', 'Blocked')
  const missing = t('未填写', 'Not set')
  const empty = key => key === 'alerts' ? t('暂无未解决风险、问题或阻塞项', 'No open alerts') : t('暂无记录', 'No records')
  const phase = join([t('当前阶段', 'Phase'), data.phase || missing])
  const progress = join([t('任务完成', 'Tasks done'), `${data.done} / ${data.total}`])
  const trail = []
  const back = button($('dialog .bar'), '←', () => { trail.pop(); show() })
  back.setAttribute('aria-label', t('返回', 'Back'))
  button($('dialog .bar'), t('关闭', 'Close'), () => dialog.close())
  function open(key, id) {
    if (!dialog.open) trail.length = 0
    else trail.at(-1).scroll = dialog.scrollTop
    trail.push({ key, id, scroll: 0 })
    show()
  }
  function line(parent, row, key) {
    const el = button(parent, '', () => open(key, row.id), 'line' + (key === 'milestones' ? ' timeline' : ''))
    if (key === 'work' && row.depth) el.style.paddingLeft = `${6 + 13 * Math.min(4, row.depth)}px`
    const flag = row.overdue ? overdue : row.blocked ? blocked : ''
    const tone = flag || ['issue', 'risk'].includes(row.kind) ? 'warn' : ['done', 'closed', 'approved'].includes(row.status) ? 'ok' : 'live'
    add(el, 'span', '', 'dot ' + tone)
    const body = add(el, 'span', '', 'grow')
    add(body, 'b', row.title, 'clip')
    add(body, 'small', join([labels[row.kind], row.owner, fmt(key === 'activity' ? row.updatedAt : row.due)]))
    add(el, 'span', flag || labels[row.status], 'tag ' + tone)
    el.title = row.title
  }
  function show() {
    const { key, id, scroll } = trail.at(-1)
    const row = byId.get(id)
    back.hidden = trail.length === 1
    $('#heading').textContent = row ? row.title : labels[key]
    detail.replaceChildren()
    if (row) {
      add(detail, 'small', join([labels[row.kind], labels[row.status], row.overdue && overdue, row.blocked && blocked]))
      if (id === project.id) {
        add(detail, 'p', join([phase, progress]))
        if (data.goal && data.goal !== row.detail) add(detail, 'p', data.goal)
        if (data.members.length) add(detail, 'p', t('成员：', 'Team: ') + data.members.join(' / '))
      }
      add(detail, 'p', join([t('负责人：', 'Owner: ') + (row.owner || missing), row.due && t('截止：', 'Due: ') + fmt(row.due)]))
      if (row.detail) add(detail, 'p', row.detail)
      add(detail, 'small', t('更新于 ', 'Updated ') + fmt(row.updatedAt))
      const relations = [
        [t('所属事项', 'Matter'), [row.matterId]], [t('上级任务', 'Parent'), [row.parentId]],
        [t('前置任务', 'Prerequisites'), row.deps || []],
        [t('关联记录', 'Related'), data.rows.filter(r => r.parentId === id || r.matterId === id).map(r => r.id)],
      ]
      for (const [label, ids] of relations) {
        const items = ids.map(id => byId.get(id)).filter(Boolean)
        if (!items.length) continue
        add(detail, 'small', label, 'caption')
        items.forEach(item => line(detail, item, ''))
      }
    } else {
      const ids = data.sections[key]
      if (!ids.length) add(detail, 'p', empty(key), 'muted')
      ids.forEach(id => line(detail, byId.get(id), key))
    }
    if (!dialog.open) dialog.showModal()
    dialog.scrollTop = scroll
    $('dialog .bar button:not([hidden])').focus({ preventScroll: true })
  }

  const cards = [], keys = Object.keys(data.sections)
  const colors = ['#6de2c4', '#98bcff', '#c2a6ff', '#ffab94', '#8cd6ea', '#f4cc86']
  const jumpLabel = t('定位模块', 'Go to section')
  jump.setAttribute('aria-label', jumpLabel)
  add(jump, 'option', jumpLabel).value = ''
  keys.forEach((key, index) => {
    const ids = data.sections[key]
    add(jump, 'option', labels[key]).value = key
    const card = add(board, 'article')
    cards.push(card)
    card.style.setProperty('--accent', colors[index])
    const bar = add(card, 'div', '', 'bar')
    add(bar, 'h2', labels[key])
    const overview = key === 'overview'
    button(bar, (overview ? t('详情', 'Details') : `${t('全部', 'All')} ${ids.length}`) + ' ↗', () => open(key, overview ? project.id : null))
    if (overview) {
      const summary = button(card, '', () => open(key, project.id), 'summary')
      const pct = data.total ? Math.round(100 * data.done / data.total) : 0
      const ring = add(summary, 'span', '', 'ring')
      ring.style.setProperty('--pct', `${pct}%`)
      add(ring, 'b', data.total ? `${pct}%` : '—')
      const info = add(summary, 'span', '', 'grow')
      add(info, 'b', progress, 'clip')
      add(info, 'small', phase, 'clip')
      add(info, 'small', join([labels[project.status], project.owner]), 'clip')
      add(card, 'p', data.goal || t('尚未填写项目目标或简介', 'No goal or description yet'), 'goal')
    } else {
      if (!ids.length) add(card, 'p', empty(key), 'empty')
      ids.slice(0, 4).forEach(id => line(card, byId.get(id), key))
    }
  })

  const nav = $('nav')
  add(nav, 'small', t('拖标题移动卡片 · 拖空白平移 · 滚轮缩放', 'Drag headers or background · Scroll to zoom'))
  add(nav, 'small', t('拖标题移卡 · 拖空白平移 · 双指或滚轮缩放', 'Drag header to move · Pinch or scroll to zoom'), 'compact')
  button(nav, '−', () => zoom(0.85)).setAttribute('aria-label', t('缩小', 'Zoom out'))
  const scaleLabel = add(nav, 'output')
  button(nav, '+', () => zoom(1.18)).setAttribute('aria-label', t('放大', 'Zoom in'))
  button(nav, t('适应', 'Fit'), () => fit(true))
  button(nav, t('重排', 'Reset'), () => { layout(true); fit(false) })
  let scale = 1, x = 0, y = 0, drag, positions, columns, z = 1
  function paint() {
    board.style.transform = `translate(${x}px,${y}px) scale(${scale})`
    scaleLabel.textContent = `${Math.round(scale * 100)}%`
    cards.forEach((card, i) => { card.style.transform = `translate(${positions[i][0]}px,${positions[i][1]}px)` })
  }
  const storageKey = () => `panorama:${data.snapshotId}:${columns}`
  function layout(reset) {
    columns = view.clientWidth < 610 ? 1 : view.clientWidth < 920 ? 2 : 3
    positions = cards.map((_, i) => [i % columns * 356, Math.floor(i / columns) * 276])
    try {
      if (reset) localStorage.removeItem(storageKey())
      const saved = JSON.parse(localStorage.getItem(storageKey()))
      if (Array.isArray(saved) && saved.length === cards.length && saved.every(p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && Math.abs(v) < 100000))) positions = saved
    } catch { /* Layout is optional when browser storage is unavailable. */ }
  }
  function fit(all) {
    const xs = positions.map(p => p[0]), ys = positions.map(p => p[1])
    const left = Math.min(...xs), top = Math.min(...ys)
    const w = Math.max(...xs) - left + 336, h = Math.max(...ys) - top + 256
    const width = view.clientWidth, height = view.clientHeight
    const full = all || columns === 3
    scale = Math.max(.05, Math.min(1.2, (width - 32) / w, full ? (height - 32) / h : 1))
    x = (width - w * scale) / 2 - left * scale
    y = Math.max(16, (height - h * scale) / 2) - top * scale
    paint()
  }
  function zoom(factor, cx = view.clientWidth / 2, cy = view.clientHeight / 2) {
    const next = Math.min(3, Math.max(.05, scale * factor))
    x = cx - (cx - x) * next / scale
    y = cy - (cy - y) * next / scale
    scale = next
    paint()
  }
  jump.onchange = () => {
    const i = keys.indexOf(jump.value)
    if (i < 0) return
    scale = Math.min(1.25, (view.clientWidth - 24) / 336, (view.clientHeight - 24) / 256)
    x = view.clientWidth / 2 - (positions[i][0] + 168) * scale
    y = view.clientHeight / 2 - (positions[i][1] + 128) * scale
    cards[i].style.zIndex = ++z
    jump.value = ''
    paint()
  }
  view.addEventListener('wheel', e => {
    e.preventDefault()
    const rect = view.getBoundingClientRect()
    zoom(Math.exp(-Math.sign(e.deltaY) * .12), e.clientX - rect.left, e.clientY - rect.top)
  }, { passive: false })
  let pinch
  function gesture(touches) {
    const [a, b] = touches, rect = view.getBoundingClientRect()
    return {
      cx: (a.clientX + b.clientX) / 2 - rect.left,
      cy: (a.clientY + b.clientY) / 2 - rect.top,
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    }
  }
  view.ontouchstart = e => {
    if (e.touches.length !== 2) return
    if (drag) view.releasePointerCapture(drag.id)
    pinch = gesture(e.touches)
  }
  view.ontouchmove = e => {
    if (!pinch || e.touches.length !== 2) return
    const next = gesture(e.touches)
    x += next.cx - pinch.cx; y += next.cy - pinch.cy
    zoom(next.distance / pinch.distance, next.cx, next.cy)
    pinch = next
  }
  view.ontouchend = view.ontouchcancel = () => { pinch = null }
  view.onpointerdown = e => {
    if (pinch || drag || e.button !== 0 || e.target.closest('button')) return
    const i = cards.indexOf(e.target.closest('.bar')?.parentElement)
    if (i >= 0) cards[i].style.zIndex = ++z
    drag = { id: e.pointerId, i, px: e.clientX, py: e.clientY }
    view.setPointerCapture(e.pointerId)
  }
  view.onpointermove = e => {
    if (pinch || drag?.id !== e.pointerId) return
    const dx = e.clientX - drag.px, dy = e.clientY - drag.py
    drag.px = e.clientX; drag.py = e.clientY
    if (drag.i < 0) { x += dx; y += dy }
    else { positions[drag.i][0] += dx / scale; positions[drag.i][1] += dy / scale }
    paint()
  }
  view.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return
    if (drag.i >= 0) {
      try { localStorage.setItem(storageKey(), JSON.stringify(positions)) } catch { /* ephemeral layout */ }
    }
    drag = null
  }
  function resize() { layout(false); fit(false) }
  window.addEventListener('resize', resize)
  resize()
}
