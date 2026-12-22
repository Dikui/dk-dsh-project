/* dk-dsh-canvas · client half (native dynamic client bundle, zero build step)
 *
 * Mounts into:
 * 1. Right Sidebar Tab (`ctx.sidebarRightTabs` + `sidebar.right.pane.tab` + guide entry + Cmd+Shift+K shortcut)
 * 2. Fullscreen Workspace Panel (`sidebar.panellist` + `main`) for wide whiteboard co-editing
 * 3. Live Session Watcher: auto-reveals the right Canvas tab & hot-reloads whenever an Agent calls
 *    `canvas_open`, `canvas_patch`, or `canvas_write_state` in the current session!
 * 4. Two-Way Bridge:
 *    - `canvas:storage-write` -> debounced disk persistence (`state.json`)
 *    - `canvas:runtime-error` / `canvas:console-error` -> error banner + 1-click "Send to Agent to Fix"
 *    - `canvas:element-picked` / `canvas:text-selected` -> injects precise DOM/quote prompt into DSH chat composer
 */
(function () {
  'use strict'

  var NS = 'dk-dsh-canvas'
  var TAB_ID = 'dk-dsh-canvas/tab'
  var TAB_KIND = 'canvas'
  var BRIDGE_URL = '/api/dk-dsh-canvas/dispatch'

  var MESSAGES = {
    zh: {
      'type.label': '交互画布',
      'guide.title': '交互画布 (Canvas)',
      'guide.desc': '实时预览与双向编辑 HTML、战略白板、React 与 3D 应用',
      'panel.label': 'Canvas 画布中心',
      'toolbar.preview': '预览',
      'toolbar.code': '源码',
      'toolbar.state': '实时状态 JSON',
      'toolbar.inspect': '点选追问',
      'toolbar.inspecting': '点选中 (Esc 退出)',
      'toolbar.reload': '刷新画布',
      'toolbar.importLocal': '打开本地文件',
      'toolbar.exportHtml': '导出源码',
      'toolbar.exportState': '导出状态 JSON',
      'toolbar.saveCode': '保存为新版本',
      'toolbar.viewport.fluid': '自适应',
      'toolbar.viewport.desktop': '桌面宽屏',
      'toolbar.viewport.mobile': '移动端',
      'status.synced': '同步就绪',
      'status.saving': '保存中…',
      'status.saved': '已保存',
      'toolbar.document': '画布文档',
      'toolbar.version': '历史版本',
      'toolbar.files': '文件操作',
      'toolbar.minus': '缩小',
      'toolbar.plus': '放大',
      'toolbar.reset': '重置缩放',
      'toolbar.full': '全屏',
      'toolbar.exit': '退出全屏',
      'toolbar.denied': '当前环境不支持全屏',
      'toolbar.auto': '主题：跟随系统',
      'toolbar.light': '主题：浅色',
      'toolbar.dark': '主题：深色',
      'error.banner': '捕获到画布运行时错误：',
      'error.autofix': '一键发给 Agent 修复',
      'error.dismiss': '忽略',
      'empty.title': '还没有打开的交互画布',
      'empty.desc': '在左侧对话中让 Agent 使用 Canvas 创建白板、图表或交互应用，或者直接加载本地已有的 HTML / JSX / Markdown 文件（如战略白板）。',
      'empty.openFile': '加载本机 HTML / 白板文件',
      'empty.demoBoard': '创建示例交互画布',
      'modal.import.title': '加载本机文件到 DSH Canvas',
      'modal.import.fileLabel': 'HTML / JSX / SVG / MD 文件绝对路径',
      'modal.import.filePlaceholder': '/path/to/board.html',
      'modal.import.stateLabel': '可选：预加载 JSON 状态备份绝对路径（如战略白板备份）',
      'modal.import.statePlaceholder': '/path/to/backup.json',
      'modal.import.submit': '载入并开启本地双向同步',
      'modal.cancel': '取消',
      'toast.composerInjected': '已将上下文填入左侧聊天输入框',
      'toast.composerCopied': '已生成追问指令并复制到剪贴板',
      'toast.savedVersion': '已保存为新版本 v{v}',
      'version.restore': '回滚到此版本'
    },
    en: {
      'type.label': 'Canvas',
      'guide.title': 'Interactive Canvas',
      'guide.desc': 'Live preview & two-way sync for HTML, Strategy Whiteboards, React & 3D apps',
      'panel.label': 'Canvas Studio',
      'toolbar.preview': 'Preview',
      'toolbar.code': 'Code',
      'toolbar.state': 'Live State JSON',
      'toolbar.inspect': 'Pick Element',
      'toolbar.inspecting': 'Picking (Esc)',
      'toolbar.reload': 'Reload',
      'toolbar.importLocal': 'Open Local File',
      'toolbar.exportHtml': 'Export Source',
      'toolbar.exportState': 'Export State JSON',
      'toolbar.saveCode': 'Save New Version',
      'toolbar.viewport.fluid': 'Fluid',
      'toolbar.viewport.desktop': 'Desktop',
      'toolbar.viewport.mobile': 'Mobile',
      'status.synced': 'Sync ready',
      'status.saving': 'Saving…',
      'status.saved': 'Saved',
      'toolbar.document': 'Canvas document',
      'toolbar.version': 'Version history',
      'toolbar.files': 'File actions',
      'toolbar.minus': 'Zoom out',
      'toolbar.plus': 'Zoom in',
      'toolbar.reset': 'Reset zoom',
      'toolbar.full': 'Fullscreen',
      'toolbar.exit': 'Exit fullscreen',
      'toolbar.denied': 'Fullscreen unavailable',
      'toolbar.auto': 'Theme: automatic',
      'toolbar.light': 'Theme: light',
      'toolbar.dark': 'Theme: dark',
      'error.banner': 'Runtime error captured:',
      'error.autofix': 'Send to Agent to Fix',
      'error.dismiss': 'Dismiss',
      'empty.title': 'No Canvas open yet',
      'empty.desc': 'Ask the Agent in chat to build an app or whiteboard in Canvas, or load an existing local HTML / JSX / Markdown file directly.',
      'empty.openFile': 'Load Local HTML / Whiteboard',
      'empty.demoBoard': 'Create Starter Canvas',
      'modal.import.title': 'Load Local File into DSH Canvas',
      'modal.import.fileLabel': 'Absolute path to HTML / JSX / SVG / MD file',
      'modal.import.filePlaceholder': '/path/to/board.html',
      'modal.import.stateLabel': 'Optional: Absolute path to JSON state backup',
      'modal.import.statePlaceholder': '/path/to/backup.json',
      'modal.import.submit': 'Load with Two-Way Disk Sync',
      'modal.cancel': 'Cancel',
      'toast.composerInjected': 'Inserted context into chat composer',
      'toast.composerCopied': 'Copied prompt to clipboard',
      'toast.savedVersion': 'Saved as version v{v}',
      'version.restore': 'Restore this version'
    }
  }

  async function callHost(action, input) {
    var headers = {
      'content-type': 'application/json',
      'x-dk-dsh-canvas': '1'
    }
    if (typeof window !== 'undefined' && window.location && window.location.protocol === ('dsh-app' + ':')) {
      headers['x-dk-dsh-canvas-desktop'] = '1'
    }
    var res = await fetch(BRIDGE_URL, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: headers,
      body: JSON.stringify({ action: action, input: input || {} })
    })
    var data = await res.json().catch(function () { return null })
    if (!res.ok || !data || data.ok !== true) {
      var msg = (data && data.error && data.error.message) || ('HTTP ' + res.status)
      throw new Error(msg)
    }
    return data.result
  }

  function injectIntoChatComposer(text) {
    if (typeof document === 'undefined') return false
    var selectors = [
      '[data-composer-input]',
      '[data-composer-card] [role="textbox"][contenteditable="true"]',
      '[data-bt-composer-input]',
      'textarea[placeholder]'
    ]
    var el = null
    for (var i = 0; i < selectors.length; i++) {
      el = document.querySelector(selectors[i])
      if (el) break
    }
    if (!el) return false

    try {
      el.focus()
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        var cur = el.value || ''
        var next = cur ? (cur.trimEnd() + '\n\n' + text) : text
        var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')
        if (setter && setter.set) setter.set.call(el, next)
        else el.value = next
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      if (el.isContentEditable) {
        var sel = window.getSelection()
        if (sel) {
          var range = document.createRange()
          range.selectNodeContents(el)
          range.collapse(false)
          sel.removeAllRanges()
          sel.addRange(range)
        }
        var prefix = (el.textContent || '').trim().length > 0 ? '\n\n' : ''
        if (typeof document.execCommand === 'function') {
          document.execCommand('insertText', false, prefix + text)
        } else {
          el.textContent = (el.textContent || '') + prefix + text
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: prefix + text, inputType: 'insertText' }))
        }
        return true
      }
    } catch (_) {}
    return false
  }

  function downloadBlob(filename, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' })
    var url = URL.createObjectURL(blob)
    var a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(function () { URL.revokeObjectURL(url) }, 3000)
  }

  var STARTER_DEMO_HTML = [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="UTF-8" /><title>DSH 交互画布示例</title>',
    '<style>',
    'body{margin:0;padding:28px;background:#141416;color:#ececf1;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}',
    '.wrap{max-width:680px;margin:0 auto;display:flex;flex-direction:column;gap:16px}',
    '.card{background:#1c1c1f;border:1px solid #2c2c34;border-left:3px solid #38bdf8;border-radius:12px;padding:18px}',
    '.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}',
    'button{height:32px;padding:0 12px;border-radius:8px;border:1px solid #383844;background:#24242a;color:#ececf1;cursor:pointer;font-size:12.5px}',
    'button.primary{background:#0284c7;border-color:#38bdf8;color:#fff}',
    'input{flex:1;height:32px;padding:0 10px;border-radius:8px;border:1px solid #2c2c34;background:#121215;color:#ececf1}',
    'li{margin:6px 0;color:#cbd5e1;font-size:13.5px}',
    '</style></head><body>',
    '<div class="wrap">',
    '  <div class="card">',
    '    <h2 style="margin:0 0 6px;font-size:17px;">DSH Canvas · 双向持久化就绪</h2>',
    '    <p style="margin:0;color:#9a9aa6;font-size:13px;">在此处添加的任何节点都会实时落盘到本地 state.json，左侧 DSH Agent 调用 canvas_read_state 即可直接读取你的最新修改。</p>',
    '    <div class="row">',
    '      <input id="noteInput" placeholder="输入一条新的白板灵感或待办…" />',
    '      <button class="primary" id="addBtn">+ 添加并同步落盘</button>',
    '    </div>',
    '    <ul id="noteList" style="margin:14px 0 0;padding-left:18px;"></ul>',
    '  </div>',
    '</div>',
    '<script>',
    'var KEY = "dsh-starter-notes";',
    'var items = JSON.parse(localStorage.getItem(KEY) || JSON.stringify(["支持完整运行战略白板 v38 与多层分支下钻", "支持点选任意 DOM 元素一键发给 Agent 精准迭代"]));',
    'function render(){',
    '  var ul = document.getElementById("noteList"); ul.innerHTML = "";',
    '  items.forEach(function(txt){',
    '    var li = document.createElement("li"); li.textContent = txt;',
    '    ul.appendChild(li);',
    '  });',
    '}',
    'document.getElementById("addBtn").addEventListener("click", function(){',
    '  var inp = document.getElementById("noteInput"); var v = inp.value.trim(); if(!v) return;',
    '  items.push(v); inp.value = ""; localStorage.setItem(KEY, JSON.stringify(items)); render();',
    '});',
    'render();',
    '<\/script></body></html>'
  ].join('\n')

  var STYLE_ID = 'dk-dsh-canvas-styles'
  var STYLES = [
    '.dkc-root{--panel:var(--dsw-alias-bg-layer-1,#20242d);--base:var(--dsw-alias-bg-base,#15181f);--ink:var(--dsw-alias-label-primary,#eff2fc);--muted:var(--dsw-alias-label-secondary,#98a2b4);--edge:var(--dsw-alias-border-l2,#80808040);--accent:#5486fa;position:relative;isolation:isolate;container-type:size;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;min-width:0;background:radial-gradient(var(--edge) .8px,transparent 1px) center/18px 18px,var(--base);color:var(--ink);font:13px system-ui,sans-serif}',
    '.dkc-root[data-theme=light]{color-scheme:light;--panel:#fff;--base:#f5f7fa;--ink:#1b2333;--muted:#647186;--edge:#dce2eb;--accent:#3466ef}',
    '.dkc-root[data-theme=dark]{color-scheme:dark;--panel:#20242d;--base:#15181f;--ink:#eff2fc;--muted:#a4aec1;--edge:#353b48;--accent:#89acff}',
    '.dkc-root *,.dkc-root *::before,.dkc-root *::after{box-sizing:border-box}',
    '.dkc-toolbar,.dkc-bar-group,.dkc-dock{display:flex;align-items:center;gap:5px;min-width:0}',
    '.dkc-toolbar{justify-content:space-between;padding:10px;position:relative;z-index:4;flex:none}',
    '.dkc-bar-group{flex-wrap:wrap}',
    '.dkc-dock{border:1px solid var(--edge);border-radius:12px;padding:4px;background:var(--panel);box-shadow:0 3px 12px #10182d0d,0 1px 3px #10182d0a;gap:2px}',
    '.dkc-actions{position:relative;flex:none;margin-left:auto}',
    '.dkc-docs>svg{color:var(--accent);flex:none;margin:0 5px}',
    '.dkc-select{min-width:0;max-width:220px;height:30px;padding:0 5px;border:0;border-radius:7px;background:var(--panel);color:var(--ink);font:inherit;font-weight:600;text-overflow:ellipsis;cursor:pointer}',
    '.dkc-ver-select{width:62px;flex:none;background:var(--base);color:var(--muted);font:12px monospace}',
    '.dkc-tool{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;height:32px;min-width:32px;padding:0 7px;background:none;color:var(--ink);border:0;border-radius:7px;font:12px system-ui;cursor:pointer}',
    '.dkc-tool:hover:not(:disabled),.dkc-select:hover{background:var(--base);color:var(--accent)}',
    '.dkc-tool[aria-pressed=true]{background:color-mix(in srgb,var(--accent) 13%,transparent);color:var(--accent)}',
    '.dkc-tool:disabled{opacity:.4;cursor:default}',
    '.dkc-tool:focus-visible,.dkc-select:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}',
    '.dkc-menu{position:absolute;right:0;top:calc(100% + 6px);flex-direction:column;align-items:stretch;max-height:calc(100cqh - 62px);overflow:auto}',
    '.dkc-menu .dkc-tool{justify-content:flex-start;white-space:nowrap;padding:0 12px}',
    '.dkc-rail{position:absolute;left:9px;top:50%;transform:translateY(-50%);flex-direction:column;max-height:100%;overflow:auto;scrollbar-width:thin}',
    '.dkc-rule{height:1px;width:22px;background:var(--edge);margin:3px auto;flex:none}',
    '.dkc-zoom{position:absolute;right:10px;bottom:8px}',
    '.dkc-zoom .dkc-tool{height:28px;font:12px system-ui;font-variant-numeric:tabular-nums}',
    '.dkc-zoom .dkc-tool:nth-child(2){width:52px}',
    '.dkc-stage{position:relative;flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden;padding:0 10px 10px 60px}',
    '.dkc-stage[data-mode=preview]{padding-bottom:54px}',
    '.dkc-stage[data-mode=empty]{padding:0;overflow:auto}',
    '.dkc-frame-wrap{flex:1;min-height:0;display:flex;overflow:auto;border-radius:9px}',
    '.dkc-viewport{flex:none;margin:auto;overflow:clip}',
    '.dkc-iframe{border:0;display:block;transform-origin:top left;background:var(--panel)}',
    '.dkc-iframe-mobile{border:1px solid var(--edge);border-radius:12px}',
    '@container (max-width:560px){.dkc-status-text,.dkc-docs>svg,.dkc-action-label{display:none}.dkc-toolbar{padding:6px}.dkc-rail{left:5px}.dkc-stage{padding-inline:52px 5px}.dkc-ver-select{width:51px}.dkc-tool{min-width:29px;padding:0 5px}}',
    '@container (max-width:420px) or (max-height:390px){.dkc-rail{position:static;transform:none;flex-direction:row;align-self:center;margin:0 0 5px;max-width:100%;flex:none}.dkc-rule{width:1px;height:18px;margin:0 2px}.dkc-stage{padding-inline:5px}.dkc-toolbar{flex-wrap:wrap}.dkc-docs{flex:1;min-width:132px}}',
    '.dkc-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;padding:0 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));background:var(--dsw-alias-bg-layer-1,#1f1f24);color:var(--dsw-alias-label-primary,#ececf1);font:inherit;font-size:12px;font-weight:540;cursor:pointer;white-space:nowrap;transition:background .14s ease,border-color .14s ease}',
    '.dkc-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.18))}',
    '.dkc-btn:disabled{opacity:.48;cursor:default}',
    '.dkc-btn-primary{background:#0284c7;border-color:#38bdf8;color:#fff}',
    '.dkc-btn-primary:hover:not(:disabled){background:#0369a1}',
    '.dkc-btn-active{background:rgba(56,189,248,.16);border-color:#38bdf8;color:#7dd3fc}',
    '.dkc-status-dot{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--muted);padding:0 4px;white-space:nowrap}',
    '.dkc-dot{width:7px;height:7px;border-radius:50%;background:#34d399;flex:none}',
    '.dkc-dot-saving{background:#fbbf24}',
    '.dkc-err-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 12px;background:rgba(239,68,68,.12);border-bottom:1px solid rgba(239,68,68,.35);color:var(--ink);font-size:12px;flex:none}',
    '.dkc-err-msg{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
    '.dkc-audit-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 12px;background:rgba(251,191,36,.11);border-bottom:1px solid rgba(251,191,36,.3);color:var(--ink);font-size:11.5px;flex:none}',
    '.dkc-editor-wrap{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}',
    '.dkc-editor-head{display:flex;align-items:center;justify-content:space-between;padding:6px 12px;background:var(--panel);border-bottom:1px solid var(--edge);font-size:11.5px;color:var(--muted);gap:6px;flex-wrap:wrap;overflow-wrap:anywhere}',
    '.dkc-textarea{flex:1 1 auto;width:100%;min-height:0;margin:0;padding:14px 16px;border:none;outline:none;resize:none;background:var(--panel);color:var(--ink);font:12.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
    '.dkc-empty{flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:32px 24px;gap:12px}',
    '.dkc-empty-icon{width:52px;height:52px;border-radius:14px;display:grid;place-items:center;background:rgba(56,189,248,.12);color:#38bdf8}',
    '.dkc-empty h3{margin:0;font-size:16px;font-weight:650}',
    '.dkc-empty p{margin:0;max-width:440px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary,#9a9aa6)}',
    '.dkc-modal-mask{position:fixed;inset:0;z-index:2500;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px}',
    '.dkc-modal{width:100%;max-width:520px;background:var(--dsw-alias-bg-layer-1,#1c1c1f);border:1px solid var(--dsw-alias-border-l2,#32323a);border-radius:14px;padding:18px 20px;display:flex;flex-direction:column;gap:12px;box-shadow:0 24px 64px rgba(0,0,0,.55)}',
    '.dkc-modal h3{margin:0;font-size:15.5px;font-weight:650}',
    '.dkc-field{display:flex;flex-direction:column;gap:5px}',
    '.dkc-field label{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);font-weight:550}',
    '.dkc-input{height:34px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#2e2e36);background:var(--dsw-alias-bg-base,#121215);color:var(--dsw-alias-label-primary,#ececf1);font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace}',
    '.dkc-toast{position:absolute;bottom:56px;left:50%;transform:translateX(-50%);padding:7px 14px;border-radius:8px;background:#27272f;border:1px solid #454552;color:#f4f4f5;font-size:12px;box-shadow:0 8px 24px rgba(0,0,0,.45);z-index:50;pointer-events:none}',
    'html:has([data-dockkit-pointer]) .dkc-iframe{pointer-events:none}'
  ].join('\n')

  function createPlugin(React) {
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useRef = React.useRef
    var useCallback = React.useCallback

    function CanvasIcon(props) {
      var sz = (props && props.size) || 16
      return h('svg', {
        width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true'
      },
        h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 3.5 }),
        h('path', { d: 'M14 3v18' }),
        h('path', { d: 'M6.5 8.5h4' }),
        h('path', { d: 'M6.5 12h3' }),
        h('circle', { cx: 17.5, cy: 9, r: 1.3 }))
    }

    var toolPaths = {
      preview: 'M2 12Q12 -3 22 12Q12 27 2 12Z M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
      code: 'M7 6l-6 6 6 6M17 6l6 6-6 6M14 4l-4 16',
      state: 'M9 3Q5 3 6 8Q6 12 3 12Q6 12 6 16Q5 21 9 21M15 3Q19 3 18 8Q18 12 21 12Q19 12 18 16Q19 21 15 21',
      inspect: 'M3 8V3h5m8 0h5v5M3 16v5h5M10 10l11 4-5 2-2 5z',
      desktop: 'M3 4h18v13H3zM12 17v4m-5 0h10', mobile: 'M6 2h12v20H6zM11 19h2',
      reload: 'M4 10a8 8 0 1 1 1 7M4 4v6h6', minus: 'M5 12h14', plus: 'M5 12h14M12 5v14',
      full: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6', exit: 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6',
      files: 'M3 6h7l2 2h9v12H3z', download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
      dark: 'M21 14A9 9 0 0 1 10 3A9 9 0 1 0 21 14Z', auto: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18v18',
      light: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M7 12a5 5 0 1 0 10 0a5 5 0 1 0-10 0'
    }

    function tool(icon, label, onClick, options) {
      var opts = options || {}
      return h('button', {
        type: 'button', className: 'dkc-tool', title: label, 'aria-label': label,
        'aria-pressed': opts.active, 'aria-expanded': opts.expanded, disabled: opts.disabled, onClick: onClick
      }, icon && h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: toolPaths[icon] })), opts.text)
    }

    function CanvasSurface(props) {
      var tr = props.tr
      var sessionId = props.sessionId || null
      var initialDocId = props.initialDocId || null

      var [docs, setDocs] = useState([])
      var [activeDocId, setActiveDocId] = useState(initialDocId)
      var [docData, setDocData] = useState(null)
      var [selectedVersion, setSelectedVersion] = useState(null)
      var [mode, setMode] = useState('preview')
      var [viewportMode, setViewportMode] = useState('fluid')
      var [codeDraft, setCodeDraft] = useState('')
      var [stateJsonText, setStateJsonText] = useState('{}')
      var [syncState, setSyncState] = useState('synced')
      var [inspecting, setInspecting] = useState(false)
      var [runtimeError, setRuntimeError] = useState(null)
      var [importModal, setImportModal] = useState(false)
      var [importFilePath, setImportFilePath] = useState('')
      var [importStatePath, setImportStatePath] = useState('')
      var [importBusy, setImportBusy] = useState(false)
      var [importErr, setImportErr] = useState(null)
      var [toast, setToast] = useState(null)
      var [iframeKey, setIframeKey] = useState(0)

      var [theme, setTheme] = useState('auto')
      var [zoom, setZoom] = useState(100)
      var [fullscreen, setFullscreen] = useState(false)
      var [filesOpen, setFilesOpen] = useState(false)
      var rootRef = useRef(null)
      var actionsRef = useRef(null)
      var iframeRef = useRef(null)

      useEffect(function () {
        function update() { setFullscreen(document.fullscreenElement === rootRef.current) }
        document.addEventListener('fullscreenchange', update)
        return function () { document.removeEventListener('fullscreenchange', update) }
      }, [])

      useEffect(function () {
        if (!filesOpen) return
        function close(e) {
          if (e.type === 'keydown' ? e.key === 'Escape' : !actionsRef.current?.contains(e.target)) setFilesOpen(false)
        }
        document.addEventListener('pointerdown', close)
        document.addEventListener('keydown', close)
        window.addEventListener('blur', close)
        return function () {
          document.removeEventListener('pointerdown', close)
          document.removeEventListener('keydown', close)
          window.removeEventListener('blur', close)
        }
      }, [filesOpen])
      var lastRevRef = useRef(0)
      var saveTimerRef = useRef(null)
      var toastTimerRef = useRef(null)

      var showToast = useCallback(function (msg) {
        setToast(msg)
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
        toastTimerRef.current = setTimeout(function () { setToast(null) }, 2600)
      }, [])

      var loadDoc = useCallback(async function (targetId, ver) {
        if (!targetId) return
        try {
          var detail = await callHost('read', ver ? { docId: targetId, version: ver } : { docId: targetId })
          setDocData(detail)
          setActiveDocId(detail.docId)
          setSelectedVersion(detail.version)
          setCodeDraft(detail.content || '')
          setStateJsonText(JSON.stringify(detail.storage || {}, null, 2))
          setRuntimeError(null)
          setInspecting(false)
        } catch (err) {
          showToast(err.message || '读取画布失败')
        }
      }, [showToast])

      var refreshList = useCallback(async function (preferId) {
        try {
          var list = await callHost('list', { sessionId: sessionId })
          lastRevRef.current = list.revision || lastRevRef.current
          var items = Array.isArray(list.items) ? list.items : []
          setDocs(items)
          var pick = preferId || activeDocId || list.activeDocId || (items[0] && items[0].docId) || null
          if (pick) {
            await loadDoc(pick, null)
          } else {
            setDocData(null)
          }
        } catch (_) {}
      }, [sessionId, activeDocId, loadDoc])

      useEffect(function () {
        refreshList(initialDocId)
      }, [initialDocId])

      useEffect(function () {
        var timer = setInterval(async function () {
          if (typeof document !== 'undefined' && document.hidden) return
          try {
            var status = await callHost('poll', { sessionId: sessionId })
            if (status && status.revision > lastRevRef.current) {
              lastRevRef.current = status.revision
              var ev = status.lastEvent
              var nextDoc = (ev && (!ev.sessionId || !sessionId || ev.sessionId === sessionId) && ev.docId) || activeDocId || status.sessionDocId
              var list = await callHost('list', { sessionId: sessionId })
              setDocs(Array.isArray(list.items) ? list.items : [])
              if (nextDoc) await loadDoc(nextDoc, null)
            }
          } catch (_) {}
        }, 1400)
        return function () { clearInterval(timer) }
      }, [sessionId, activeDocId, loadDoc])

      useEffect(function () {
        function onMessage(event) {
          var msg = event && event.data
          if (!msg || msg.source !== 'dk-dsh-canvas') return
          if (activeDocId && msg.docId && msg.docId !== activeDocId) return

          var type = msg.type
          var payload = msg.payload || {}

          if (type === 'canvas:storage-write' || type === 'canvas:storage-remove' || type === 'canvas:storage-clear') {
            var snap = payload.snapshot || {}
            setStateJsonText(JSON.stringify(snap, null, 2))
            setSyncState('saving')
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
            saveTimerRef.current = setTimeout(function () {
              callHost('writeState', { docId: msg.docId || activeDocId, snapshot: snap }).then(function () {
                setSyncState('saved')
              }).catch(function () {})
            }, 220)
          } else if (type === 'canvas:runtime-error' || type === 'canvas:console-error') {
            setRuntimeError({
              message: payload.message || 'Unknown Error',
              lineno: payload.lineno || 0,
              stack: payload.stack || ''
            })
          } else if (type === 'canvas:element-picked') {
            setInspecting(false)
            var prompt = '[Canvas `' + (activeDocId || '') + '` 局部修改] 选中元素 `' + (payload.selector || '') + '`'
              + (payload.text ? '（当前内容：“' + payload.text + '”）' : '')
              + '\n请针对该位置进行以下调整：'
            if (injectIntoChatComposer(prompt)) {
              showToast(tr('toast.composerInjected'))
            } else if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(prompt).then(function () { showToast(tr('toast.composerCopied')) })
            }
          } else if (type === 'canvas:inspector-cancelled') {
            setInspecting(false)
          } else if (type === 'canvas:ask-agent' && payload.prompt) {
            if (injectIntoChatComposer(payload.prompt)) showToast(tr('toast.composerInjected'))
          }
        }
        window.addEventListener('message', onMessage)
        return function () {
          window.removeEventListener('message', onMessage)
          if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
        }
      }, [activeDocId, showToast, tr])

      function toggleInspector() {
        var next = !inspecting
        setInspecting(next)
        if (mode !== 'preview') setMode('preview')
        var win = iframeRef.current && iframeRef.current.contentWindow
        if (win) {
          win.postMessage({ source: 'dk-dsh-canvas-host', type: 'host:toggle-inspector', enabled: next }, '*')
        }
      }

      function sendErrorToAgent() {
        if (!runtimeError || !docData) return
        var prompt = '右侧 Canvas 画布 `' + docData.docId + '` (`' + docData.filename + '`, v' + docData.version + ') 运行时报错：\n```\n'
          + runtimeError.message
          + (runtimeError.lineno ? ' (line ' + runtimeError.lineno + ')' : '')
          + (runtimeError.stack ? '\n' + runtimeError.stack : '')
          + '\n```\n请调用 `canvas_patch` 修复该错误并确认预览恢复正常。'
        if (injectIntoChatComposer(prompt)) {
          showToast(tr('toast.composerInjected'))
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(prompt).then(function () { showToast(tr('toast.composerCopied')) })
        }
      }

      async function saveEditedCode() {
        if (!docData) return
        try {
          var res = await callHost('open', {
            docId: docData.docId,
            title: docData.title,
            filename: docData.filename,
            kind: docData.kind,
            content: codeDraft,
            sessionId: sessionId,
            summary: '手动编辑源码保存'
          })
          await refreshList(res.docId)
          setMode('preview')
          showToast(tr('toast.savedVersion').replace('{v}', String(res.version)))
        } catch (err) {
          showToast(err.message || '保存失败')
        }
      }

      async function saveEditedStateJson() {
        if (!docData) return
        try {
          var parsed = JSON.parse(stateJsonText)
          await callHost('writeState', { docId: docData.docId, snapshot: parsed })
          await loadDoc(docData.docId, null)
          setMode('preview')
          setIframeKey(function (k) { return k + 1 })
          showToast(tr('status.saved'))
        } catch (err) {
          showToast('JSON 格式有误：' + (err.message || ''))
        }
      }

      async function handleImportLocal(e) {
        if (e && e.preventDefault) e.preventDefault()
        if (!importFilePath.trim() || importBusy) return
        setImportBusy(true)
        setImportErr(null)
        try {
          var payload = {
            filePath: importFilePath.trim(),
            sessionId: sessionId,
            summary: '导入本机文件'
          }
          if (importStatePath.trim()) payload.stateJsonPath = importStatePath.trim()
          var res = await callHost('open', payload)
          setImportModal(false)
          setMode('preview')
          await refreshList(res.docId)
        } catch (err) {
          setImportErr(err.message || '导入失败')
        } finally {
          setImportBusy(false)
        }
      }

      async function createStarterDemo() {
        try {
          var res = await callHost('open', {
            docId: 'dsh-canvas-starter',
            title: 'DSH 交互画布示例',
            filename: 'dsh-canvas-starter.html',
            kind: 'html',
            content: STARTER_DEMO_HTML,
            sessionId: sessionId,
            summary: '初始化示例画布'
          })
          await refreshList(res.docId)
        } catch (err) {
          showToast(err.message || '创建失败')
        }
      }

      async function handleVersionChange(verStr) {
        var ver = Number(verStr)
        if (!docData || !Number.isInteger(ver)) return
        await loadDoc(docData.docId, ver)
      }

      async function handleRestoreVersion() {
        if (!docData || selectedVersion === docData.latestVersion) return
        try {
          var res = await callHost('restoreVersion', {
            docId: docData.docId,
            version: selectedVersion,
            sessionId: sessionId
          })
          await refreshList(res.docId)
          showToast(tr('toast.savedVersion').replace('{v}', String(res.version)))
        } catch (err) {
          showToast(err.message || '回滚失败')
        }
      }

      var auditIssues = docData && docData.audit
        ? [].concat(docData.audit.errors || [], docData.audit.warnings || [])
        : []

      async function toggleFullscreen() {
        try {
          if (document.fullscreenElement === rootRef.current) await document.exitFullscreen()
          else await rootRef.current.requestFullscreen()
        } catch { showToast(tr('toolbar.denied')) }
      }

      function viewButton(view) {
        return tool(view, tr('toolbar.' + view), function () {
          if (mode === view) return
          setInspecting(false)
          setMode(view)
        }, { active: mode === view })
      }

      function fileAction(icon, key, run) {
        var label = tr('toolbar.' + key)
        return tool(icon, label, function () { setFilesOpen(false); run() }, { text: label })
      }

      var mobile = viewportMode === 'mobile'
      var preview = docData && mode === 'preview'
      var nextTheme = { auto: 'light', light: 'dark', dark: 'auto' }[theme]
      return h('div', { className: 'dkc-root', ref: rootRef, 'data-theme': theme },
        h('header', { className: 'dkc-toolbar' },
          docs.length ? h('div', { className: 'dkc-dock dkc-docs' },
            h(CanvasIcon, { size: 19 }),
            h('select', {
              className: 'dkc-select', value: activeDocId || '', title: docData?.filename,
              onChange: function (e) { loadDoc(e.target.value, null) }, 'aria-label': tr('toolbar.document')
            }, docs.map(function (d) {
              return h('option', { key: d.docId, value: d.docId, title: d.filename }, d.title || d.filename)
            })),
            docData?.versions?.length ? h('select', {
              className: 'dkc-select dkc-ver-select', value: String(selectedVersion || docData.version),
              onChange: function (e) { handleVersionChange(e.target.value) }, 'aria-label': tr('toolbar.version')
            }, docData.versions.slice().reverse().map(function (v) {
              return h('option', { key: v.version, value: String(v.version) }, 'v' + v.version + ' · ' + (v.summary || ''))
            })) : null,
            docData?.latestVersion && selectedVersion && selectedVersion !== docData.latestVersion
              ? tool('reload', tr('version.restore'), handleRestoreVersion) : null
          ) : null,
          h('div', { className: 'dkc-dock dkc-actions', ref: actionsRef },
            docData && h('span', { className: 'dkc-status-dot', role: 'status', title: tr('status.' + syncState) + ' ' + (docData.stateFilePath || '') },
              h('span', { className: 'dkc-dot' + (syncState === 'saving' ? ' dkc-dot-saving' : '') }),
              h('span', { className: 'dkc-status-text' }, tr('status.' + syncState))),
            fullscreen && !preview && tool('exit', tr('toolbar.exit'), toggleFullscreen),
            tool(theme, tr('toolbar.' + theme) + ' → ' + tr('toolbar.' + nextTheme), function () { setTheme(nextTheme) }),
            tool('files', tr('toolbar.files'), function () { setFilesOpen(!filesOpen) }, {
              expanded: filesOpen, text: h('span', { className: 'dkc-action-label' }, tr('toolbar.files'))
            }),
            filesOpen && h('div', { className: 'dkc-dock dkc-menu' },
              fileAction('files', 'importLocal', function () { setImportErr(null); setImportModal(true) }),
              docData && fileAction('download', 'exportHtml', function () {
                downloadBlob(docData.filename, docData.content, 'text/html;charset=utf-8')
              }),
              docData && fileAction('download', 'exportState', function () {
                downloadBlob(docData.docId + '-state.json', stateJsonText, 'application/json;charset=utf-8')
              }))
          )
        ),

        runtimeError ? h('div', { className: 'dkc-err-bar', role: 'alert' },
          h('span', { className: 'dkc-err-msg' }, tr('error.banner') + ' ' + runtimeError.message),
          h('div', { className: 'dkc-bar-group' },
            h('button', { type: 'button', className: 'dkc-btn dkc-btn-primary', onClick: sendErrorToAgent }, tr('error.autofix')),
            h('button', { type: 'button', className: 'dkc-btn', onClick: function () { setRuntimeError(null) } }, tr('error.dismiss'))
          )
        ) : null,

        auditIssues.length > 0 && mode === 'code' ? h('div', { className: 'dkc-audit-bar' },
          h('span', null, '静态检查发现 ' + auditIssues.length + ' 项提示：' + auditIssues[0].message)
        ) : null,

        h('div', { className: 'dkc-stage', 'data-mode': docData ? mode : 'empty' },
          docData && h('div', { className: 'dkc-dock dkc-rail' },
            viewButton('preview'), viewButton('code'), viewButton('state'),
            preview && h('span', { className: 'dkc-rule' }),
            preview && tool('inspect', tr(inspecting ? 'toolbar.inspecting' : 'toolbar.inspect'), toggleInspector, { active: inspecting }),
            preview && tool(mobile ? 'mobile' : 'desktop', tr(mobile ? 'toolbar.viewport.fluid' : 'toolbar.viewport.mobile'),
              function () { setViewportMode(mobile ? 'fluid' : 'mobile') }, { active: mobile }),
            preview && tool('reload', tr('toolbar.reload'), function () {
              loadDoc(docData.docId, selectedVersion)
              setIframeKey(function (k) { return k + 1 })
            })),
          preview && h('div', { className: 'dkc-dock dkc-zoom' },
            tool('minus', tr('toolbar.minus'), function () { setZoom(zoom - 10) }, { disabled: zoom <= 50 }),
            tool(null, tr('toolbar.reset'), function () { setZoom(100) }, { text: zoom + '%' }),
            tool('plus', tr('toolbar.plus'), function () { setZoom(zoom + 10) }, { disabled: zoom >= 200 }),
            tool(fullscreen ? 'exit' : 'full', tr(fullscreen ? 'toolbar.exit' : 'toolbar.full'), toggleFullscreen)),
          !docData ? h('div', { className: 'dkc-empty' },
            h('div', { className: 'dkc-empty-icon' }, h(CanvasIcon, { size: 26 })),
            h('h3', null, tr('empty.title')),
            h('p', null, tr('empty.desc')),
            h('div', { className: 'dkc-bar-group', style: { justifyContent: 'center', marginTop: '6px' } },
              h('button', { type: 'button', className: 'dkc-btn dkc-btn-primary', onClick: function () { setImportModal(true) } }, tr('empty.openFile')),
              h('button', { type: 'button', className: 'dkc-btn', onClick: createStarterDemo }, tr('empty.demoBoard'))
            )
          ) : mode === 'preview' ? h('div', { className: 'dkc-frame-wrap' },
            h('div', { className: 'dkc-viewport', style: {
              width: mobile ? (390 * zoom / 100) + 'px' : zoom + '%', height: zoom + '%'
            } }, h('iframe', {
              key: docData.docId + ':' + docData.version + ':' + iframeKey,
              ref: iframeRef,
              style: { width: (10000 / zoom) + '%', height: (10000 / zoom) + '%', transform: 'scale(' + zoom / 100 + ')' },
              className: 'dkc-iframe' + (viewportMode === 'mobile' ? ' dkc-iframe-mobile' : ''),
              title: docData.title || 'DSH Canvas',
              sandbox: 'allow-scripts allow-forms allow-downloads allow-modals allow-popups',
              srcDoc: docData.assembledHtml
            }))
          ) : mode === 'code' ? h('div', { className: 'dkc-editor-wrap' },
            h('div', { className: 'dkc-editor-head' },
              h('span', null, docData.filename + ' · v' + docData.version + (docData.sourcePath ? ' (' + docData.sourcePath + ')' : '')),
              h('button', { type: 'button', className: 'dkc-btn dkc-btn-primary', onClick: saveEditedCode }, tr('toolbar.saveCode'))
            ),
            h('textarea', {
              className: 'dkc-textarea',
              value: codeDraft,
              spellCheck: false,
              onChange: function (e) { setCodeDraft(e.target.value) }
            })
          ) : h('div', { className: 'dkc-editor-wrap' },
            h('div', { className: 'dkc-editor-head' },
              h('span', null, '本地持久化文件：' + (docData.stateFilePath || 'state.json')),
              h('button', { type: 'button', className: 'dkc-btn dkc-btn-primary', onClick: saveEditedStateJson }, '应用并热更新状态 JSON')
            ),
            h('textarea', {
              className: 'dkc-textarea',
              value: stateJsonText,
              spellCheck: false,
              onChange: function (e) { setStateJsonText(e.target.value) }
            })
          ),

          toast ? h('div', { className: 'dkc-toast' }, toast) : null
        ),

        importModal ? h('div', {
          className: 'dkc-modal-mask',
          onMouseDown: function (e) { if (e.target === e.currentTarget && !importBusy) setImportModal(false) }
        },
          h('form', { className: 'dkc-modal', onSubmit: handleImportLocal },
            h('h3', null, tr('modal.import.title')),
            importErr ? h('div', { style: { color: '#fca5a5', fontSize: '12px' } }, importErr) : null,
            h('div', { className: 'dkc-field' },
              h('label', null, tr('modal.import.fileLabel')),
              h('input', {
                className: 'dkc-input',
                type: 'text',
                value: importFilePath,
                placeholder: tr('modal.import.filePlaceholder'),
                onChange: function (e) { setImportFilePath(e.target.value) }
              })
            ),
            h('div', { className: 'dkc-field' },
              h('label', null, tr('modal.import.stateLabel')),
              h('input', {
                className: 'dkc-input',
                type: 'text',
                value: importStatePath,
                placeholder: tr('modal.import.statePlaceholder'),
                onChange: function (e) { setImportStatePath(e.target.value) }
              })
            ),
            h('div', { className: 'dkc-bar-group', style: { justifyContent: 'flex-end', marginTop: '4px' } },
              h('button', { type: 'button', className: 'dkc-btn', disabled: importBusy, onClick: function () { setImportModal(false) } }, tr('modal.cancel')),
              h('button', { type: 'submit', className: 'dkc-btn dkc-btn-primary', disabled: importBusy }, tr('modal.import.submit'))
            )
          )
        ) : null
      )
    }

    function RightSidebarCanvasBody(props) {
      var info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
      var navDocId = info && info.tab && info.tab.navigation && info.tab.navigation.params && info.tab.navigation.params.docId
      return h(CanvasSurface, {
        tr: props.tr,
        sessionId: props.sessionId || null,
        initialDocId: navDocId || null
      })
    }

    function RightSidebarCanvasTitle(props) {
      var info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
      var label = (info && info.tab && info.tab.title) || props.tr('type.label')
      return h(React.Fragment, null,
        h('span', { style: { display: 'inline-flex', marginRight: '5px' } }, h(CanvasIcon, { size: 14 })),
        label
      )
    }

    return {
      name: NS,
      inject: ['slots', 'locale'],
      apply: function (ctx) {
        var effect = function (fn, label) {
          return typeof ctx.effect === 'function' ? ctx.effect(fn, label) : fn()
        }

        effect(function () {
          return ctx.locale.register(NS, MESSAGES)
        }, 'dk-dsh-canvas: locale')

        var translate = ctx.locale.bind(NS)
        var tr = function (key) {
          try {
            var val = translate(key)
            if (typeof val === 'string' && val && val !== key) return val
          } catch (_) {}
          return MESSAGES.zh[key] || MESSAGES.en[key] || key
        }

        effect(function () {
          if (typeof document === 'undefined' || !document.head) return function () {}
          if (document.getElementById(STYLE_ID)) return function () {}
          var style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = STYLES
          document.head.appendChild(style)
          return function () { style.remove() }
        }, 'dk-dsh-canvas: styles')

        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: NS }, function FullCanvasMain() {
            return h(CanvasSurface, { tr: tr, sessionId: null, initialDocId: null })
          })
        })
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: NS,
            order: 34,
            label: function () { return tr('panel.label') }
          }, function LeftNavIcon(props) {
            return h(CanvasIcon, { size: (props && props.size) || 18 })
          })
        })

        ctx.inject(['sidebarRight', 'sidebarRightTabs'], function (scope) {
          scope.effect(function () {
            return scope.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              keepMounted: true,
              priority: 'extension',
              title: function () { return tr('type.label') },
              guide: [{
                id: 'canvas-guide',
                commandId: 'canvas.open',
                order: 18,
                title: function () { return tr('guide.title') },
                description: function () { return tr('guide.desc') },
                icon: CanvasIcon
              }]
            })
          }, 'dk-dsh-canvas: right-sidebar tab type')

          scope.effect(function () {
            return scope.slots.inject('sidebar.right.pane.tab', function () {
              return scope.slots.register({
                name: 'sidebar.right.pane.tab',
                key: TAB_ID,
                locale: NS,
                inject: function (sessionId) {
                  return { sessionId: sessionId }
                }
              }, function BoundBody(props) {
                return h(RightSidebarCanvasBody, Object.assign({}, props, { tr: tr }))
              })
            })
          }, 'dk-dsh-canvas: right-sidebar tab body')

          scope.effect(function () {
            return scope.slots.inject('sidebar.right.pane.tab.title', function () {
              return scope.slots.register({
                name: 'sidebar.right.pane.tab.title',
                key: TAB_ID
              }, function BoundTitle(props) {
                return h(RightSidebarCanvasTitle, Object.assign({}, props, { tr: tr }))
              })
            })
          }, 'dk-dsh-canvas: right-sidebar tab title')

          scope.inject(['shortcuts'], function (scScope) {
            scScope.effect(function () {
              return scScope.shortcuts.register({
                id: 'canvas.open',
                label: function () { return tr('guide.title') },
                aliases: ['canvas', 'whiteboard', 'open canvas'],
                defaults: {
                  'desktop:macos': { code: 'KeyK', modifiers: ['primary', 'shift'] },
                  'desktop:windows': { code: 'KeyK', modifiers: ['primary', 'shift'] },
                  'desktop:linux': { code: 'KeyK', modifiers: ['primary', 'shift'] },
                  'web:macos': { code: 'KeyK', modifiers: ['primary', 'shift'] },
                  'web:windows': { code: 'KeyK', modifiers: ['primary', 'shift'] }
                },
                regions: ['page', 'editable', 'terminal'],
                modals: [],
                resolve: function (arg) {
                  var target = scope.sidebarRight.commandTarget(arg && arg.target)
                  if (!target) return { status: 'blocked', reason: '请先打开一个会话' }
                  return {
                    status: 'handled',
                    run: function () {
                      scope.sidebarRight.openTabFromTarget(TAB_KIND, target)
                    }
                  }
                }
              })
            }, 'dk-dsh-canvas: shortcut')
          })

          scope.effect(function () {
            var seenRev = 0
            var initialized = false
            var timer = setInterval(async function () {
              if (typeof document !== 'undefined' && document.hidden) return
              var onScreenSession = scope.sidebarRight.mounted && typeof scope.sidebarRight.mounted.getSnapshot === 'function'
                ? scope.sidebarRight.mounted.getSnapshot()
                : undefined
              if (!onScreenSession) return
              try {
                var status = await callHost('poll', { sessionId: onScreenSession })
                if (!status) return
                if (!initialized) {
                  seenRev = status.revision || 0
                  initialized = true
                  return
                }
                if (status.revision > seenRev) {
                  seenRev = status.revision
                  var ev = status.lastEvent
                  if (ev && (ev.type === 'open' || ev.type === 'patch') && (!ev.sessionId || ev.sessionId === onScreenSession)) {
                    try {
                      scope.sidebarRight.openTab(TAB_KIND, { params: { docId: ev.docId } })
                    } catch (_) {}
                  }
                }
              } catch (_) {}
            }, 1200)
            return function () { clearInterval(timer) }
          }, 'dk-dsh-canvas: auto-reveal right tab')
        })
      }
    }
  }

  if (typeof window !== 'undefined' && window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === 'function') {
    window.__ModuleLoader__.load({
      id: NS,
      factory: function (require) {
        return createPlugin(require('react'))
      }
    })
  }
})();
