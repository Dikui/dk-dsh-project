# dk-dsh-canvas

在 **DeepSeek Harness (`dsh`)** 中完整复刻并增强 Gemini **Canvas** 交互画布能力——支持右侧分栏边聊边改、左侧全屏沉浸式白板、**战略白板 (`Strategy Whiteboard`) 零改造自动落盘 (`state.json`)**、**人机双向实时状态感知**、**增量热补丁 (`canvas_patch`)**、**历史版本一键回滚**、**DOM 点选局部微调** 与 **运行时报错一键自动修复**。

## 核心特性

1. **双模式原生挂载（右侧分栏 + 全屏主面板）**
   - **右侧分栏伴随画布**（快捷键 `Cmd/Ctrl + Shift + K`）：与 DSH 聊天窗口并排展开，Agent 调用 `canvas_open` 或 `canvas_patch` 时自动在右侧弹出并热刷新。
   - **左侧栏全屏工作台**：点击左侧导航栏 `Canvas 画布中心` 即可进入大屏模式，适合深度梳理战略白板与多分支架构下钻图。
2. **战略白板 100% 兼容与零丢失自动落盘**
   - 沙箱内置零侵入 `localStorage` 双向代理桥：原有的 `strategy_whiteboard.html` 无需改动一行代码，你在白板上拖拽、新建、编辑任何卡片或切换项目分支，都会实时防抖同步至本机 `~/.dsh/dk-dsh-canvas/docs/<docId>/state.json`，彻底告别沙箱刷新丢失或手动导出备份 JSON。
3. **真正的人机双向状态协同**
   - 你在画布上手动改完卡片后，直接对 Agent 说“帮我把刚才在白板上新增的长沙调研分支拆成 3 个里程碑”，Agent 可通过 `canvas_read_state` 立即读到你最新的盘面 JSON，并可用 `canvas_write_state` 秒级写回业务数据或用 `canvas_patch` 增量升级交互 UI。
4. **多格式单文件离线运行 + 静态质量门禁**
   - 原生支持 `.html`、`.jsx` / `.tsx`（内置离线 JSX 转译器、Mini React Hooks 运行时与常用原子样式）、`.svg`、`.md`。
   - 每次写入自动运行 `src/check-canvas.js` 静态自检（拦截失效相对路径引用、未闭合脚本标签、`type="module"` 作用域丢失的内联事件与重复 DOM ID）。
5. **点选元素微调 & 运行时报错自愈**
   - 开启顶栏 **「点选追问」** 后点击画布任意卡片或按钮，一键将精准 CSS 选择器与上下文填入 DSH 输入框进行局部精修。
   - 画布内任何 JS 运行时异常自动浮出顶部横幅，点击 **「一键发给 Agent 修复」** 即可把错误堆栈送入当前对话闭环修复。

## 内置 Agent 工具与技能

| 名称 | 类型 | 用途 |
| --- | --- | --- |
| `canvas_open` | Tool | 新建、覆盖或从本机 `filePath`（+ 可选 `stateJsonPath` 备份）加载交互画布并自动展开右侧面板 |
| `canvas_patch` | Tool | 对已有画布执行精确字符串增量替换并生成新版本，不丢失用户 `state.json` 状态 |
| `canvas_read_state` | Tool | 读取用户在画布上实时交互落盘的最新 JSON 状态（可选连同当前源码一并读取） |
| `canvas_write_state` | Tool | 直接更新画布持久化 JSON 状态并通知前端实时热重载 |
| `canvas_list` | Tool | 列出本地全部画布文档、当前会话活跃画布、版本号与状态键 |
| `canvas-builder` | Skill | 指导模型遵循 Quiet 暗色系战略白板美学、胶囊模块卡片规范与人机双向状态协同流 |

## 安装到 DeepSeek Harness

### 方式一：通过 `dk-dsh-installer` 注册本地 Git 仓库（推荐，支持一键重装同步）
本目录已初始化为标准 Git 仓库并提交全量文件：
1. 打开 DSH 左侧栏的 **Plugin Installer (`dk-dsh-installer`)**。
2. 在本地 Git 插件源中添加克隆后的仓库绝对路径，例如 `/path/to/dk-dsh-canvas`。
3. 点击安装并启用插件。

### 方式二：DSH 原生离线包 / 目录直装
1. 打开 DSH **设置 → 插件 (Plugins) → 添加插件 (Add plugin)**。
2. 选择本地仓库根目录，或选择打包生成的 `.tgz` 包。

## 快速导入你现有的战略白板

插件启用后，将示例路径替换为本机的实际绝对路径，再在 DSH 对话框里对 Agent 说：

```text
用 canvas_open 把 /path/to/board.html 打开到右侧画布（docId 设为 strategy-whiteboard），并把 /path/to/backup.json 作为初始状态导入。
```

也可以在右侧 Canvas 面板顶栏点击 **「打开本地文件」**，填写白板文件的绝对路径和可选的 JSON 备份路径。确认后，插件会自动将状态保存到 `state.json`。

## 本地校验与测试

```bash
npm run check
```
