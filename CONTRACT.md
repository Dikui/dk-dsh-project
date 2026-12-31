# dk-dsh-project 架构契约 (CONTRACT)

`dk-dsh-project` 是 DSH 项目管理插件，左侧 Project 入口打开项目工作台。

## 项目数据与调用边界

- 任务可通过 `meta.milestoneId` 指向同项目的一个里程碑，独立于 `parentId` 和 `matterId`。未设置或为 `null` 表示未关联，不按标题推断。仍有任务引用的里程碑不能跨项目移动（含回收站）。概览按未删除任务中的 `done` 占比计算进度，不自动关闭里程碑或验收任务。

- `src/project-runtime.js` 统一处理 `action: project` 和项目工具。工具固定为 agent，桥接请求视为 user，定时器使用 automation；不依赖请求体声明的角色。仅用于可信内部环境，不构成用户鉴权。
- `src/project-store.js` 使用根目录的 `project-store.sqlite`，写入、追踪及请求去重在事务内完成。更新、流转与转化需携带最新 version。决策/变更审批与任务验收必须由人完成。
- 工作台和工具共享任务的 `taskDelete` / `taskRestore` 和里程碑的 `milestoneDelete` / `milestoneRestore`。操作必须匹配记录类型，提供 `id` 和当前 `version`。移入回收站保留原状态，写入 `deletedAt`，恢复时清除；两者均递增版本并记录追踪。默认查询、统计与自动化排除回收站；`includeDeleted: true` 同时返回回收站中的任务和里程碑。归档项目只读。永久删除项目的确认数量和清理范围包含回收站。
- 不级联删除。有未删除的子任务或依赖方时不能删除任务；有未删除的任务引用时不能删除里程碑（`MILESTONE_IN_USE`）。被规则引用的任务或里程碑均不能删除。回收站中的任务保留关联，不阻止删除里程碑；恢复任务前须先恢复已删除的父任务、前置任务和里程碑。恢复时重新校验关联。
- `projectDelete` 仅供工作台人工确认，不向 `project_write` 开放。只允许删除已归档项目，必须提交 `id`、`version`、与当前项目名完全一致的 `confirmTitle` 和项目下的记录数 `expectedRecordCount`（不含项目本身）。存在外部结构化父级、事项或任务依赖引用时拒绝删除。事务内删除项目、所属记录及追踪，清空含已删记录的缓存结果并保留请求键，旧请求重试报 `REQUEST_CONFLICT`。同一删除请求可按 `requestId` 重放 `deletedProjectId`、`deletedRecordCount` 回执。分组目录版本不变。
- 分组是独立的有序目录，不作为项目记录参与统计。`snapshot`、`search` 和 `project_query(kind=project)` 返回 `groups: [{id, title}]` 与 `groupsVersion`。`groupCreate`、`groupRename`、`groupReorder`、`groupDelete` 使用目录版本；移动项目通过 `update` 修改 `record.groupId`，使用项目版本。未分组没有实体 ID。
- `groupDelete` 必须携带确认时的成员集合 `expectedProjectIds`（含归档，空组为 `[]`）。成员或目录变更报 `VERSION_CONFLICT`，必须重新确认。迁移目标为 `targetGroupId`（缺省或空串表示未分组）或 `newGroupTitle`。新建目标、迁移全部成员和删除源组在同一事务内完成，目录版本加一，受影响的项目各加一版。回执的 `movedProjects` 提供迁移项目的 `id`、`groupId`、`version`。
- 单独改分组不修改业务 `updatedAt` 或 `meta.lastEvent`，不重发业务事件或推迟静默提醒。移组记录写入项目追踪，独立记录实际操作时间、原分组和新分组。项目表单对比编辑基线、草稿和最新记录，只提交差异和匹配的项目版本；不能跳过冲突检查覆盖新值。
- `src/project-bot.js` 接收显式提交的消息；`src/project-automation.js` 负责规则执行及失败退避；`src/project-reports.js` 负责统计和会议行动项。报告按服务器本地日历统计。规则与项目绑定，跨项目报告用预览。

## 插件接口

- `host.js` 通过根目录 `on-demand.js` 的 `installOnDemand` 在工具注入作用域内注册唯一的无参入口 `open_project`，把 `project_query`、`project_write`、`project_collect`、`project_report` 四个工具和 `skills/project-assistant.md` 的完整可信操作说明交给公共实现。每个代理按需激活，激活后获得四个业务工具和操作指导，重复激活复用；不支持 `ctx.tools.include` 的环境不注册任何业务工具。`project-assistant` 技能保留原名，改为 `modelInvocable:false`、`userInvocable:true` 的手动入口，正文只提示调用 `open_project`。桥接路由、消息采集、自动化规则、审批、会话投影和后台生命周期保持不变，不因入口而启动后台服务。`src/thread.js` 只投影带项目标记的最近 30 组问答，不提取推理块和工具参数。
- `client.js` 在 `sidebar.panellist` 和 `main` 注册 `project-workspace`。项目请求沿用 `POST /api/dk-dsh-canvas/dispatch` 和 `x-dk-dsh-canvas: 1`，只接受 `action: project`。Fetch 桥校验 JSON 类型和 Origin，WebServer 桥校验请求来源、桌面代理回环地址及调用者权限。
- 数据根目录优先使用 Host 配置 `root`，否则使用绝对路径 `$DSH_HOME`（缺省为 `~/.dsh`）下的 `dk-dsh-canvas`。旧目录名仅为兼容已有项目库，插件不再读写旧画布文件。
