/**
 * Sandbox HTML & React Runtime Assembler for dk-dsh-canvas.
 *
 * Wraps raw HTML, React (.jsx / .tsx), SVG, and Markdown documents with a
 * lightweight, zero-intrusion bridge that powers:
 * 1. Disk-backed `localStorage` hydration & live two-way sync (`canvas:storage-write`)
 *    so apps like `strategy_whiteboard.html` automatically persist user edits to
 *    real local `.state.json` files and expose live state back to the DSH Agent!
 * 2. Runtime error & console.error capture (`canvas:runtime-error`) for 1-click Agent auto-fix.
 * 3. Visual DOM Element Inspector (`canvas:toggle-inspector` -> `canvas:element-picked`)
 *    so clicking any card/button/section sends its selector + text snippet into the DSH chat composer.
 * 4. Offline-first JSX/TSX transpiler + Mini React VDOM & utility stylesheet so `.jsx`/`.tsx`
 *    runs cleanly inside the sandboxed iframe even with zero external network dependencies.
 */

/**
 * Lightweight zero-dependency JSX/TSX transpiler for self-contained React Canvas apps.
 * Converts JSX tags (`<div className="x">...</div>`, `<>...</>`, self-closing `<Icon />`)
 * into `React.createElement(...)` calls.
 * @param {string} source
 * @returns {string}
 */
export function transpileLiteJsx(source) {
  let code = String(source || '')

  // Strip simple TypeScript `interface` / `type` declarations
  code = code.replace(/^\s*(?:export\s+)?interface\s+[A-Za-z_$][\w$]*\s*\{[\s\S]*?\n\}\s*$/gm, '')
  code = code.replace(/^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*\s*=\s*[^;\n]+;?\s*$/gm, '')
  // Strip generic type arguments on React hooks like useState<number>(0)
  code = code.replace(/\b(useState|useRef|useMemo|useCallback|useContext|createContext)\s*<[^>()]+>\s*\(/g, '$1(')

  const out = []
  let i = 0
  const n = code.length

  function isIdentStart(ch) {
    return /[A-Za-z_$]/.test(ch || '')
  }
  function isIdentChar(ch) {
    return /[A-Za-z0-9_$.-]/.test(ch || '')
  }
  function prevNonSpaceChar(str) {
    for (let k = str.length - 1; k >= 0; k--) {
      if (!/\s/.test(str[k])) return str[k]
    }
    return ''
  }
  function prevWord(str) {
    const m = /([A-Za-z_$][\w$]*)\s*$/.exec(str)
    return m ? m[1] : ''
  }
  function canStartJsxAt(accum) {
    const prev = prevNonSpaceChar(accum)
    if (!prev) return true
    if ('=(,[{:?;!&|+-*~^%<>'.includes(prev)) return true
    const word = prevWord(accum)
    return ['return', 'case', 'yield', 'await', 'else', 'throw'].includes(word)
  }

  function skipString(quote) {
    let s = quote
    i++
    while (i < n) {
      const ch = code[i]
      s += ch
      i++
      if (ch === '\\' && i < n) {
        s += code[i]
        i++
      } else if (ch === quote) {
        break
      }
    }
    return s
  }

  function readBalancedExpr() {
    i++
    let depth = 1
    let expr = ''
    while (i < n && depth > 0) {
      const ch = code[i]
      if (ch === "'" || ch === '"' || ch === '`') {
        expr += skipString(ch)
        continue
      }
      if (ch === '/' && code[i + 1] === '/') {
        while (i < n && code[i] !== '\n') { expr += code[i]; i++ }
        continue
      }
      if (ch === '/' && code[i + 1] === '*') {
        expr += '/*'
        i += 2
        while (i < n && !(code[i] === '*' && code[i + 1] === '/')) { expr += code[i]; i++ }
        if (i < n) { expr += '*/'; i += 2 }
        continue
      }
      if (ch === '<' && canStartJsxAt(expr) && (code[i + 1] === '>' || isIdentStart(code[i + 1]))) {
        const parsed = parseJsxElement()
        if (parsed !== null) {
          expr += parsed
          continue
        }
      }
      if (ch === '{') {
        depth++
        expr += ch
        i++
      } else if (ch === '}') {
        depth--
        if (depth > 0) expr += ch
        i++
      } else {
        expr += ch
        i++
      }
    }
    return expr.trim()
  }

  function parseJsxElement() {
    const start = i
    if (code[i] !== '<') return null
    i++
    let isFragment = false
    let tagName = ''
    if (code[i] === '>') {
      isFragment = true
      i++
    } else if (isIdentStart(code[i])) {
      while (i < n && isIdentChar(code[i])) {
        tagName += code[i]
        i++
      }
    } else {
      i = start
      return null
    }

    const propsParts = []
    const spreads = []
    let selfClosing = false

    if (!isFragment) {
      while (i < n) {
        while (i < n && /\s/.test(code[i])) i++
        if (code[i] === '/' && code[i + 1] === '>') {
          selfClosing = true
          i += 2
          break
        }
        if (code[i] === '>') {
          i++
          break
        }
        if (code[i] === '{' && code.slice(i, i + 4).startsWith('{...')) {
          const expr = readBalancedExpr()
          spreads.push(expr.replace(/^\.\.\.\s*/, ''))
          continue
        }
        if (!isIdentStart(code[i])) {
          i = start
          return null
        }
        let attr = ''
        while (i < n && isIdentChar(code[i])) {
          attr += code[i]
          i++
        }
        while (i < n && /\s/.test(code[i])) i++
        let valExpr = 'true'
        if (code[i] === '=') {
          i++
          while (i < n && /\s/.test(code[i])) i++
          if (code[i] === '"' || code[i] === "'") {
            valExpr = skipString(code[i])
          } else if (code[i] === '{') {
            valExpr = readBalancedExpr() || 'undefined'
          }
        }
        propsParts.push(`${JSON.stringify(attr)}: (${valExpr})`)
      }
    }

    const children = []
    if (!selfClosing) {
      let textBuf = ''
      const flushText = () => {
        if (!textBuf) return
        const normalized = textBuf.replace(/\r\n/g, '\n')
        if (/^\s*$/.test(normalized) && normalized.includes('\n')) {
          textBuf = ''
          return
        }
        const cleanedText = normalized.replace(/\n\s+/g, ' ').replace(/\s+\n/g, ' ')
        if (cleanedText) children.push(JSON.stringify(cleanedText))
        textBuf = ''
      }

      while (i < n) {
        if (code[i] === '<' && code[i + 1] === '/') {
          flushText()
          i += 2
          while (i < n && code[i] !== '>') i++
          if (i < n) i++
          break
        }
        if (code[i] === '<' && (code[i + 1] === '>' || isIdentStart(code[i + 1]))) {
          flushText()
          const childEl = parseJsxElement()
          if (childEl !== null) {
            children.push(childEl)
            continue
          }
        }
        if (code[i] === '{') {
          flushText()
          const expr = readBalancedExpr()
          if (expr && !/^\/\*[\s\S]*\*\/$/.test(expr)) children.push(`(${expr})`)
          continue
        }
        textBuf += code[i]
        i++
      }
    }

    const tagExpr = isFragment
      ? 'React.Fragment'
      : (/^[A-Z_$]/.test(tagName) || tagName.includes('.') ? tagName : JSON.stringify(tagName))

    let propsExpr = 'null'
    if (spreads.length > 0 && propsParts.length > 0) {
      propsExpr = `Object.assign({}, ${spreads.join(', ')}, { ${propsParts.join(', ')} })`
    } else if (spreads.length > 0) {
      propsExpr = spreads.length === 1 ? spreads[0] : `Object.assign({}, ${spreads.join(', ')})`
    } else if (propsParts.length > 0) {
      propsExpr = `{ ${propsParts.join(', ')} }`
    }

    return children.length > 0
      ? `React.createElement(${tagExpr}, ${propsExpr}, ${children.join(', ')})`
      : `React.createElement(${tagExpr}, ${propsExpr})`
  }

  while (i < n) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      out.push(skipString(ch))
      continue
    }
    if (ch === '/' && code[i + 1] === '/') {
      while (i < n && code[i] !== '\n') { out.push(code[i]); i++ }
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      out.push('/*')
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) { out.push(code[i]); i++ }
      if (i < n) { out.push('*/'); i += 2 }
      continue
    }
    if (ch === '<' && (code[i + 1] === '>' || isIdentStart(code[i + 1]))) {
      const recent = out.slice(-16).join('')
      if (canStartJsxAt(recent)) {
        const el = parseJsxElement()
        if (el !== null) {
          out.push(el)
          continue
        }
      }
    }
    out.push(ch)
    i++
  }

  return out.join('')
}

/**
 * Simple zero-dependency Markdown renderer for Markdown Canvas documents.
 */
function renderMarkdownHtml(mdText) {
  const lines = String(mdText || '').replace(/\r\n/g, '\n').split('\n')
  const html = []
  let inCode = false
  let codeBuf = []
  let listOpen = false

  const inlineFmt = (s) => escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')

  const closeList = () => {
    if (listOpen) {
      html.push('</ul>')
      listOpen = false
    }
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      closeList()
      if (!inCode) {
        inCode = true
        codeBuf = []
      } else {
        html.push('<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>')
        inCode = false
      }
      continue
    }
    if (inCode) {
      codeBuf.push(line)
      continue
    }
    const hMatch = /^(#{1,3})\s+(.*)$/.exec(line)
    if (hMatch) {
      closeList()
      const lvl = hMatch[1].length
      html.push(`<h${lvl}>${inlineFmt(hMatch[2])}</h${lvl}>`)
      continue
    }
    const bqMatch = /^>\s?(.*)$/.exec(line)
    if (bqMatch) {
      closeList()
      html.push(`<blockquote>${inlineFmt(bqMatch[1])}</blockquote>`)
      continue
    }
    const liMatch = /^\s*[-*•]\s+(.*)$/.exec(line)
    if (liMatch) {
      if (!listOpen) {
        html.push('<ul>')
        listOpen = true
      }
      html.push(`<li>${inlineFmt(liMatch[1])}</li>`)
      continue
    }
    closeList()
    if (!line.trim()) continue
    html.push(`<p>${inlineFmt(line)}</p>`)
  }
  closeList()
  if (inCode) html.push('<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>')
  return html.join('\n')
}

const SVG_NS = 'http' + '://www.w3.org/2000/svg'

/**
 * Minimal self-contained React-compatible VDOM runtime injected into React Canvas iframes
 * so `.jsx`/`.tsx` components work 100% offline with zero external CDN dependencies!
 */
const MINI_REACT_RUNTIME = `
(function () {
  if (window.React && window.ReactDOM) return;
  var SVG_URI = '${SVG_NS}';
  var Fragment = Symbol('Fragment');
  var currentInstance = null;
  var hookIndex = 0;

  function createElement(type, props) {
    var children = [];
    for (var i = 2; i < arguments.length; i++) {
      flattenChild(arguments[i], children);
    }
    var finalProps = Object.assign({}, props || {});
    if (children.length === 1) finalProps.children = children[0];
    else if (children.length > 1) finalProps.children = children;
    return { type: type, props: finalProps, children: children };
  }

  function flattenChild(child, out) {
    if (child === null || child === undefined || typeof child === 'boolean') return;
    if (Array.isArray(child)) {
      for (var i = 0; i < child.length; i++) flattenChild(child[i], out);
    } else {
      out.push(child);
    }
  }

  function createInstance(rootContainer, rootComponent) {
    var inst = {
      container: rootContainer,
      Component: rootComponent,
      hooks: [],
      effects: [],
      scheduled: false,
      rerender: function () {
        if (inst.scheduled) return;
        inst.scheduled = true;
        Promise.resolve().then(function () {
          inst.scheduled = false;
          mountTree(inst);
        });
      }
    };
    return inst;
  }

  function renderVNode(vnode, inst) {
    if (vnode === null || vnode === undefined || typeof vnode === 'boolean') {
      return document.createTextNode('');
    }
    if (typeof vnode === 'string' || typeof vnode === 'number') {
      return document.createTextNode(String(vnode));
    }
    if (vnode.type === Fragment) {
      var frag = document.createDocumentFragment();
      for (var i = 0; i < vnode.children.length; i++) {
        frag.appendChild(renderVNode(vnode.children[i], inst));
      }
      return frag;
    }
    if (typeof vnode.type === 'function') {
      var sub = vnode.type(vnode.props || {});
      return renderVNode(sub, inst);
    }
    var isSvg = ['svg', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'defs', 'marker', 'text', 'tspan', 'linearGradient', 'stop'].indexOf(vnode.type) >= 0;
    var el = isSvg
      ? document.createElementNS(SVG_URI, vnode.type)
      : document.createElement(vnode.type);
    var props = vnode.props || {};
    var keys = Object.keys(props);
    for (var k = 0; k < keys.length; k++) {
      var name = keys[k];
      var val = props[name];
      if (name === 'children' || name === 'key' || val === undefined || val === null) continue;
      if (name === 'ref' && typeof val === 'object') {
        val.current = el;
      } else if (name === 'ref' && typeof val === 'function') {
        val(el);
      } else if (name === 'className') {
        if (isSvg) el.setAttribute('class', String(val));
        else el.className = String(val);
      } else if (name === 'style' && typeof val === 'object') {
        Object.assign(el.style, val);
      } else if (name === 'dangerouslySetInnerHTML' && val && val.__html !== undefined) {
        el.innerHTML = String(val.__html);
      } else if (/^on[A-Z]/.test(name) && typeof val === 'function') {
        var evt = name.slice(2).toLowerCase();
        if (evt === 'change' && (vnode.type === 'input' || vnode.type === 'textarea')) evt = 'input';
        if (evt === 'doubleclick') evt = 'dblclick';
        el.addEventListener(evt, val);
      } else if (typeof val === 'boolean') {
        if (val) el.setAttribute(name, '');
        if (name in el) { try { el[name] = val; } catch (_) {} }
      } else {
        el.setAttribute(name === 'htmlFor' ? 'for' : name, String(val));
        if (!isSvg && (name === 'value' || name === 'checked')) {
          try { el[name] = val; } catch (_) {}
        }
      }
    }
    for (var c = 0; c < vnode.children.length; c++) {
      el.appendChild(renderVNode(vnode.children[c], inst));
    }
    return el;
  }

  function mountTree(inst) {
    currentInstance = inst;
    hookIndex = 0;
    var pendingEffects = [];
    inst.pendingEffects = pendingEffects;
    var tree = createElement(inst.Component, {});
    var dom = renderVNode(tree, inst);
    currentInstance = null;
    inst.container.innerHTML = '';
    inst.container.appendChild(dom);
    for (var i = 0; i < pendingEffects.length; i++) {
      var eff = pendingEffects[i];
      if (typeof eff.cleanup === 'function') { try { eff.cleanup(); } catch (_) {} }
      var clean = eff.fn();
      if (typeof clean === 'function') eff.record.cleanup = clean;
    }
  }

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (var i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true;
    return false;
  }

  var React = {
    Fragment: Fragment,
    createElement: createElement,
    useState: function (initial) {
      var inst = currentInstance;
      var idx = hookIndex++;
      if (inst.hooks.length <= idx) {
        inst.hooks[idx] = typeof initial === 'function' ? initial() : initial;
      }
      var setState = function (next) {
        var cur = inst.hooks[idx];
        var val = typeof next === 'function' ? next(cur) : next;
        if (!Object.is(cur, val)) {
          inst.hooks[idx] = val;
          inst.rerender();
        }
      };
      return [inst.hooks[idx], setState];
    },
    useReducer: function (reducer, initArg, initFn) {
      var inst = currentInstance;
      var idx = hookIndex++;
      if (inst.hooks.length <= idx) {
        inst.hooks[idx] = typeof initFn === 'function' ? initFn(initArg) : initArg;
      }
      var dispatch = function (action) {
        var next = reducer(inst.hooks[idx], action);
        if (!Object.is(inst.hooks[idx], next)) {
          inst.hooks[idx] = next;
          inst.rerender();
        }
      };
      return [inst.hooks[idx], dispatch];
    },
    useRef: function (initial) {
      var inst = currentInstance;
      var idx = hookIndex++;
      if (inst.hooks.length <= idx) inst.hooks[idx] = { current: initial };
      return inst.hooks[idx];
    },
    useMemo: function (factory, deps) {
      var inst = currentInstance;
      var idx = hookIndex++;
      var rec = inst.hooks[idx];
      if (!rec || depsChanged(rec.deps, deps)) {
        rec = { value: factory(), deps: deps };
        inst.hooks[idx] = rec;
      }
      return rec.value;
    },
    useCallback: function (fn, deps) {
      return React.useMemo(function () { return fn; }, deps);
    },
    useEffect: function (fn, deps) {
      var inst = currentInstance;
      var idx = hookIndex++;
      var rec = inst.hooks[idx];
      if (!rec || depsChanged(rec.deps, deps)) {
        var prevCleanup = rec && rec.cleanup;
        rec = { deps: deps, cleanup: prevCleanup };
        inst.hooks[idx] = rec;
        inst.pendingEffects.push({ fn: fn, cleanup: prevCleanup, record: rec });
      }
    },
    useLayoutEffect: function (fn, deps) {
      return React.useEffect(fn, deps);
    },
    createContext: function (defaultVal) {
      var ctx = { _currentValue: defaultVal };
      ctx.Provider = function (props) {
        if ('value' in props) ctx._currentValue = props.value;
        return props.children;
      };
      return ctx;
    },
    useContext: function (ctx) {
      return ctx ? ctx._currentValue : undefined;
    }
  };

  window.React = React;
  window.ReactDOM = {
    createRoot: function (container) {
      return {
        render: function (vnode) {
          var RootComp = typeof vnode.type === 'function' ? vnode.type : function () { return vnode; };
          var inst = createInstance(container, RootComp);
          mountTree(inst);
        }
      };
    }
  };
})();
`

/**
 * Built-in utility CSS subset covering common Tailwind classes so offline React apps
 * look crisp even without external stylesheet downloads.
 */
const OFFLINE_UTILITY_CSS = `
*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:#141416;color:#ececf1;font-family:-apple-system,BlinkMacSystemFont,"Inter","PingFang SC",sans-serif;-webkit-font-smoothing:antialiased}
.flex{display:flex}.inline-flex{display:inline-flex}.grid{display:grid}.hidden{display:none}.block{display:block}
.flex-col{flex-direction:column}.flex-row{flex-direction:row}.flex-wrap{flex-wrap:wrap}.flex-1{flex:1 1 0%}
.items-center{align-items:center}.items-start{align-items:flex-start}.justify-between{justify-content:space-between}.justify-center{justify-content:center}
.gap-1{gap:.25rem}.gap-2{gap:.5rem}.gap-3{gap:.75rem}.gap-4{gap:1rem}.gap-6{gap:1.5rem}
.p-2{padding:.5rem}.p-3{padding:.75rem}.p-4{padding:1rem}.p-6{padding:1.5rem}.p-8{padding:2rem}
.px-3{padding-left:.75rem;padding-right:.75rem}.px-4{padding-left:1rem;padding-right:1rem}.py-1\\.5{padding-top:.375rem;padding-bottom:.375rem}.py-2{padding-top:.5rem;padding-bottom:.5rem}
.m-0{margin:0}.mx-auto{margin-left:auto;margin-right:auto}.mt-2{margin-top:.5rem}.mt-4{margin-top:1rem}.mb-2{margin-bottom:.5rem}.mb-4{margin-bottom:1rem}
.w-full{width:100%}.h-full{height:100%}.min-h-screen{min-height:100vh}.max-w-4xl{max-width:56rem}.max-w-6xl{max-width:72rem}
.rounded{border-radius:.375rem}.rounded-lg{border-radius:.5rem}.rounded-xl{border-radius:.75rem}.rounded-2xl{border-radius:1rem}.rounded-full{border-radius:9999px}
.border{border:1px solid #2c2c34}.border-zinc-800,.border-slate-800{border-color:#27272a}
.bg-zinc-950,.bg-slate-950{background:#09090b}.bg-zinc-900,.bg-slate-900{background:#18181b}.bg-zinc-800,.bg-slate-800{background:#27272a}
.bg-sky-500,.bg-blue-600{background:#0284c7;color:#fff}.bg-emerald-500{background:#10b981;color:#052e16}
.text-xs{font-size:.75rem}.text-sm{font-size:.875rem}.text-base{font-size:1rem}.text-lg{font-size:1.125rem}.text-xl{font-size:1.25rem}.text-2xl{font-size:1.5rem}
.font-medium{font-weight:500}.font-semibold{font-weight:600}.font-bold{font-weight:700}
.text-white,.text-zinc-100,.text-slate-100{color:#f4f4f5}.text-zinc-400,.text-slate-400{color:#a1a1aa}.text-sky-400{color:#38bdf8}.text-emerald-400{color:#34d399}.text-amber-400{color:#fbbf24}.text-rose-400{color:#fb7185}
.shadow-lg{box-shadow:0 10px 28px rgba(0,0,0,.42)}.cursor-pointer{cursor:pointer}
.grid-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}.grid-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}
button{font:inherit;cursor:pointer}input,textarea,select{font:inherit;color:inherit;background:#121215;border:1px solid #2e2e36;border-radius:.5rem;padding:.45rem .65rem}
`

/**
 * Build the injected bridge `<script>` placed right before the app runs.
 * @param {object} options
 * @param {string} options.docId - Stable Canvas document ID.
 * @param {Record<string, string>} [options.initialStorage] - Disk-backed key/value map preloaded into localStorage.
 * @param {string} [options.nonce] - Instance token to tag postMessage traffic.
 * @returns {string} HTML `<script>` block.
 */
export function buildBridgeScript({ docId, initialStorage = {}, nonce = '' }) {
  const safeDocId = JSON.stringify(String(docId || 'default'))
  const safeNonce = JSON.stringify(String(nonce || ''))
  const safeStorage = JSON.stringify(initialStorage && typeof initialStorage === 'object' ? initialStorage : {}).replace(/<\//g, '<\\/')

  return `<script data-dsh-canvas-bridge="1">
(function () {
  var DOC_ID = ${safeDocId};
  var NONCE = ${safeNonce};
  var INITIAL_STORAGE = ${safeStorage};
  var memStore = Object.assign({}, INITIAL_STORAGE);

  function emit(type, payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          source: 'dk-dsh-canvas',
          docId: DOC_ID,
          nonce: NONCE,
          type: type,
          payload: payload || {}
        }, '*');
      }
    } catch (_) {}
  }

  // 1. Hydrate & proxy localStorage so sandboxed srcdoc/blob iframes NEVER fail
  // on opaque-origin SecurityError AND automatically sync every saveState() to disk!
  var nativeLS = null;
  try {
    var probeKey = '__dsh_ls_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    nativeLS = window.localStorage;
  } catch (_) {
    nativeLS = null;
  }

  if (nativeLS) {
    try {
      var initKeys = Object.keys(INITIAL_STORAGE);
      for (var i = 0; i < initKeys.length; i++) {
        var k = initKeys[i];
        if (typeof INITIAL_STORAGE[k] === 'string') {
          nativeLS.setItem(k, INITIAL_STORAGE[k]);
        }
      }
    } catch (_) {}
  }

  var storageProxy = {
    get length() {
      return Object.keys(memStore).length;
    },
    key: function (idx) {
      var keys = Object.keys(memStore);
      return idx >= 0 && idx < keys.length ? keys[idx] : null;
    },
    getItem: function (key) {
      var k = String(key);
      if (Object.prototype.hasOwnProperty.call(memStore, k)) return memStore[k];
      if (nativeLS) {
        try {
          var val = nativeLS.getItem(k);
          if (val !== null) {
            memStore[k] = val;
            return val;
          }
        } catch (_) {}
      }
      return null;
    },
    setItem: function (key, value) {
      var k = String(key);
      var v = String(value);
      var changed = memStore[k] !== v;
      memStore[k] = v;
      if (nativeLS) {
        try { nativeLS.setItem(k, v); } catch (_) {}
      }
      if (changed) {
        emit('canvas:storage-write', { key: k, value: v, snapshot: Object.assign({}, memStore) });
      }
    },
    removeItem: function (key) {
      var k = String(key);
      delete memStore[k];
      if (nativeLS) {
        try { nativeLS.removeItem(k); } catch (_) {}
      }
      emit('canvas:storage-remove', { key: k, snapshot: Object.assign({}, memStore) });
    },
    clear: function () {
      memStore = {};
      if (nativeLS) {
        try { nativeLS.clear(); } catch (_) {}
      }
      emit('canvas:storage-clear', { snapshot: {} });
    }
  };

  try {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      enumerable: true,
      get: function () { return storageProxy; }
    });
  } catch (_) {
    try {
      if (nativeLS && window.Storage && window.Storage.prototype) {
        var origSet = window.Storage.prototype.setItem;
        var origRemove = window.Storage.prototype.removeItem;
        window.Storage.prototype.setItem = function (k, v) {
          memStore[String(k)] = String(v);
          origSet.call(this, k, v);
          emit('canvas:storage-write', { key: String(k), value: String(v), snapshot: Object.assign({}, memStore) });
        };
        window.Storage.prototype.removeItem = function (k) {
          delete memStore[String(k)];
          origRemove.call(this, k);
          emit('canvas:storage-remove', { key: String(k), snapshot: Object.assign({}, memStore) });
        };
      }
    } catch (_) {}
  }

  window.__DSH_CANVAS__ = {
    docId: DOC_ID,
    getStateSnapshot: function () { return Object.assign({}, memStore); },
    sendPromptToAgent: function (promptText, contextData) {
      emit('canvas:ask-agent', { prompt: String(promptText || ''), context: contextData || null });
    }
  };

  // 2. Runtime Error & Console Error Capture
  window.addEventListener('error', function (event) {
    emit('canvas:runtime-error', {
      kind: 'uncaught-error',
      message: String(event.message || 'Runtime Error'),
      filename: String(event.filename || ''),
      lineno: Number(event.lineno || 0),
      colno: Number(event.colno || 0),
      stack: event.error && event.error.stack ? String(event.error.stack).slice(0, 2000) : ''
    });
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    emit('canvas:runtime-error', {
      kind: 'unhandled-rejection',
      message: reason && reason.message ? String(reason.message) : String(reason || 'Unhandled Promise Rejection'),
      stack: reason && reason.stack ? String(reason.stack).slice(0, 2000) : ''
    });
  });

  var origConsoleError = console.error;
  console.error = function () {
    try {
      var parts = [];
      for (var i = 0; i < arguments.length; i++) {
        var arg = arguments[i];
        if (arg instanceof Error) parts.push(arg.message + (arg.stack ? '\\n' + arg.stack : ''));
        else if (typeof arg === 'object' && arg !== null) {
          try { parts.push(JSON.stringify(arg)); } catch (_) { parts.push(String(arg)); }
        } else parts.push(String(arg));
      }
      emit('canvas:console-error', { message: parts.join(' ').slice(0, 2000) });
    } catch (_) {}
    return origConsoleError.apply(console, arguments);
  };

  // 3. Visual DOM Element Picker (Inspector) & Hot State Reload
  var inspecting = false;
  var hoverBox = null;

  function ensureHoverBox() {
    if (hoverBox && hoverBox.parentNode) return hoverBox;
    hoverBox = document.createElement('div');
    hoverBox.setAttribute('data-dsh-inspector-box', '1');
    hoverBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #38bdf8;background:rgba(56,189,248,0.14);border-radius:6px;transition:all 60ms ease;display:none;box-shadow:0 0 0 1px rgba(15,23,42,0.5);';
    var badge = document.createElement('span');
    badge.style.cssText = 'position:absolute;left:0;top:-22px;background:#0284c7;color:#fff;font:600 11px/16px ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis;';
    hoverBox.appendChild(badge);
    (document.body || document.documentElement).appendChild(hoverBox);
    return hoverBox;
  }

  function describeElement(el) {
    if (!el || el.nodeType !== 1) return null;
    var tag = el.tagName.toLowerCase();
    var id = el.id ? '#' + el.id : '';
    var cls = '';
    if (typeof el.className === 'string' && el.className.trim()) {
      var list = el.className.trim().split(/\\s+/).slice(0, 3);
      if (list.length) cls = '.' + list.join('.');
    }
    var cardId = el.getAttribute('data-card-id') || (el.closest && el.closest('[data-card-id]') ? el.closest('[data-card-id]').getAttribute('data-card-id') : '');
    var selector = tag + id + cls + (cardId ? '[data-card-id="' + cardId + '"]' : '');
    var text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
    return {
      selector: selector,
      tagName: tag,
      id: el.id || '',
      cardId: cardId || '',
      text: text
    };
  }

  var shape = 'point', origin = null;
  function startRegion(e) {
    if (!inspecting || shape === 'point' || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    origin = {x:e.clientX, y:e.clientY};
    ensureHoverBox().style.borderRadius = shape === 'circle' ? '50%' : '0';
  }
  function endRegion(e) {
    if (!origin) return;
    e.preventDefault(); e.stopPropagation();
    var x = Math.min(origin.x,e.clientX), y = Math.min(origin.y,e.clientY);
    var w = Math.abs(e.clientX-origin.x), h = Math.abs(e.clientY-origin.y);
    origin = null;
    if (w < 4 || h < 4) return;
    var hits = new Set();
    for (var i=0;i<7;i++) for (var j=0;j<7;j++) {
      var u=(i-3)/7, v=(j-3)/7;
      if (shape === 'circle' && u*u+v*v>0.25) continue;
      var item=describeElement(document.elementFromPoint(x+w*(0.5+u),y+h*(0.5+v)));
      if (item && hits.size<10) hits.add(item.selector+' '+item.text.slice(0,30));
    }
    emit('canvas:element-picked',{selector:(shape==='circle'?'圈画':'框选')+' '+[x,y,w,h].join(',')+' px @ '+innerWidth+'×'+innerHeight+' · '+Array.from(hits).join('; ')});
    setInspecting(false);
    window.addEventListener('click', blockRegionClick, {capture:true,once:true});
    setTimeout(function(){window.removeEventListener('click',blockRegionClick,true)},0);
  }
  function blockRegionClick(e){e.preventDefault();e.stopPropagation()}
  function onInspectorMove(e) {
    if (!inspecting) return;
    if (shape !== 'point') {
      if (origin) {
        var region = ensureHoverBox();
        Object.assign(region.style,{display:'block',left:Math.min(e.clientX,origin.x)+'px',top:Math.min(e.clientY,origin.y)+'px',width:Math.abs(e.clientX-origin.x)+'px',height:Math.abs(e.clientY-origin.y)+'px'});
        region.firstChild.textContent = shape==='circle'?'圈画':'框选';
      }
      return;
    }
    var target = e.target;
    if (!target || target === hoverBox || (hoverBox && hoverBox.contains(target))) return;
    var box = ensureHoverBox();
    var rect = target.getBoundingClientRect();
    var info = describeElement(target);
    box.style.display = 'block';
    box.style.left = rect.left + 'px';
    box.style.top = rect.top + 'px';
    box.style.width = Math.max(8, rect.width) + 'px';
    box.style.height = Math.max(8, rect.height) + 'px';
    if (box.firstChild && info) {
      box.firstChild.textContent = info.selector + (info.text ? ' · ' + info.text.slice(0, 28) : '');
      box.firstChild.style.top = rect.top < 26 ? '4px' : '-22px';
    }
  }

  function onInspectorClick(e) {
    if (!inspecting) return;
    e.preventDefault();
    e.stopPropagation();
    if (shape !== 'point') return;
    var info = describeElement(e.target);
    setInspecting(false);
    if (info) emit('canvas:element-picked', info);
  }

  function onInspectorKey(e) {
    if (inspecting && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setInspecting(false);
      emit('canvas:inspector-cancelled', {});
    }
  }

  function setInspecting(next) {
    origin = null;
    if (hoverBox) { hoverBox.style.borderRadius='0'; hoverBox.style.display='none'; }
    inspecting = !!next;
    var listen = inspecting ? 'addEventListener' : 'removeEventListener';
    window[listen]('pointerdown',startRegion,true);
    window[listen]('pointerup',endRegion,true);
    if (inspecting) {
      document.documentElement.style.cursor = 'crosshair';
      window.addEventListener('mousemove', onInspectorMove, true);
      window.addEventListener('click', onInspectorClick, true);
      window.addEventListener('keydown', onInspectorKey, true);
    } else {
      document.documentElement.style.cursor = '';
      if (hoverBox) hoverBox.style.display = 'none';
      window.removeEventListener('mousemove', onInspectorMove, true);
      window.removeEventListener('click', onInspectorClick, true);
      window.removeEventListener('keydown', onInspectorKey, true);
    }
  }

  window.addEventListener('message', function (event) {
    var msg = event && event.data;
    if (!msg || msg.source !== 'dk-dsh-canvas-host') return;
    if (msg.type === 'host:toggle-inspector') {
      shape = msg.shape || 'point';
      setInspecting(msg.enabled);
    } else if (msg.type === 'host:hydrate-storage' && msg.storage && typeof msg.storage === 'object') {
      memStore = Object.assign({}, msg.storage);
      if (nativeLS) {
        try {
          var keys = Object.keys(memStore);
          for (var i = 0; i < keys.length; i++) nativeLS.setItem(keys[i], memStore[keys[i]]);
        } catch (_) {}
      }
      if (msg.reload) window.location.reload();
    }
  });

  window.addEventListener('DOMContentLoaded', function () {
    emit('canvas:ready', { title: document.title || '', storageKeys: Object.keys(memStore) });
  });
})();
</script>`
}

/**
 * Transform a React `.jsx` / `.tsx` single-file component into a self-contained HTML document.
 */
function compileReactToHtml(jsxSource, title, bridgeScript) {
  let cleaned = String(jsxSource || '')
  let defaultName = 'App'

  const iconAliases = []
  cleaned = cleaned.replace(
    /^\s*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/gm,
    (_full, clause, pkg) => {
      if (pkg === 'lucide-react') {
        const named = /\{([^}]+)\}/.exec(clause)
        if (named) {
          for (const part of named[1].split(',')) {
            const raw = part.trim()
            if (!raw) continue
            const [orig, alias] = raw.split(/\s+as\s+/).map(s => s.trim())
            iconAliases.push({ orig, local: alias || orig })
          }
        }
      }
      return ''
    }
  )

  const exportFnMatch = /\bexport\s+default\s+function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(cleaned)
  if (exportFnMatch) {
    defaultName = exportFnMatch[1]
    cleaned = cleaned.replace(/\bexport\s+default\s+function\s+/, 'function ')
  } else {
    const exportIdentMatch = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;?/.exec(cleaned)
    if (exportIdentMatch) {
      defaultName = exportIdentMatch[1]
      cleaned = cleaned.replace(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;?/, '')
    }
  }

  const iconShims = iconAliases.map(({ orig, local }) =>
    `const ${local} = function (props) {
      var sz = (props && props.size) || 16;
      return React.createElement('svg', {
        width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        className: props && props.className, 'aria-label': ${JSON.stringify(orig)}
      }, React.createElement('circle', { cx: 12, cy: 12, r: 8 }));
    };`
  ).join('\n')

  const transpiledBody = transpileLiteJsx(cleaned)
  const preamble = `const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useReducer, useContext, createContext, Fragment } = React;\n${iconShims}\n`
  const mountTail = `\nconst __rootEl = document.getElementById('root');\nif (__rootEl && typeof ${defaultName} === 'function') {\n  ReactDOM.createRoot(__rootEl).render(React.createElement(${defaultName}));\n}\n`
  const fullCompiled = JSON.stringify(preamble + transpiledBody + mountTail).replace(/<\//g, '<\\/')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title || 'React Canvas')}</title>
  ${bridgeScript}
  <script>${MINI_REACT_RUNTIME}</script>
  <style>${OFFLINE_UTILITY_CSS}</style>
</head>
<body>
  <div id="root"></div>
  <script>
    (function () {
      try {
        var run = new Function(${fullCompiled});
        run();
      } catch (err) {
        console.error(err);
        var root = document.getElementById('root');
        if (root) {
          root.innerHTML = '<pre style="padding:20px;color:#fb7185;white-space:pre-wrap;font-size:13px;">React 运行时错误：\\n' + String(err && err.message || err) + '</pre>';
        }
      }
    })();
  </script>
</body>
</html>`
}

/**
 * Wrap a standalone SVG or Markdown document into an interactive dark-themed Canvas frame.
 */
function compileSvgOrMarkdownToHtml(source, kind, title, bridgeScript) {
  if (kind === 'svg') {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title || 'SVG Canvas')}</title>
  ${bridgeScript}
  <style>
    :root { color-scheme: dark; }
    html, body { width: 100%; height: 100%; margin: 0; background: #141416; color: #ececf1; display: grid; place-items: center; overflow: auto; padding: 20px; box-sizing: border-box; }
    svg { max-width: 100%; height: auto; }
  </style>
</head>
<body>
  ${source}
</body>
</html>`
  }

  const renderedBody = renderMarkdownHtml(source)
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title || 'Markdown Canvas')}</title>
  ${bridgeScript}
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; padding: 32px clamp(18px, 4vw, 48px) 64px; background: #141416; color: #e4e4e7; font: 15px/1.72 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; max-width: 820px; margin-inline: auto; }
    h1, h2, h3 { color: #f4f4f5; line-height: 1.35; margin-top: 1.4em; }
    h1 { font-size: 24px; border-bottom: 1px solid #27272a; padding-bottom: 10px; }
    h2 { font-size: 19px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #222228; padding: 2px 6px; border-radius: 5px; font-size: 0.9em; }
    pre { background: #1b1b20; border: 1px solid #2c2c34; padding: 14px 16px; border-radius: 10px; overflow-x: auto; }
    pre code { background: none; padding: 0; }
    blockquote { margin: 1em 0; padding-left: 14px; border-left: 3px solid #38bdf8; color: #a1a1aa; }
    ul { padding-left: 22px; }
    li { margin: 6px 0; }
    a { color: #38bdf8; }
    ::selection { background: rgba(56, 189, 248, 0.32); }
  </style>
</head>
<body>
  <article id="md-root">${renderedBody}</article>
  <script>
    (function () {
      document.addEventListener('mouseup', function () {
        var sel = String(window.getSelection ? window.getSelection() : '').trim();
        if (sel.length >= 4 && window.parent && window.parent !== window) {
          window.parent.postMessage({
            source: 'dk-dsh-canvas',
            docId: window.__DSH_CANVAS__ ? window.__DSH_CANVAS__.docId : '',
            type: 'canvas:text-selected',
            payload: { text: sel.slice(0, 600) }
          }, '*');
        }
      });
    })();
  </script>
</body>
</html>`
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Assemble the final iframe-runnable HTML document from any Canvas artifact.
 * @param {object} options
 * @param {string} options.docId
 * @param {string} options.kind - 'html' | 'react' | 'markdown' | 'svg'
 * @param {string} options.title
 * @param {string} options.content
 * @param {Record<string, string>} [options.initialStorage]
 * @param {string} [options.nonce]
 * @returns {string} Complete HTML string ready for iframe `srcdoc` or `Blob`.
 */
export function assembleSandboxHtml({ docId, kind = 'html', title = 'Canvas', content = '', initialStorage = {}, nonce = '' }) {
  const bridge = buildBridgeScript({ docId, initialStorage, nonce })
  if (kind === 'react') {
    return compileReactToHtml(content, title, bridge)
  }
  if (kind === 'svg' || kind === 'markdown') {
    return compileSvgOrMarkdownToHtml(content, kind, title, bridge)
  }
  const raw = String(content || '')
  const headMatch = /<head\b[^>]*>/i.exec(raw)
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length
    return raw.slice(0, idx) + '\n' + bridge + raw.slice(idx)
  }
  const htmlMatch = /<html\b[^>]*>/i.exec(raw)
  if (htmlMatch) {
    const idx = htmlMatch.index + htmlMatch[0].length
    return raw.slice(0, idx) + '\n<head>' + bridge + '</head>' + raw.slice(idx)
  }
  return `<!DOCTYPE html>\n<html><head><meta charset="UTF-8" />${bridge}</head><body>${raw}</body></html>`
}
