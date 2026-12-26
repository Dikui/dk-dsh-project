# dk-dsh-project 架构契约 (CONTRACT)

`dk-dsh-project` 是一个集成 Canvas 的 DSH 项目管理插件。左侧工作台与右侧画布沿用原 Host 端点及数据根目录。

## 项目数据与调用边界

- `src/project-runtime.js` 统一处理 `action: project` 和项目工具。工具固定为 agent，桥接请求视为 user，定时器使用 automation；不依赖请求体声明的角色。仅用于可信内部环境，不构成用户鉴权。
- `src/project-store.js` 使用根目录的 `project-store.sqlite`，写入、追踪及请求去重在事务内完成。更新、流转与转化需携带最新 version。决策/变更审批与任务验收必须由人完成。旧画布数据仍由 `src/store.js` 管理。
- 分组是独立的有序目录，不作为项目记录参与统计。`snapshot`、`search` 和 `project_query(kind=project)` 返回 `groups: [{id, title}]` 与 `groupsVersion`。`groupCreate`、`groupRename`、`groupReorder`、`groupDelete` 使用目录版本；移动项目通过 `update` 修改 `record.groupId`，使用项目版本。未分组没有实体 ID。
- `groupDelete` 必须携带确认时的成员集合 `expectedProjectIds`（含归档，空组为 `[]`）。成员或目录变更报 `VERSION_CONFLICT`，必须重新确认。迁移目标为 `targetGroupId`（缺省或空串表示未分组）或 `newGroupTitle`。新建目标、迁移全部成员和删除源组在同一事务内完成，目录版本加一，受影响的项目各加一版。回执的 `movedProjects` 提供迁移项目的 `id`、`groupId`、`version`。
- 单独改分组不修改业务 `updatedAt` 或 `meta.lastEvent`，不重发业务事件或推迟静默提醒。移组记录写入项目追踪，独立记录实际操作时间、原分组和新分组。项目表单对比编辑基线、草稿和最新记录，只提交差异和匹配的项目版本；不能跳过冲突检查覆盖新值。
- `src/project-bot.js` 接收显式提交的消息；`src/project-automation.js` 负责规则执行及失败退避；`src/project-reports.js` 负责统计和会议行动项。报告按服务器本地日历统计。规则与项目绑定，跨项目报告用预览。

- `project_panorama({ projectId, lang? })` 与工作台 `action: project`、`op: panorama` 共用 `src/project-panorama.js`，返回 `docId`、`title`、`version`、`capturedAt`、`audit`。单次只读快照按项目过滤，仅嵌入显示字段。`src/panorama-view.js` 输出离线 HTML，布局按快照标识与列数隔离。作品元数据 `panoramaProjectId` 供项目画布列表识别，生成不修改项目或手动关联。若同 ID 的作品不属于该项目或已绑定外部文件，拒绝覆盖。

## 1. 模块分层与职责

1. **Host 端 (`index.js` → `host.js` + `src/store.js` + `src/check-canvas.js` + `src/sandbox-runtime.js`)**
   - 除项目技能与五个项目工具外，保留 6 个画布工具：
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
     - **左侧唯一入口 Project (`sidebar.panellist` + `main`)**：中英文均打开项目工作台，画布从工作台顶部进入，保留旧画布主视图路由。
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
