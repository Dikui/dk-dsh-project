# dk-dsh-canvas 架构契约 (CONTRACT)

`dk-dsh-canvas` 是面向 DeepSeek Harness (`dsh`) 桌面端与 Web 端的零构建依赖交互画布插件，完整复刻并增强了 Gemini Canvas 的双栏实时协作体验与战略白板 (`Strategy Whiteboard`) 持久化能力。

## 1. 模块分层与职责

1. **Host 端 (`index.js` → `host.js` + `src/store.js` + `src/check-canvas.js` + `src/sandbox-runtime.js`)**
   - 注册 6 个面向 Agent 的原生工具：
     - `canvas_restore`：校验当前版本后恢复源码，不回写关联文件。
     - `canvas_open`：新建、覆盖保存或从本机文件路径 (`filePath` + 可选 `stateJsonPath`) 打开单文件交互应用 (`html` / `react` / `svg` / `markdown`)，自动执行静态质量检查并触发前端右侧画布弹出。
     - `canvas_patch`：对已有 `docId` 执行精确增量搜索替换补丁，生成新版本快照并热刷新画布，保留用户交互状态。
     - `canvas_read_state`：读取画布关联的磁盘 `state.json` 最新业务状态（含用户刚刚在白板上拖拽/编辑的卡片、分支与待办），实现 Agent 对用户手动编辑的实时感知。
     - `canvas_write_state`：在不修改 UI 源码的前提下直接更新 `state.json` 指定键并推送前端热重载。
     - `canvas_list`：列出所有本地画布文档、当前会话活跃画布、版本号与状态键。
   - 注册运行时技能 `canvas-builder` (`skills/canvas-builder.md`)：为模型提供 Quiet 暗色系战略白板规范、单文件自包含约束与双向状态感知工作流。
   - 注册同源 JSON RPC 桥接端点 `POST /api/dk-dsh-canvas/dispatch`。`src/thread.js` 用 Zod 校验会话投影，按文档标记保留最近 30 条画布问答，不提取推理块和工具参数。

2. **沙箱运行时与双向持久化代理 (`src/sandbox-runtime.js`)**
   - 向每个渲染的 `srcdoc` iframe 顶部零侵入注入 `<script data-dsh-canvas-bridge="1">`：
     - **消除 `srcdoc` 沙箱 `localStorage` 丢失与权限报错**：启动时直接从磁盘 `~/.dsh/dk-dsh-canvas/docs/<docId>/state.json` 预水合内存与 `window.localStorage` 代理，原有的 `strategy_whiteboard.html` (`localStorage.getItem('strategy-board-v34')`) 无需修改一行代码即可直接运行。
     - **实时自动落盘**：拦截 `localStorage.setItem / removeItem / clear`，通过 `postMessage` (`canvas:storage-write`) 实时防抖写回宿主机 `state.json`，彻底告别手动导出 JSON 备份。
     - **运行时错误捕获与 DOM 拾取器**：报错、点选与框选结果进入画布内的待发送上下文，不能自动触发请求。
   - **离线优先 React JSX/TSX 与原子样式支持**：内置零依赖 JSX/TSX 轻量转译器 (`transpileLiteJsx`)、Mini React Hooks 运行时与常用 Tailwind 兼容原子样式表，离线或受限网络下依然流畅渲染 `.jsx` / `.tsx`。

3. **Client 端 (`client.js`)**
   - 通过 `window.__ModuleLoader__.load` 动态挂载，零打包构建步骤：
     - **右侧分栏伴随画布 (`ctx.sidebarRightTabs.register` + `sidebar.right.pane.tab`)**：支持边对话边操作白板，`keepMounted: true` 保持画布上下文常驻，支持快捷键 `Cmd+Shift+K` 与顶部胶囊入口。
     - **左侧主视图全屏画布 (`sidebar.panellist` + `main`)**：支持一键切换至宽屏沉浸式战略白板编辑模式。
   - 作品库、新建、历史与 Ask AI 面板共享预览、源码、状态三视图；通过当前绑定的 `session.prompt` 排队发送，历史版本不接收状态写入。

## 2. 磁盘存储结构

默认存储根目录为 `~/.dsh/dk-dsh-canvas`（可通过插件 Host 配置 `root` 覆盖）：

- `index.json`：全局画布索引、会话绑定关系 (`sessions`) 与事件递增游标 (`seq`)
- `docs/<docId>/meta.json`：画布元数据、标题、类型、关联源文件路径与历史版本清单
- `docs/<docId>/current.<ext>`：当前最新源码
- `docs/<docId>/versions/v0001.<ext>`：每次 `canvas_open` / `canvas_patch` / 回滚自动保存的不可变历史快照
- `docs/<docId>/state.json`：与画布 `window.localStorage` 实时双向同步的 JSON 状态字典

## 3. 安全边界

- 所有 `docId` 强制归一化为 `[a-z0-9][a-z0-9_-]{0,63}`，并校验 `resolve(docsDir, docId)` 严格位于存储根目录内，杜绝目录穿越。
- HTTP 桥接端点强制校验 `POST`、`x-dk-dsh-canvas: 1` 自定义头、同源 `Origin` / `Sec-Fetch-Site` 以及桌面端回环地址与 `owner` 权限。
- 画布渲染运行于隔离的 `sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"` `srcdoc` iframe 内，不共享宿主特权上下文。
