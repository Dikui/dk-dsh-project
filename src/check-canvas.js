/**
 * Static Canvas App Checker (Gemini check_web_app equivalent for DSH).
 *
 * Inspects self-contained HTML, React (.jsx / .tsx), and Markdown artifacts
 * before presenting them in Canvas, surfacing broken relative assets, blocked
 * native modal APIs, duplicate element IDs, and missing handler definitions.
 */

const BLOCKED_MODAL_RE = /\bwindow\.(?:alert|confirm|prompt)\s*\(|(?:^|[^\w.$])(?:alert|confirm|prompt)\s*\(/g
const LOCAL_SRC_RE = /\b(?:src|href)\s*=\s*["'](?!(?:https?:|data:|blob:|mailto:|tel:|#|javascript:))([^"']+)["']/gi
const ID_ATTR_RE = /\bid\s*=\s*["']([^"']+)["']/gi
const INLINE_HANDLER_RE = /\bon(?:click|change|input|submit|keydown|keyup|pointerdown)\s*=\s*["']\s*([A-Za-z_$][\w$]*)\s*\(/gi
const MODULE_SCRIPT_RE = /<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>([\s\S]*?)<\/script>/gi

/**
 * Infer Canvas document kind from filename or content.
 * @param {string} filename
 * @param {string} content
 * @returns {'html' | 'react' | 'markdown' | 'svg'}
 */
export function inferCanvasKind(filename = '', content = '') {
  const lower = String(filename || '').trim().toLowerCase()
  if (lower.endsWith('.jsx') || lower.endsWith('.tsx')) return 'react'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown'
  if (lower.endsWith('.svg')) return 'svg'
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  const trimmed = String(content || '').trim()
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html\b/i.test(trimmed)) return 'html'
  if (/^<svg\b/i.test(trimmed)) return 'svg'
  if (/\bexport\s+default\s+function\b/.test(trimmed) || /\bimport\s+React\b/.test(trimmed)) return 'react'
  return 'markdown'
}

/**
 * Audit a Canvas source string and return structured diagnostics.
 * @param {object} input
 * @param {string} input.filename
 * @param {string} input.content
 * @param {string} [input.kind]
 * @param {string} [input.previousContent]
 * @returns {{ ok: boolean, kind: string, errors: Array<{code: string, message: string}>, warnings: Array<{code: string, message: string}> }}
 */
export function auditCanvasArtifact({ filename = 'app.html', content = '', kind, previousContent }) {
  const resolvedKind = kind || inferCanvasKind(filename, content)
  const errors = []
  const warnings = []
  const text = String(content ?? '')

  if (!text.trim()) {
    errors.push({ code: 'EMPTY_CONTENT', message: 'Canvas 内容不能为空。' })
    return { ok: false, kind: resolvedKind, errors, warnings }
  }

  if (resolvedKind === 'html') {
    const strippedScripts = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    const strippedStyles = strippedScripts.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')

    // 1. Check broken relative asset references
    for (const match of strippedStyles.matchAll(LOCAL_SRC_RE)) {
      const target = match[1].trim()
      if (!target || target.startsWith('${') || target.startsWith('{{')) continue
      warnings.push({
        code: 'RELATIVE_ASSET',
        message: `检测到外部相对路径引用 "${target}"；Canvas 单文件模式建议内联 <style>/<script> 或使用完整 HTTPS CDN 地址。`,
      })
    }

    // 2. Duplicate static HTML IDs
    const seenIds = new Map()
    for (const match of strippedStyles.matchAll(ID_ATTR_RE)) {
      const id = match[1].trim()
      if (!id || id.includes('${')) continue
      seenIds.set(id, (seenIds.get(id) ?? 0) + 1)
    }
    for (const [id, count] of seenIds.entries()) {
      if (count > 1) {
        warnings.push({
          code: 'DUPLICATE_ID',
          message: `HTML 中存在重复的 id="${id}"（共 ${count} 处），可能导致 DOM 选择器冲突。`,
        })
      }
    }

    // 3. Inline onclick calling module-scoped function
    const inlineFns = new Set()
    for (const match of strippedStyles.matchAll(INLINE_HANDLER_RE)) {
      inlineFns.add(match[1])
    }
    if (inlineFns.size > 0) {
      for (const modMatch of text.matchAll(MODULE_SCRIPT_RE)) {
        const modBody = modMatch[1]
        for (const fn of inlineFns) {
          const declaredInMod = new RegExp(`\\bfunction\\s+${fn}\\b|\\bconst\\s+${fn}\\s*=`).test(modBody)
          const exposedOnWin = new RegExp(`window\\.${fn}\\s*=`).test(modBody)
          if (declaredInMod && !exposedOnWin) {
            errors.push({
              code: 'MODULE_SCOPED_HANDLER',
              message: `内联事件调用了 "${fn}()"，但该函数定义在 <script type="module"> 内且未挂载到 window.${fn}。`,
            })
          }
        }
      }
    }

    // 4. Native blocking dialogs check
    const scriptsOnly = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n')
    if (BLOCKED_MODAL_RE.test(scriptsOnly)) {
      warnings.push({
        code: 'NATIVE_DIALOG',
        message: '检测到 alert()/confirm()/prompt()，在沙箱 iframe 中可能被拦截，建议改用页内 Modal 或 Toast。',
      })
    }
  } else if (resolvedKind === 'react') {
    if (!/\bexport\s+default\b/.test(text) && !/\bfunction\s+App\s*\(/.test(text)) {
      errors.push({
        code: 'MISSING_DEFAULT_EXPORT',
        message: 'React Canvas 组件需包含 `export default function App()` 或默认导出组件。',
      })
    }
    if (/\b(?:createRoot|ReactDOM\.render)\s*\(/.test(text)) {
      warnings.push({
        code: 'MANUAL_MOUNT',
        message: 'React Canvas 运行时会自动挂载默认导出的组件，无需手动调用 createRoot / ReactDOM.render。',
      })
    }
    for (const match of text.matchAll(/\bimport\s+[^'"]*from\s+['"](\.[^'"]+)['"]/g)) {
      errors.push({
        code: 'LOCAL_IMPORT',
        message: `检测到本地相对模块导入 "${match[1]}"；请将子组件合并进同一单文件中。`,
      })
    }
  }

  // 5. Regression check on iterative patch: detect accidental truncation or placeholder markers
  if (/(?:\/\/|\/\*|<!--)\s*(?:\.\.\.|rest of code|保持不变|省略)/i.test(text)) {
    warnings.push({
      code: 'TRUNCATION_PLACEHOLDER',
      message: '检测到疑似省略占位注释（如 "// ... rest of code"），请确保代码完整无截断。',
    })
  }

  if (typeof previousContent === 'string' && previousContent.length > 400 && text.length < previousContent.length * 0.45) {
    warnings.push({
      code: 'LARGE_SHRINKAGE',
      message: `新版本体积 (${text.length} chars) 相比上一版 (${previousContent.length} chars) 缩减超过 55%，请确认未误删功能模块。`,
    })
  }

  return {
    ok: errors.length === 0,
    kind: resolvedKind,
    errors,
    warnings,
  }
}
