# dk-dsh-canvas

在 DeepSeek Harness 中新建、预览和修改单文件应用。开发时先运行 `npm ci --ignore-scripts`，再运行 `npm run check`。

- **新建**：选择 HTML、React、Markdown、SVG、战略白板；也可以导入独立副本，或按路径关联原件。选择「用 AI 创建」先生成空白 HTML，再输入需求发送。
- **作品库**：搜索标题或文件名，点击切换。源码和 JSON 草稿需手动保存；白板交互自动保存。
- **✦ AI**：复用当前 DSH 会话，点击发送或按 Cmd/Ctrl + Enter，消息也出现在主对话。面板按作品过滤当前会话最近 30 条 Canvas 请求。没有绑定会话时从会话右栏打开画布。
- **历史**：查看只读版本，比较与最新源码的差异片段。恢复保留现有交互数据，不覆盖外部原件。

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
5. **局部修改**：预览工具栏支持点选、矩形框选和椭圆圈画。区域通过坐标和采样元素描述，不上传截图。选区或报错只作为上下文，填写要求并发送后才请求 AI。

## 内置 Agent 工具与技能

| 名称 | 类型 | 用途 |
| --- | --- | --- |
| `canvas_open` | Tool | 新建、覆盖或从本机 `filePath`（+ 可选 `stateJsonPath` 备份）加载交互画布并自动展开右侧面板 |
| `canvas_patch` | Tool | 对已有画布执行精确字符串增量替换并生成新版本，不丢失用户 `state.json` 状态 |
| `canvas_read_state` | Tool | 读取用户在画布上实时交互落盘的最新 JSON 状态（可选连同当前源码一并读取） |
| `canvas_write_state` | Tool | 直接更新画布持久化 JSON 状态并通知前端实时热重载 |
| `canvas_list` | Tool | 列出本地全部画布文档、当前会话活跃画布、版本号与状态键 |
| `canvas_restore` | Tool | 按当前版本号校验后恢复历史源码 |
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
