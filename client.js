/* dk-dsh-project · client half (native dynamic client bundle, zero build step)
 *
 * Mounts into:
 * Main panel `project-workspace` (sidebar.panellist entry "Project"): multi-project workbench
 *    with project space, task board, contacts, personal todo inbox, confirmations, follow-up rules,
 *    logs / meetings / reports, assets and custom modules.
 *
 * All project data goes through the existing same-origin bridge:
 *   POST /api/dk-dsh-canvas/dispatch  { action: 'project', input: { op, ... } }
 * No mock data, no demo store: the workbench renders exactly what the host returns.
 */
(function () {
  'use strict'

  var MODULE_ID = 'dk-dsh-project'
  var BRIDGE_URL = '/api/dk-dsh-canvas/dispatch'
  var PANEL_ID = 'project-workspace'

  // Project kinds, in the order the workbench presents them.
  var KINDS = ['project', 'contact', 'milestone', 'matter', 'task', 'activity', 'requirement', 'issue', 'risk', 'decision', 'change', 'asset', 'inbox', 'followup', 'rule', 'log', 'meeting', 'report', 'delivery']
  // Kinds that belong to a project (need a projectId); project / contact / inbox stand alone.
  var PROJECT_BOUND = ['milestone', 'matter', 'task', 'activity', 'requirement', 'issue', 'risk', 'decision', 'change', 'asset', 'followup', 'rule', 'log', 'meeting', 'report', 'delivery']
  // Kinds that open as horizontal swim-lanes.
  var LANE_KINDS = ['task', 'matter', 'delivery']
  // Kinds grouped into the per-project "more" space.
  var MORE_KINDS = ['matter', 'activity', 'requirement', 'issue', 'risk', 'decision', 'change', 'asset', 'delivery', 'milestone']
  var STATUSES = {
    task: ['todo', 'doing', 'review', 'done'],
    milestone: ['open', 'closed'],
    decision: ['pending', 'approved', 'rejected'],
    change: ['pending', 'approved', 'rejected'],
    project: ['active', 'archived'],
    rule: ['active', 'paused'],
    followup: ['open', 'waiting', 'escalated', 'closed']
  }
  // Kinds that can be created globally and their initial status.
  var DEFAULT_STATUS = {
    project: 'active', task: 'todo', decision: 'pending', change: 'pending', rule: 'active', followup: 'open',
    inbox: 'open', contact: 'open', milestone: 'open', matter: 'open', activity: 'open', requirement: 'open',
    issue: 'open', risk: 'open', asset: 'open', log: 'open', meeting: 'open', report: 'open', delivery: 'open'
  }
  // The workbench navigation: key, title key, kinds it lists.
  var NAV = [
    { key: 'dashboard', kinds: [] },
    { key: 'projects', kinds: ['project'] },
    { key: 'tasks', kinds: ['task', 'matter', 'delivery', 'milestone'] },
    { key: 'inbox', kinds: ['inbox'] },
    { key: 'confirm', kinds: ['decision', 'change'] },
    { key: 'people', kinds: ['contact'] },
    { key: 'followup', kinds: ['followup'] },
    { key: 'rules', kinds: ['rule'] },
    { key: 'reports', kinds: ['log', 'meeting', 'report'] },
    { key: 'custom', kinds: ['requirement', 'issue', 'risk', 'activity', 'asset'] }
  ]

  var MESSAGES = {
    zh: {
      'panel.label': 'Project',

      'nav.workspace': '工作空间',
      'nav.collab': '协作管理',
      'nav.dashboard': '工作台',
      'nav.projects': '项目',
      'nav.tasks': '任务',
      'nav.inbox': '个人收集箱',
      'nav.confirm': '待确认',
      'nav.people': '联系人',
      'nav.followup': '跟进',
      'nav.rules': '自动化规则',
      'nav.reports': '日志 / 会议 / 报告',
      'nav.custom': '自定义模块',
      'nav.label': 'Project',
      'ws.title': '我的工作台',
      'ws.subtitle': '{date} · 全部项目',
      'ws.newProject': '新建项目',
      'ws.search': '搜索',
      'ws.searchPlaceholder': '搜索记录标题、详情、编号…',
      'ws.searchEmpty': '没有匹配的记录',
      'ws.metrics.activeProjects': '进行中项目',
      'ws.metrics.todo': '我的待办',
      'ws.metrics.confirm': '待确认',
      'ws.metrics.followup': '跟进中',
      'ws.progress': '项目进展',
      'ws.todo': '我的待办',
      'ws.brief': '待确认与跟进',
      'ws.brief.text': '有 {pending} 项变更等你确认，{followup} 条跟进尚未结束。',
      'ws.brief.more': '最近要跟进的是「{title}」。',
      'ws.brief.none': '暂时没有需要你确认或跟进的事项。',
      'ws.activity': '最新动态',
      'ws.allProjects': '全部项目',
      'ws.viewAll': '查看全部',
      'ws.more': '更多',
      'ws.stale': '数据加载失败：{error}',
      'ws.reload': '重试',
      'ws.loading': '正在加载项目数据…',
      'ws.emptyTitle': '还没有项目',
      'ws.emptyDesc': '创建第一个项目，把事项、任务、联系人、跟进规则和报告都组织到这里。',
      'ws.create': '＋ 新建项目',
      'ws.live': '实时数据 · 与 DSH 主对话共享',
      'projects.summary': '{active} 个进行中 · {archived} 个已归档 · {groups} 个分组',
      'group.projectGroup': '分组',
      'group.reselect': '所选分组已删除，请重新选择分组后保存。',
      'group.missing': '已删除，请重新选择',
      'group.ungrouped': '未分组',
      'group.new': '新建分组',
      'group.rename': '重命名',
      'group.renameTitle': '重命名分组',
      'group.delete': '删除分组',
      'group.deleteTitle': '删除分组',
      'group.deleteConfirm': '「{title}」共 {count} 个项目：进行中 {active} 个，已归档 {archived} 个。删除分组后，所有项目将移至下方所选位置，归档状态不变。',
      'group.destination': '项目迁移至',
      'group.titlePlaceholder': '分组名称',
      'group.nameRequired': '请填写分组名称',
      'merge.conflictTitle': '该项目已在别处更新，以下字段存在冲突，请逐项选择：',
      'merge.base': '原值',
      'merge.mine': '我的',
      'merge.theirs': '对方',
      'merge.keepMine': '保留我的',
      'merge.useTheirs': '采用对方',
      'merge.reenter': '重新填写',
      'merge.reenterHint': '已恢复原值，可重新填写。保存时将使用表单中的值。',
      'merge.saveAgain': '已选择冲突处理方式，尚未保存。请检查后再次点击“保存”。',
      'merge.conflictNotice': '该项目已在别处更新，草稿已保留；请处理冲突后再保存。',
      'merge.changedAgain': '该项目在你处理期间又更新了，已显示最新内容，请重新确认。',
      'merge.retryLimit': '该项目在保存期间多次更新，草稿已保留，请确认最新内容后再保存。',
      'group.nameTaken': '分组名称已被使用或保留，请换一个名称。',
      'group.created': '分组已创建',
      'group.renamed': '分组已重命名',
      'group.deleted': '分组已删除，项目已保留',
      'group.reordered': '分组顺序已更新',
      'group.moved': '项目已移动',
      'group.archived': '项目已归档，可在「已归档项目」中恢复或永久删除',
      'project.delete': '永久删除',
      'project.deleteTitle': '永久删除项目',
      'project.deleteWarning': '将删除此项目、项目下的全部 {count} 条记录（包括回收站中的任务和里程碑、报告、自动化规则等）及操作历史。联系人和分组会保留。此操作无法撤销。',
      'project.confirmTitle': '输入完整项目名称以确认删除',
      'project.deleting': '正在删除…',
      'project.deleted': '项目已永久删除',
      'project.deleteStale': '项目已变化或不存在。请关闭窗口，核对最新信息后再操作。',
      'group.restored': '项目已恢复',
      'group.archive': '归档',
      'group.restore': '恢复',
      'group.dragSort': '拖动调整分组顺序',
      'group.dragProject': '拖动到其他分组',
      'group.moveUp': '上移分组',
      'group.moveDown': '下移分组',
      'group.manage': '管理分组',
      'group.directory': '项目目录',
      'group.activeCount': '{count} 进行中',
      'group.archivedCount': '{count} 已归档',
      'group.collapse': '折叠分组',
      'group.expand': '展开分组',
      'group.archivedTitle': '已归档项目',
      'group.archivedSummary': '归档项目保留原归属，可移动、恢复或永久删除。',
      'group.archiveCollapse': '折叠已归档项目',
      'group.archiveExpand': '展开已归档项目',
      'group.searchArchived': '搜索归档项目',
      'group.filterOrigin': '按原分组筛选',
      'group.allGroups': '全部原分组',
      'group.originGroup': '原归属：{group}',
      'group.archivedNoMatch': '没有符合条件的归档项目。',
      'group.newIn': '在此分组新建项目',
      'group.projectsEmpty': '这个分组还没有项目，可新建项目或把已有项目拖到这里。',
      'group.noUngrouped': '暂无未分组项目，可将项目拖到这里移出分组。',
      'group.emptyDesc': '项目可以不分组，也可以按分组整理；分组只影响项目列表和导航，不会限制项目功能。',
      'group.conflict': '分组已在别处更新，已刷新为最新内容。',
      'group.staleDialog': '分组已在别处更新。请关闭此弹窗，重新打开后再试。',
      'kind.project': '项目',
      'kind.contact': '联系人',
      'kind.milestone': '里程碑',
      'kind.matter': '事项',
      'kind.task': '任务',
      'kind.activity': '活动',
      'kind.requirement': '需求',
      'kind.issue': '问题',
      'kind.risk': '风险',
      'kind.decision': '决策',
      'kind.change': '变更',
      'kind.asset': '资产',
      'kind.inbox': '个人待办',
      'kind.followup': '跟进',
      'kind.rule': '规则',
      'kind.log': '日志',
      'kind.meeting': '会议',
      'kind.report': '报告',
      'kind.delivery': '交付',
      'status.todo': '待办',
      'status.doing': '进行中',
      'status.review': '评审中',
      'status.done': '已完成',
      'status.open': '进行中',
      'status.closed': '已关闭',
      'status.active': '进行中',
      'status.archived': '已归档',
      'status.paused': '已暂停',
      'status.pending': '待确认',
      'status.approved': '已通过',
      'status.rejected': '已驳回',
      'status.waiting': '等待',
      'status.escalated': '已升级',
      'status.stale': '陈旧',
      'project.kind': '项目类型',
      'project.kind.delivery': '交付',
      'project.kind.internal': '内部',
      'project.kind.research': '调研',
      'project.kind.marketing': '市场',
      'project.kind.custom': '自定义',
      'project.kindLabel': '项目类型',
      'project.code': '编号',
      'project.location': '地点',
      'project.goal': '项目目标',
      'project.phase': '当前阶段',
      'project.note': '简介',
      'space.tabs': '项目空间',
      'space.overview': '概览',
      'space.tasks': '任务',
      'space.people': '联系人',
      'space.followup': '跟进',
      'space.logs': '日志与报告',
      'space.rules': '规则',
      'space.more': '更多',
      'space.unknown': '这个项目还不存在或已被删除。',
      'space.back': '← 全部项目',
      'space.members': '成员',
      'space.schedule': '计划',
      'orbit.title': '里程碑与任务',
      'orbit.hint': '内环选里程碑，外环选任务',
      'orbit.loose': '未关联里程碑',
      'orbit.empty': '暂无任务',
      'orbit.start': '新建里程碑后，可以在任务编辑页关联它。',
      'orbit.noOptions': '本项目暂无里程碑，可在项目概览中新建。',
      'orbit.cleared': '已切换项目，原里程碑已清除。如需关联，请重新选择。',
      'orbit.keys': '方向键切换扇区，回车选择。也可以直接从列表选择。',
      'orbit.listHint': '扇区较小时，可在列表中选择里程碑和任务。',
      'orbit.link': '关联里程碑',
      'orbit.completed': '任务已完成',
      'orbit.details': '查看详情',
      'orbit.count': '已完成 {done}/{total} 项任务',
      'orbit.active': '进行中 / 评审中',
      'space.owner': '负责人',
      'space.parentProject': '上级项目',
      'space.switchProject': '切换项目',
      'field.title': '标题',
      'field.detail': '详情',
      'field.status': '状态',
      'field.owner': '负责人',
      'field.project': '所属项目',
      'field.due': '截止',
      'field.kind': '类型',
      'field.parent': '上级记录',
      'field.depends': '依赖',
      'field.members': '成员',
      'field.priority': '优先级',
      'field.tags': '标签',
      'field.matter': '关联事项',
      'field.dates': '起止日期',
      'field.start': '开始',
      'field.end': '结束',
      'field.email': '邮箱',
      'field.phone': '电话',
      'field.company': '单位',
      'field.role': '角色',
      'field.link': '链接',
      'form.new': '新建{kind}',
      'form.edit': '编辑{kind}',
      'form.save': '保存',
      'form.cancel': '取消',
      'form.saving': '保存中…',
      'form.none': '无',
      'form.optional': '可选',
      'form.titleRequired': '请填写标题。',
      'form.searchOwner': '搜索联系人…',
      'form.noOwner': '未指定',
      'tag.priority': '优先级',
      'tag.priorityP0': 'P0 · 紧急',
      'tag.priorityP1': 'P1 · 高',
      'tag.priorityP2': 'P2 · 中',
      'tag.priorityP3': 'P3 · 低',
      'tags.placeholder': '用逗号分隔，如：交付, 客户',
      'member.add': '添加成员',
      'member.placeholder': '选择联系人加入',
      'depends.placeholder': '选择前置任务（可多选）',
      'parent.placeholder': '选择上级任务',
      'title.placeholder': '一句话说清楚要做什么',
      'detail.placeholder': '补充背景、验收标准或上下文',
      'confirm.title': '待我确认',
      'confirm.sub': '决策与变更由你确认后生效',
      'confirm.risk': '确认后将生效，并记入项目动态。',
      'confirm.approve': '通过',
      'confirm.reject': '驳回',
      'confirm.number': '编号',
      'confirm.pending': '等待你的决定',
      'confirm.empty': '没有待确认的决策或变更',
      'confirm.done': '已处理',
      'confirm.note': '备注',
      'confirm.notePlaceholder': '可选：说明通过或驳回的理由',
      'inbox.title': '个人待办收集箱',
      'inbox.sub': '先记下来，再决定归到哪个项目',
      'inbox.empty': '收集箱是空的，写下第一条待办吧',
      'inbox.placeholder': '快速记一条待办…',
      'inbox.add': '添加',
      'inbox.convert': '转为任务',
      'inbox.convertTo': '归属项目',
      'inbox.convertSubmit': '转入项目',
      'inbox.converted': '已转为任务',
      'inbox.done': '标记完成',
      'inbox.reopen': '重新打开',
      'inbox.needProject': '请先选择项目',
      'people.title': '联系人',
      'people.sub': '项目成员与负责人',
      'people.empty': '还没有联系人',
      'people.projects': '参与项目',
      'people.kindOwner': '负责人',
      'people.kindMember': '成员',
      'people.kindContact': '联系人',
      'people.count': '{n} 个联系人',
      'people.unassigned': '未分配项目',
      'followup.title': '跟进',
      'followup.sub': '谁在跟、等到什么时候、下一步做什么',
      'followup.automation': '自动化规则',
      'followup.next': '下一步',
      'followup.waitUntil': '等待至',
      'followup.source': '关联记录',
      'followup.empty': '暂无跟进项',
      'followup.status': '跟进状态',
      'followup.close': '结束跟进',
      'followup.wait': '进入等待',
      'followup.open': '重新开启',
      'rules.title': '自动化规则',
      'rules.sub': '按触发条件提醒、升级、生成跟进或报告',
      'rules.empty': '还没有规则',
      'rules.trigger': '触发',
      'rules.action': '动作',
      'rules.kindLabel': '触发',
      'rules.enabled': '启用',
      'rules.paused': '已暂停',
      'rules.active': '生效中',
      'rules.pause': '暂停',
      'rules.resume': '启用',
      'rules.lastRun': '最近执行',
      'rules.logs': '执行记录',
      'rules.label': '规则标题',
      'rules.noLogs': '还没有执行记录',
      'rules.triggerLabel': '触发条件',
      'rules.actionLabel': '执行动作',
      'trigger.schedule': '定时',
      'trigger.periodic': '周期',
      'trigger.silent': '静默',
      'trigger.event': '事件',
      'trigger.promise': '承诺',
      'trigger.timeout': '超时',
      'action.notify': '提醒',
      'action.escalate': '升级',
      'action.create-followup': '创建跟进',
      'action.report': '生成报告',
      'action.transition': '变更状态',
      'trigger.at': '触发时间',
      'trigger.every': '间隔（分钟）',
      'trigger.quiet': '静默（分钟）',
      'trigger.eventName': '事件名',
      'trigger.dueAt': '截止时间',
      'trigger.onStatus': '状态变为',
      'action.to': '通知对象（联系人）',
      'action.targetRole': '目标角色',
      'action.target': '目标记录',
      'action.title': '动作标题',
      'action.body': '动作内容',
      'action.kind': '创建类型',
      'rule.needTrigger': '请填写触发条件',
      'rule.needAction': '请填写执行动作',
      'rule.created': '规则已创建',
      'log.title': '日志 / 会议 / 报告',
      'log.log': '日志',
      'log.meeting': '会议',
      'log.report': '报告',
      'log.empty': '暂无日志、会议或报告',
      'log.meetingAttendees': '参会人',
      'log.actionItems': '行动项',
      'log.actionTitle': '行动项标题',
      'log.actionOwner': '负责人',
      'log.actionDue': '截止日期',
      'log.actionAdd': '添加行动项',
      'log.actionRemove': '移除',
      'log.extract': '确认生成任务',
      'log.extractResult': '已生成 {n} 个任务',
      'log.none': '未发现行动项',
      'log.newLog': '写日志',
      'log.newMeeting': '记会议',
      'log.newReport': '生成报告',
      'log.reportType': '报告类型',
      'log.reportDay': '日报',
      'log.reportWeek': '周报',
      'log.reportMonth': '月报',
      'log.reportCreate': '生成',
      'log.reportGenerated': '报告已生成',
      'log.duplicate': '（已存在同周期报告，已更新）',
      'log.section': '分节',
      'log.summary': '摘要',
      'log.period': '周期',
      'log.reportHint': '选择单个项目会保存一份新报告。全部项目仅预览。',
      'log.prepare': '行动项待确认',
      'log.prepared': '已生成 {n} 项待确认',
      'log.actionKey': '行动项',
      'log.actionStatus': '状态',
      'log.actionDisposition': '处理',
      'log.created': '已生成任务',
      'log.duplicateTask': '重复',
      'log.notConfirmed': '未确认',
      'log.invalid': '无效',
      'log.confirmAll': '全部确认生成',
      'log.search': '搜索标题或内容…',
      'log.filter.all': '全部',
      'record.links': '关联记录',
      'custom.title': '自定义模块',
      'custom.sub': '需求、问题、风险、活动与资产集中在这里',
      'custom.empty': '暂无记录',
      'custom.new': '新建{kind}',
      'asset.title': '资产',
      'asset.link': '资产链接',
      'task.board': '看板',
      'task.list': '列表',
      'task.subtasks': '子任务',
      'task.subProgress': '子任务已完成 {done}/{total}',
      'task.subAdd': '添加子任务',
      'task.subPlaceholder': '子任务标题',
      'task.parent': '上级任务',
      'task.depends': '前置依赖',
      'task.blocked': '等待前置',
      'task.dueSoon': '即将到期',
      'task.overdue': '已超期',
      'task.today': '今天',
      'task.new': '新建任务',
      'task.filter.all': '全部',
      'task.filter.mine': '我负责的',
      'task.filter.owner': '负责人',
      'task.ownerAll': '全部负责人',
      'task.col': '列',
      'task.emptyCol': '暂无任务',
      'task.drag': '点击查看详情，拖到其他列可更改状态',
      'task.open': '查看详情',
      'task.matterClosed': '关联事项已关闭',
      'task.parentDone': '请先重新打开父任务',
      'task.subtasksPending': '子任务尚未全部完成',
      'task.drop': '松开移至「{status}」',
      'task.changeStatus': '变更「{title}」的状态',
      'task.move': '移动',
      'task.more': '更多操作 · {title}',
      'milestone.delete': '删除里程碑',
      'milestone.confirm': '里程碑将从概览和列表中移除，不会删除任务。你可以在「任务 → 回收站」恢复里程碑。',
      'milestone.inUse': '请先解除以下任务或规则与里程碑的关联：',
      'milestone.changedLinks': '里程碑的关联已变化。请刷新后重新核对。',
      'milestone.restoreFirst': '请先恢复里程碑「{title}」',
      'milestone.deleted': '里程碑已移入回收站',
      'milestone.restored': '里程碑已恢复',
      'milestone.stale': '里程碑已变更或不存在。请关闭窗口，核对后再操作。',
      'task.delete': '删除任务',
      'task.confirm': '任务将从看板和统计中移除。你可以在「任务 → 回收站」恢复到原状态。',
      'task.moveToTrash': '移入回收站',
      'task.deleted': '任务已移入回收站',
      'task.trash': '回收站',
      'task.trashTitle': '任务与里程碑回收站',
      'task.emptyTrash': '回收站为空',
      'task.deletedAt': '删除于 {date}',
      'task.restored': '任务已恢复',
      'task.archived': '请先恢复已归档的项目',
      'task.stale': '任务已变更或不存在。请关闭窗口，核对后再操作。',
      'task.sub': '子任务',
      'task.subs': '{n} 个子任务',
      'task.blockedReason': '依赖项尚未完成',
      'common.confirm': '确定',
      'common.delete': '删除',
      'common.edit': '编辑',
      'common.close': '关闭',
      'common.save': '保存',
      'common.cancel': '取消',
      'common.remove': '移除',
      'common.back': '返回',
      'common.loading': '加载中…',
      'common.error': '操作失败：{error}',
      'common.saved': '已保存',
      'common.created': '已创建',
      'common.deleted': '已删除',
      'common.unknown': '未知',
      'common.none': '暂无',
      'common.noneTitle': '无标题',
      'common.version': '版本',
      'common.conflict': '这条记录已在别处更新，已刷新为最新内容。',
      'common.refresh': '刷新',
      'common.since': '更新于 {time}',
      'common.createdAt': '创建于 {time}',
      'error.load': '加载项目数据失败',
      'error.notFound': '记录不存在',
      'error.emptyUpdate': '没有可更新的字段',
      'status.change': '变更为',
      'toast.copied': '已复制',
      'toast.archived': '项目已归档',
      'toast.working': '正在同步…'
    },
    en: {
      'panel.label': 'Project',

      'nav.workspace': 'Workspace',
      'nav.collab': 'Collaboration',
      'nav.dashboard': 'Dashboard',
      'nav.projects': 'Projects',
      'nav.tasks': 'Tasks',
      'nav.inbox': 'Inbox',
      'nav.confirm': 'Confirmations',
      'nav.people': 'Contacts',
      'nav.followup': 'Follow-ups',
      'nav.rules': 'Automation rules',
      'nav.reports': 'Logs / Meetings / Reports',
      'nav.custom': 'Modules',
      'nav.label': 'Project',
      'ws.title': 'My Workspace',
      'ws.subtitle': '{date} · All projects',
      'ws.newProject': 'New project',
      'ws.search': 'Search',
      'ws.searchPlaceholder': 'Search titles, details, ids…',
      'ws.searchEmpty': 'No matching records',
      'ws.metrics.activeProjects': 'Active projects',
      'ws.metrics.todo': 'My todos',
      'ws.metrics.confirm': 'Pending confirmation',
      'ws.metrics.followup': 'Following up',
      'ws.progress': 'Project progress',
      'ws.todo': 'My todos',
      'ws.brief': 'Confirmations & follow-ups',
      'ws.brief.text': '{pending} changes await your confirmation, {followup} follow-ups are still open.',
      'ws.brief.more': 'The nearest follow-up is “{title}”.',
      'ws.brief.none': 'Nothing needs your confirmation or follow-up right now.',
      'ws.activity': 'Recent activity',
      'ws.allProjects': 'All projects',
      'ws.viewAll': 'View all',
      'ws.more': 'More',
      'ws.stale': 'Failed to load data: {error}',
      'ws.reload': 'Retry',
      'ws.loading': 'Loading project data…',
      'ws.emptyTitle': 'No projects yet',
      'ws.emptyDesc': 'Create your first project and organise its tasks, contacts, follow-up rules and reports here.',
      'ws.create': '＋ New project',
      'ws.live': 'Live data · shared with the main DSH chat',
      'projects.summary': '{active} active · {archived} archived · {groups} groups',
      'group.projectGroup': 'Group',
      'group.reselect': 'The selected group was deleted. Choose another group before saving.',
      'group.missing': 'Deleted — choose another group',
      'group.ungrouped': 'Ungrouped',
      'group.new': 'New group',
      'group.rename': 'Rename',
      'group.renameTitle': 'Rename group',
      'group.delete': 'Delete group',
      'group.deleteTitle': 'Delete group',
      'group.deleteConfirm': '“{title}” has {count} projects: {active} active and {archived} archived. All will move to the selected destination and retain their status.',
      'group.destination': 'Move projects to',
      'group.titlePlaceholder': 'Group name',
      'group.nameRequired': 'Enter a group name',
      'merge.conflictTitle': 'This project was updated elsewhere. Resolve these conflicting fields:',
      'merge.base': 'Original',
      'merge.mine': 'Mine',
      'merge.theirs': 'Theirs',
      'merge.keepMine': 'Keep mine',
      'merge.useTheirs': 'Use theirs',
      'merge.reenter': 'Re-enter',
      'merge.reenterHint': 'Original value restored. Edit it or save the value shown in the form.',
      'merge.saveAgain': 'Your choices are not saved yet. Review the form and click Save again.',
      'merge.conflictNotice': 'This project was updated elsewhere; your draft is kept. Resolve the conflicts before saving again.',
      'merge.changedAgain': 'This project changed again while you were resolving it. The latest values are shown; please confirm again.',
      'merge.retryLimit': 'This project changed several times while saving; your draft is kept. Review the latest values and save again.',
      'group.nameTaken': 'This group name is in use or reserved. Choose another one.',
      'group.created': 'Group created',
      'group.renamed': 'Group renamed',
      'group.deleted': 'Group deleted; projects retained',
      'group.reordered': 'Group order updated',
      'group.moved': 'Project moved',
      'group.archived': 'Project archived. Restore or permanently delete it in Archived projects.',
      'project.delete': 'Delete permanently',
      'project.deleteTitle': 'Permanently delete project',
      'project.deleteWarning': 'This deletes the project, all {count} related records (including trashed tasks and milestones, reports and automation rules), and their history. Contacts and groups are kept. This cannot be undone.',
      'project.confirmTitle': 'Enter the full project name to confirm deletion',
      'project.deleting': 'Deleting…',
      'project.deleted': 'Project permanently deleted',
      'project.deleteStale': 'The project changed or no longer exists. Close this dialog and review the latest information.',
      'group.restored': 'Project restored',
      'group.archive': 'Archive',
      'group.restore': 'Restore',
      'group.dragSort': 'Drag to reorder groups',
      'group.dragProject': 'Drag to another group',
      'group.moveUp': 'Move group up',
      'group.moveDown': 'Move group down',
      'group.manage': 'Manage groups',
      'group.directory': 'Project directory',
      'group.activeCount': '{count} active',
      'group.archivedCount': '{count} archived',
      'group.collapse': 'Collapse group',
      'group.expand': 'Expand group',
      'group.archivedTitle': 'Archived projects',
      'group.archivedSummary': 'Archived projects keep their group and can be moved, restored or permanently deleted.',
      'group.archiveCollapse': 'Collapse archived projects',
      'group.archiveExpand': 'Expand archived projects',
      'group.searchArchived': 'Search archived projects',
      'group.filterOrigin': 'Filter by original group',
      'group.allGroups': 'All original groups',
      'group.originGroup': 'Originally in {group}',
      'group.archivedNoMatch': 'No archived projects match these filters.',
      'group.newIn': 'New project in this group',
      'group.projectsEmpty': 'No projects in this group yet. Create one or drag an existing project here.',
      'group.noUngrouped': 'No ungrouped projects. Drag a project here to remove it from its group.',
      'group.emptyDesc': 'Projects can stay ungrouped or be organised into groups; groups only affect the project list and navigation and never limit project features.',
      'group.conflict': 'Groups changed elsewhere; refreshed to the latest state.',
      'group.staleDialog': 'Groups changed elsewhere. Close this dialog and reopen it to try again.',
      'kind.project': 'Project',
      'kind.contact': 'Contact',
      'kind.milestone': 'Milestone',
      'kind.matter': 'Matter',
      'kind.task': 'Task',
      'kind.activity': 'Activity',
      'kind.requirement': 'Requirement',
      'kind.issue': 'Issue',
      'kind.risk': 'Risk',
      'kind.decision': 'Decision',
      'kind.change': 'Change',
      'kind.asset': 'Asset',
      'kind.inbox': 'Personal todo',
      'kind.followup': 'Follow-up',
      'kind.rule': 'Rule',
      'kind.log': 'Log',
      'kind.meeting': 'Meeting',
      'kind.report': 'Report',
      'kind.delivery': 'Delivery',
      'status.todo': 'To do',
      'status.doing': 'Doing',
      'status.review': 'Review',
      'status.done': 'Done',
      'status.open': 'Open',
      'status.closed': 'Closed',
      'status.active': 'Active',
      'status.archived': 'Archived',
      'status.paused': 'Paused',
      'status.pending': 'Pending',
      'status.approved': 'Approved',
      'status.rejected': 'Rejected',
      'status.waiting': 'Waiting',
      'status.escalated': 'Escalated',
      'status.stale': 'Stale',
      'project.kind': 'Project type',
      'project.kind.delivery': 'Delivery',
      'project.kind.internal': 'Internal',
      'project.kind.research': 'Research',
      'project.kind.marketing': 'Marketing',
      'project.kind.custom': 'Custom',
      'project.kindLabel': 'Project type',
      'project.code': 'Code',
      'project.location': 'Location',
      'project.goal': 'Project goal',
      'project.phase': 'Current phase',
      'project.note': 'Summary',
      'space.tabs': 'Project space',
      'space.overview': 'Overview',
      'space.tasks': 'Tasks',
      'space.people': 'Contacts',
      'space.followup': 'Follow-ups',
      'space.logs': 'Logs & reports',
      'space.rules': 'Rules',
      'space.more': 'More',
      'space.unknown': 'This project does not exist or was removed.',
      'space.back': '← All projects',
      'space.members': 'Members',
      'space.schedule': 'Schedule',
      'orbit.title': 'Milestones and tasks',
      'orbit.hint': 'Inner ring: milestones · Outer ring: tasks',
      'orbit.loose': 'No milestone',
      'orbit.empty': 'No tasks',
      'orbit.start': 'Create a milestone, then link it when editing a task.',
      'orbit.noOptions': 'No milestones yet. Create one in the project overview.',
      'orbit.cleared': 'Project changed. The previous milestone was cleared. Select a new one to link this task.',
      'orbit.keys': 'Use arrow keys to move and Enter to select, or use the lists.',
      'orbit.listHint': 'For small segments, select milestones and tasks in the lists.',
      'orbit.link': 'Link milestone',
      'orbit.completed': 'Tasks done',
      'orbit.details': 'View details',
      'orbit.count': '{done}/{total} tasks done',
      'orbit.active': 'Doing / Review',
      'space.owner': 'Owner',
      'space.parentProject': 'Parent project',
      'space.switchProject': 'Switch project',
      'field.title': 'Title',
      'field.detail': 'Detail',
      'field.status': 'Status',
      'field.owner': 'Owner',
      'field.project': 'Project',
      'field.due': 'Due',
      'field.kind': 'Kind',
      'field.parent': 'Parent',
      'field.depends': 'Depends on',
      'field.members': 'Members',
      'field.priority': 'Priority',
      'field.tags': 'Tags',
      'field.matter': 'Matter',
      'field.dates': 'Dates',
      'field.start': 'Start',
      'field.end': 'End',
      'field.email': 'Email',
      'field.phone': 'Phone',
      'field.company': 'Company',
      'field.role': 'Role',
      'field.link': 'Link',
      'form.new': 'New {kind}',
      'form.edit': 'Edit {kind}',
      'form.save': 'Save',
      'form.cancel': 'Cancel',
      'form.saving': 'Saving…',
      'form.none': 'None',
      'form.optional': 'Optional',
      'form.titleRequired': 'Enter a title.',
      'form.searchOwner': 'Search contacts…',
      'form.noOwner': 'Unassigned',
      'tag.priority': 'Priority',
      'tag.priorityP0': 'P0 · Urgent',
      'tag.priorityP1': 'P1 · High',
      'tag.priorityP2': 'P2 · Medium',
      'tag.priorityP3': 'P3 · Low',
      'tags.placeholder': 'Comma separated, e.g. delivery, client',
      'member.add': 'Add member',
      'member.placeholder': 'Pick a contact to add',
      'depends.placeholder': 'Pick prerequisite tasks',
      'parent.placeholder': 'Pick a parent task',
      'title.placeholder': 'One line describing the work',
      'detail.placeholder': 'Add background, acceptance criteria or context',
      'confirm.title': 'Confirmations',
      'confirm.sub': 'Decisions and changes take effect once you confirm',
      'confirm.risk': 'Confirming applies the change and records it in project activity.',
      'confirm.approve': 'Approve',
      'confirm.reject': 'Reject',
      'confirm.number': 'Code',
      'confirm.pending': 'Awaiting your decision',
      'confirm.empty': 'No decisions or changes await confirmation',
      'confirm.done': 'Resolved',
      'confirm.note': 'Note',
      'confirm.notePlaceholder': 'Optional: why you approved or rejected',
      'inbox.title': 'Personal todo inbox',
      'inbox.sub': 'Write it down first, then decide which project it belongs to',
      'inbox.empty': 'The inbox is empty. Write your first todo.',
      'inbox.placeholder': 'Quickly note a todo…',
      'inbox.add': 'Add',
      'inbox.convert': 'Convert to task',
      'inbox.convertTo': 'Target project',
      'inbox.convertSubmit': 'Move into project',
      'inbox.converted': 'Converted to task',
      'inbox.done': 'Mark done',
      'inbox.reopen': 'Reopen',
      'inbox.needProject': 'Pick a project first',
      'people.title': 'Contacts',
      'people.sub': 'Project owners and members',
      'people.empty': 'No contacts yet',
      'people.projects': 'Projects',
      'people.kindOwner': 'Owner',
      'people.kindMember': 'Member',
      'people.kindContact': 'Contact',
      'people.count': '{n} contacts',
      'people.unassigned': 'No project',
      'followup.title': 'Follow-ups',
      'followup.sub': 'Who is following, until when, and what happens next',
      'followup.automation': 'Automation rules',
      'followup.next': 'Next step',
      'followup.waitUntil': 'Waiting until',
      'followup.source': 'Related record',
      'followup.empty': 'No follow-ups',
      'followup.status': 'Follow-up status',
      'followup.close': 'Close follow-up',
      'followup.wait': 'Wait',
      'followup.open': 'Reopen',
      'rules.title': 'Automation rules',
      'rules.sub': 'Trigger reminders, escalations, follow-ups or reports',
      'rules.empty': 'No rules yet',
      'rules.trigger': 'Trigger',
      'rules.action': 'Action',
      'rules.kindLabel': 'Trigger',
      'rules.enabled': 'Enabled',
      'rules.paused': 'Paused',
      'rules.active': 'Active',
      'rules.pause': 'Pause',
      'rules.resume': 'Resume',
      'rules.lastRun': 'Last run',
      'rules.logs': 'Run history',
      'rules.label': 'Rule title',
      'rules.noLogs': 'No runs yet',
      'rules.triggerLabel': 'Trigger',
      'rules.actionLabel': 'Action',
      'trigger.schedule': 'Scheduled',
      'trigger.periodic': 'Periodic',
      'trigger.silent': 'Silent',
      'trigger.event': 'Event',
      'trigger.promise': 'Promise',
      'trigger.timeout': 'Timeout',
      'action.notify': 'Notify',
      'action.escalate': 'Escalate',
      'action.create-followup': 'Create follow-up',
      'action.report': 'Generate report',
      'action.transition': 'Transition',
      'trigger.at': 'Run at',
      'trigger.every': 'Every (minutes)',
      'trigger.quiet': 'Silent for (minutes)',
      'trigger.eventName': 'Event name',
      'trigger.dueAt': 'Due at',
      'trigger.onStatus': 'When status becomes',
      'action.to': 'Notify (contact)',
      'action.targetRole': 'Target role',
      'action.target': 'Target record',
      'action.title': 'Action title',
      'action.body': 'Action body',
      'action.kind': 'Create as kind',
      'rule.needTrigger': 'Fill in the trigger',
      'rule.needAction': 'Fill in the action',
      'rule.created': 'Rule created',
      'log.title': 'Logs / Meetings / Reports',
      'log.log': 'Log',
      'log.meeting': 'Meeting',
      'log.report': 'Report',
      'log.empty': 'No logs, meetings or reports',
      'log.meetingAttendees': 'Attendees',
      'log.actionItems': 'Action items',
      'log.actionTitle': 'Action item',
      'log.actionOwner': 'Owner',
      'log.actionDue': 'Due date',
      'log.actionAdd': 'Add action item',
      'log.actionRemove': 'Remove',
      'log.extract': 'Confirm & create tasks',
      'log.extractResult': 'Created {n} tasks',
      'log.none': 'No action items found',
      'log.newLog': 'New log',
      'log.newMeeting': 'New meeting',
      'log.newReport': 'Generate report',
      'log.reportType': 'Report type',
      'log.reportDay': 'Daily',
      'log.reportWeek': 'Weekly',
      'log.reportMonth': 'Monthly',
      'log.reportCreate': 'Generate',
      'log.reportGenerated': 'Report generated',
      'log.duplicate': '(same period exists — updated)',
      'log.section': 'Sections',
      'log.summary': 'Summary',
      'log.period': 'Period',
      'log.reportHint': 'Choose one project to save a new report. All projects is preview only.',
      'log.prepare': 'Action items to confirm',
      'log.prepared': '{n} items to confirm',
      'log.actionKey': 'Action item',
      'log.actionStatus': 'Status',
      'log.actionDisposition': 'Disposition',
      'log.created': 'Task created',
      'log.duplicateTask': 'Duplicate',
      'log.notConfirmed': 'Not confirmed',
      'log.invalid': 'Invalid',
      'log.confirmAll': 'Confirm all',
      'log.search': 'Search title or content…',
      'log.filter.all': 'All',
      'record.links': 'Related records',
      'custom.title': 'Modules',
      'custom.sub': 'Requirements, issues, risks, activities and assets in one place',
      'custom.empty': 'No records',
      'custom.new': 'New {kind}',
      'asset.title': 'Assets',
      'asset.link': 'Asset link',
      'task.board': 'Board',
      'task.list': 'List',
      'task.subtasks': 'Subtasks',
      'task.subProgress': '{done}/{total} subtasks completed',
      'task.subAdd': 'Add subtask',
      'task.subPlaceholder': 'Subtask title',
      'task.parent': 'Parent task',
      'task.depends': 'Prerequisites',
      'task.blocked': 'Waiting for prerequisites',
      'task.dueSoon': 'Due soon',
      'task.overdue': 'Overdue',
      'task.today': 'Today',
      'task.new': 'New task',
      'task.filter.all': 'All',
      'task.filter.mine': 'Assigned to me',
      'task.filter.owner': 'Owner',
      'task.ownerAll': 'All owners',
      'task.col': 'Lane',
      'task.emptyCol': 'No tasks',
      'task.drag': 'Click for details or drag to another column to change status',
      'task.open': 'View details',
      'task.matterClosed': 'The linked matter is closed',
      'task.parentDone': 'Reopen the parent task first',
      'task.subtasksPending': 'Finish all subtasks first',
      'task.drop': 'Drop to move to {status}',
      'task.changeStatus': 'Change status of {title}',
      'task.move': 'Move',
      'task.more': 'More actions · {title}',
      'milestone.delete': 'Delete milestone',
      'milestone.confirm': 'This removes the milestone from the overview and lists without deleting tasks. Restore it from Tasks → Trash.',
      'milestone.inUse': 'Unlink these tasks or rules from the milestone first:',
      'milestone.changedLinks': 'The milestone links changed. Refresh and review them before trying again.',
      'milestone.restoreFirst': 'Restore the milestone “{title}” first',
      'milestone.deleted': 'Milestone moved to trash',
      'milestone.restored': 'Milestone restored',
      'milestone.stale': 'This milestone changed or no longer exists. Close this dialog and check again.',
      'task.delete': 'Delete task',
      'task.confirm': 'This task will leave the board and counts. Restore it to its original status from Tasks → Trash.',
      'task.moveToTrash': 'Move to trash',
      'task.deleted': 'Task moved to trash',
      'task.trash': 'Trash',
      'task.trashTitle': 'Task and milestone trash',
      'task.emptyTrash': 'Trash is empty',
      'task.deletedAt': 'Deleted {date}',
      'task.restored': 'Task restored',
      'task.archived': 'Restore the archived project first',
      'task.stale': 'This task changed or no longer exists. Close this dialog and check again.',
      'task.sub': 'Subtask',
      'task.subs': '{n} subtasks',
      'task.blockedReason': 'A prerequisite is not done yet',
      'common.confirm': 'Confirm',
      'common.delete': 'Delete',
      'common.edit': 'Edit',
      'common.close': 'Close',
      'common.save': 'Save',
      'common.cancel': 'Cancel',
      'common.remove': 'Remove',
      'common.back': 'Back',
      'common.loading': 'Loading…',
      'common.error': 'Failed: {error}',
      'common.saved': 'Saved',
      'common.created': 'Created',
      'common.deleted': 'Deleted',
      'common.unknown': 'Unknown',
      'common.none': 'None',
      'common.noneTitle': 'Untitled',
      'common.version': 'Version',
      'common.conflict': 'This record changed elsewhere; refreshed to the latest version.',
      'common.refresh': 'Refresh',
      'common.since': 'Updated {time}',
      'common.createdAt': 'Created {time}',
      'error.load': 'Failed to load project data',
      'error.notFound': 'Record not found',
      'error.emptyUpdate': 'Nothing to update',
      'status.change': 'Change to',
      'toast.copied': 'Copied',
      'toast.archived': 'Project archived',
      'toast.working': 'Syncing…'
    }
  }

  var lang = (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang || 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'

  function tr(key, vars) {
    var text = MESSAGES[lang] && MESSAGES[lang][key]
    if (typeof text !== 'string') text = MESSAGES.zh[key] || MESSAGES.en[key] || key
    if (vars) text = text.replace(/\{(\w+)\}/g, function (m, name) { return Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m })
    return text
  }

  function setLang(next) {
    var id = String(next || '').toLowerCase()
    lang = id.startsWith('en') ? 'en' : 'zh'
  }

  async function projectCall(op, payload) {
    var input = Object.assign({ op: op }, payload || {})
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
      body: JSON.stringify({ action: 'project', input: input })
    })
    var data = await res.json().catch(function () { return null })
    if (!res.ok || !data || data.ok !== true) {
      var msg = (data && data.error && data.error.message) || ('HTTP ' + res.status)
      var err = new Error(msg)
      err.code = data && data.error && data.error.code
      throw err
    }
    return data.result
  }

  function projectSnapshot(filters) {
    return projectCall('snapshot', filters || {}).then(function (r) {
      return {
        records: (r && r.records) || [],
        groups: normalizeGroups(r && r.groups),
        groupsVersion: normalizeGroupsVersion(r && r.groupsVersion)
      }
    })
  }

  function projectSearch(query, extra) {
    return projectCall('search', Object.assign({ query: query }, extra || {})).then(function (r) { return (r && r.records) || [] })
  }

  function normalizeGroups(groups) {
    return (Array.isArray(groups) ? groups : []).filter(isRecord).filter(function (g) { return typeof g.id === 'string' && g.id }).map(function (g) {
      return { id: g.id, title: String(g.title || '') || g.id }
    })
  }

  function normalizeGroupsVersion(version) {
    return Number.isInteger(version) && version > 0 ? version : 1
  }

  // A project points at a group only while that group still exists; anything else is ungrouped.
  function projectGroupId(project, groups) {
    var gid = project && typeof project.groupId === 'string' ? project.groupId : ''
    if (!gid) return ''
    return (Array.isArray(groups) ? groups : []).some(function (g) { return g && g.id === gid }) ? gid : ''
  }

  function groupRequestId(op) {
    return 'ui-' + String(op || 'group') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
  }

  // Index once for navigation and group cards, including orphaned legacy projects.
  function projectsByGroup(projects, groups) {
    var index = new Map([['', []]])
    groups.forEach(function (g) { index.set(g.id, []) })
    projects.forEach(function (p) { (index.get(p.groupId) || index.get('')).push(p) })
    return index
  }

  function isGroupConflict(err) {
    return !!(err && (err.code === 'VERSION_CONFLICT' || err.code === 'GROUP_VERSION_CONFLICT' || /^分组(版本冲突|成员已变化)/.test(err.message || '')))
  }

  // Records arrive sorted by created_at; keep helpers defensive.
  function isRecord(x) { return x !== null && typeof x === 'object' && !Array.isArray(x) }
  function keyOf(value) { return 'k:' + String(value) }
  function createPlugin(React) {
    var h = React.createElement
    var useEffect = React.useEffect
    var useRef = React.useRef
  function isTaskLike(r) { return r && (r.kind === 'task' || r.kind === 'matter' || r.kind === 'delivery' || r.kind === 'milestone') }
  function asArray(x) { return Array.isArray(x) ? x : [] }

  function metaOf(rec) { return isRecord(rec && rec.meta) ? rec.meta : {} }
  function updatedMs(rec) { var t = Date.parse(rec && (rec.updatedAt || rec.createdAt) || ''); return Number.isFinite(t) ? t : 0 }
  function byUpdatedDesc(a, b) { return updatedMs(b) - updatedMs(a) || String(b && b.id || '').localeCompare(String(a && a.id || '')) }
  function byDueAsc(a, b) { return String((a && a.due) || '9999').localeCompare(String((b && b.due) || '9999')) || byUpdatedDesc(a, b) }
  function byCreatedAsc(a, b) { var x = Date.parse((a && a.createdAt) || ''); var y = Date.parse((b && b.createdAt) || ''); return (Number.isFinite(x) ? x : 0) - (Number.isFinite(y) ? y : 0) || String((a && a.id) || '').localeCompare(String((b && b.id) || '')) }
  function todayStr() {
    var d = new Date()
    var m = String(d.getMonth() + 1).padStart(2, '0')
    var day = String(d.getDate()).padStart(2, '0')
    return d.getFullYear() + '-' + m + '-' + day
  }
  function inDaysStr(n) { var d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  function dateOnly(iso) {
    if (!iso) return ''
    var s = String(iso)
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
    var d = Date.parse(s)
    if (!Number.isFinite(d)) return s.slice(0, 10)
    var dt = new Date(d)
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0')
  }
  function fmtDate(iso, withTime) {
    if (!iso) return ''
    var d = Date.parse(String(iso))
    if (!Number.isFinite(d)) return String(iso)
    var dt = new Date(d)
    var pad = function (n) { return String(n).padStart(2, '0') }
    var out = dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate())
    return withTime ? out + ' ' + pad(dt.getHours()) + ':' + pad(dt.getMinutes()) : out
  }
  function fmtTime(iso) { return fmtDate(iso, true) }
  function fmtDateTimeLocal(iso) {
    if (!iso) return ''
    var s = String(iso)
    // Accept plain date strings from the picker.
    return s.length >= 16 ? s.slice(0, 16) : s.slice(0, 10)
  }
  function isoFromInput(value, endOfDay) {
    var v = String(value || '').trim()
    if (!v) return null
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return endOfDay ? new Date(v + 'T23:59:59').toISOString() : v
    return v
  }
  function relativeTime(iso) {
    if (!iso) return ''
    var t = Date.parse(String(iso))
    if (!Number.isFinite(t)) return String(iso)
    var diff = Date.now() - t
    var abs = Math.abs(diff)
    var future = diff < 0
    var mins = Math.round(abs / 60000)
    if (mins < 1) return future ? '即将' : '刚刚'
    if (mins < 60) return (future ? '还有 ' : '') + mins + ' 分钟' + (future ? '' : '前')
    var hours = Math.round(mins / 60)
    if (hours < 24) return (future ? '还有 ' : '') + hours + ' 小时' + (future ? '' : '前')
    var days = Math.round(hours / 24)
    if (days < 30) return (future ? '还有 ' : '') + days + ' 天' + (future ? '' : '前')
    return fmtDate(iso)
  }

  // Per-device collapse preferences; storage being unavailable or corrupt must never break a view.
  var NAV_COLLAPSE_KEY = 'dk-dsh-project.nav-collapsed.v1'
  var PAGE_COLLAPSE_KEY = 'dk-dsh-project.page-collapsed.v1'
  function readCollapsePrefs(key) {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return {}
      var raw = window.localStorage.getItem(key)
      if (!raw) return {}
      var parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      var out = {}
      Object.keys(parsed).forEach(function (name) {
        if (parsed[name] === true || parsed[name] === false) out[name] = parsed[name]
      })
      return out
    } catch (_) { return {} }
  }
  function writeCollapsePrefs(key, value) {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return
      window.localStorage.setItem(key, JSON.stringify(value))
    } catch (_) {}
  }

  // ---- Record lookup helpers ----------------------------------------------
  function recordsByKind(records, kind) { return asArray(records).filter(function (r) { return r && r.kind === kind }) }
  function projectRecords(records) { return recordsByKind(records, 'project').sort(byUpdatedDesc) }
  function activeProjects(records) { return projectRecords(records).filter(function (p) { return p.status !== 'archived' }) }
  function contacts(records) { return recordsByKind(records, 'contact').sort(function (a, b) { return String(a.title || '').localeCompare(String(b.title || '')) }) }
  function contactName(records, id) {
    if (!id) return ''
    var c = asArray(records).find(function (r) { return r && r.id === id && r.kind === 'contact' })
    return c ? (c.title || c.id) : String(id)
  }
  function projectName(records, id) {
    if (!id) return ''
    var p = asArray(records).find(function (r) { return r && r.id === id && r.kind === 'project' })
    return p ? (p.title || p.id) : String(id)
  }
  function kindTitle(r) { return (r && r.title) || tr('common.noneTitle') }
  function statusLabel(status) { return status ? tr('status.' + status) !== ('status.' + status) ? tr('status.' + status) : status : '' }
  function kindLabel(kind) { return tr('kind.' + kind) !== ('kind.' + kind) ? tr('kind.' + kind) : kind }

  // Map a record onto the sections its detail view shows.
  function recordSubtitle(rec, records) {
    var bits = []
    if (rec.projectId) bits.push(projectName(records, rec.projectId))
    if (rec.ownerId) bits.push(contactName(records, rec.ownerId))
    if (rec.due) bits.push(fmtDate(rec.due))
    return bits.filter(Boolean).join(' · ')
  }
  function hasMetaPriority(rec) { var p = metaOf(rec).priority; return typeof p === 'string' && p }
  function tagsOf(rec) { return asArray(metaOf(rec).tags).filter(function (t) { return typeof t === 'string' && t.trim() }) }
  function parseTags(text) {
    return String(text || '').split(/[,，]/).map(function (s) { return s.trim() }).filter(Boolean)
  }

  // Dependency helpers: a task is blocked when any dependsOn id is a not-done task.
  function taskById(records, id) { return asArray(records).find(function (r) { return r && r.id === id }) }
  function blockedBy(rec, records) {
    var deps = asArray(rec && rec.dependsOn)
    return deps.filter(function (id) { var d = taskById(records, id); return d && d.kind === 'task' && d.status !== 'done' })
  }
  function subtasksOf(records, id) { return asArray(records).filter(function (r) { return r && r.kind === 'task' && r.parentId === id }).sort(byDueAsc) }
  function childrenOf(records, id) { return asArray(records).filter(function (r) { return r && r.parentId === id }).sort(byCreatedAsc) }
  function recordLinks(records, id) {
    // inbound + outbound references used by the detail view
    var out = []
    asArray(records).forEach(function (r) {
      if (!r || r.id === id) return
      if (r.parentId === id) out.push({ rel: 'child', record: r })
      else if (asArray(r.dependsOn).includes(id)) out.push({ rel: 'depends', record: r })
      else if (r.matterId === id) out.push({ rel: 'matter', record: r })
    })
    return out
  }

  function priorityPillClass(priority) {
    if (priority === 'P0' || priority === 'p0') return 'dkw-pill dkw-pill-red'
    if (priority === 'P1' || priority === 'p1') return 'dkw-pill dkw-pill-amber'
    if (priority === 'P2' || priority === 'p2') return 'dkw-pill dkw-pill-blue'
    return 'dkw-pill dkw-pill-mute'
  }
  function statusPillClass(status) {
    if (status === 'done' || status === 'approved' || status === 'active' || status === 'closed') return 'dkw-pill dkw-pill-green'
    if (status === 'rejected' || status === 'escalated' || status === 'archived') return 'dkw-pill dkw-pill-red'
    if (status === 'doing' || status === 'pending' || status === 'waiting' || status === 'review') return 'dkw-pill dkw-pill-amber'
    if (status === 'paused') return 'dkw-pill dkw-pill-mute'
    return 'dkw-pill dkw-pill-blue'
  }


  // ---- Shared UI primitives + workbench CSS --------------------------------
  var STYLE_ID = MODULE_ID + '-styles'
  var WORKBENCH_CSS = [
    '.dkw-root{--wb-panel:var(--dsw-alias-bg-layer-1,#20242d);--wb-panel2:var(--dsw-alias-bg-layer-2,#262b36);--wb-base:var(--dsw-alias-bg-base,#15181f);--wb-ink:var(--dsw-alias-label-primary,#eff2fc);--wb-muted:var(--dsw-alias-label-secondary,#98a2b4);--wb-edge:var(--dsw-alias-border-l2,#80808040);--wb-accent:var(--dsw-alias-brand-primary,#5486fa);--wb-green:#34d399;--wb-amber:#fbbf24;--wb-red:#f87171;--wb-blue:#60a5fa;position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;min-width:0;background:var(--wb-base);color:var(--wb-ink);font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:light}',
    'body[data-ds-dark-theme] .dkw-root,.dkw-root[data-theme=dark]{color-scheme:dark}',
    '.dkw-root[data-theme=light]{color-scheme:light}',
    '.dkw-root *,.dkw-root *::before,.dkw-root *::after{box-sizing:border-box}',
    '.dkw-root button,.dkw-root input,.dkw-root select,.dkw-root textarea{font:inherit}',
    '.dkw-root a{color:var(--wb-accent)}',
    '.dkw-layout{display:flex;flex:1;min-height:0;min-width:0}',
    '.dkw-nav{width:216px;flex:none;display:flex;flex-direction:column;gap:2px;padding:12px 8px;background:var(--wb-panel);border-right:1px solid var(--wb-edge);overflow:auto}',
    '.dkw-brand{display:flex;align-items:center;gap:7px;font-weight:700;font-size:14px;padding:4px 8px 10px}',
    '.dkw-brand-dot{width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,#5486fa,#9f7aea);display:grid;place-items:center;color:#fff;font-size:12px}',
    '.dkw-nav-cap{font-size:11px;color:var(--wb-muted);padding:12px 8px 3px;letter-spacing:.04em}',
    '.dkw-nav-item{display:flex;align-items:center;gap:7px;width:100%;padding:7px 9px;border-radius:8px;border:0;background:none;color:var(--wb-ink);text-align:left;cursor:pointer;font-size:12.5px}',
    '.dkw-nav-item:hover{background:var(--wb-base)}',
    '.dkw-nav-item[aria-current=true]{background:color-mix(in srgb,var(--wb-accent) 14%,transparent);color:var(--wb-accent);font-weight:600}',
    '.dkw-nav-item .dkw-nav-ico{width:16px;text-align:center;font-size:13px;flex:none}',
    '.dkw-nav-item .dkw-count{margin-left:auto;font-size:11px;color:var(--wb-muted);background:var(--wb-base);border-radius:8px;padding:0 6px;min-width:20px;text-align:center}',
    '.dkw-proj-dot{width:8px;height:8px;border-radius:3px;flex:none;background:var(--wb-accent)}',
    '.dkw-nav-projects{display:flex;flex-direction:column;gap:1px}',
    '.dkw-main>header.dkw-top{position:relative}',
    '.dkw-dir-wrap{display:none;min-width:0}',
    '.dkw-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}',
    '.dkw-top{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid var(--wb-edge);flex:none;flex-wrap:wrap}',
    '.dkw-top h1{margin:0;font-size:15px;font-weight:700}',
    '.dkw-top small{color:var(--wb-muted)}',
    '.dkw-top .dkw-grow{flex:1;min-width:120px}',
    '.dkw-page{flex:1;min-height:0;overflow:auto;padding:14px 16px 24px}',
    '.dkw-page-narrow{max-width:1100px;width:100%;margin:0 auto}',
    '.dkw-grid{display:grid;gap:12px;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)}',
    '@media (max-width:980px){.dkw-grid{grid-template-columns:1fr}.dkw-nav{width:64px;padding:10px 6px}.dkw-nav .dkw-nav-item{justify-content:center;padding:9px 4px}.dkw-nav .dkw-nav-item span.dkw-nav-label,.dkw-nav .dkw-nav-cap,.dkw-nav .dkw-brand span,.dkw-nav .dkw-nav-item .dkw-count,.dkw-nav .dkw-proj-label{display:none}.dkw-nav .dkw-nav-projects{display:none}.dkw-dir-wrap{display:block;flex:none}}',
    '@media (max-width:720px){.dkw-top{padding:8px 10px}.dkw-page{padding:10px}.dkw-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}',
    '.dkw-card{border:1px solid var(--wb-edge);background:var(--wb-panel);border-radius:12px;padding:12px}',
    '.dkw-card h2{margin:0 0 8px;font-size:12.5px;font-weight:650;color:var(--wb-muted);letter-spacing:.02em;display:flex;align-items:center;gap:6px}',
    '.dkw-card h2 .dkw-grow{flex:1}',
    '.dkw-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px}',
    '.dkw-metric{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;border:1px solid var(--wb-edge);background:var(--wb-panel);border-radius:12px;padding:11px 12px;color:var(--wb-ink);cursor:pointer}',
    '.dkw-metric:hover{border-color:var(--wb-accent)}',
    '.dkw-metric small{color:var(--wb-muted);font-size:11.5px}',
    '.dkw-metric b{font-size:21px;font-weight:700;line-height:1.15}',
    '.dkw-metric .dkw-metric-ico{font-size:14px}',
    '.dkw-stack{display:flex;flex-direction:column;gap:10px}',
    '.dkw-row{display:flex;align-items:center;gap:8px;min-width:0}',
    '.dkw-row-wrap{flex-wrap:wrap}',
    '.dkw-grow{flex:1;min-width:0}',
    '.dkw-spread{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}',
    '.dkw-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:29px;padding:0 10px;border-radius:8px;border:1px solid var(--wb-edge);background:var(--wb-panel);color:var(--wb-ink);font-size:12px;font-weight:540;cursor:pointer;white-space:nowrap}',
    '.dkw-btn:hover:not(:disabled){background:var(--wb-panel2)}',
    '.dkw-btn:disabled{opacity:.45;cursor:default}',
    '.dkw-btn-primary{background:var(--wb-accent);border-color:var(--wb-accent);color:#fff}',
    '.dkw-btn-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--wb-accent)}',
    '.dkw-btn-danger{color:var(--wb-red);border-color:color-mix(in srgb,var(--wb-red) 45%,transparent)}',
    '.dkw-btn-ghost{border-color:transparent;background:none;color:var(--wb-muted)}',
    '.dkw-btn-ghost:hover:not(:disabled){background:var(--wb-base);color:var(--wb-ink)}',
    '.dkw-btn-sm{height:25px;padding:0 8px;font-size:11.5px;border-radius:6px}',
    '.dkw-icon-btn{width:26px;height:26px;padding:0;border-radius:6px;border:1px solid transparent;background:none;color:var(--wb-muted);cursor:pointer;display:inline-grid;place-items:center}',
    '.dkw-icon-btn:hover{background:var(--wb-base);color:var(--wb-ink)}',
    '.dkw-input,.dkw-select,.dkw-textarea{width:100%;min-width:0;border:1px solid var(--wb-edge);background:var(--wb-base);color:var(--wb-ink);border-radius:8px;padding:6px 8px;font-size:12.5px;outline:none}',
    '.dkw-input:focus,.dkw-select:focus,.dkw-textarea:focus{border-color:var(--wb-accent)}',
    '.dkw-textarea{resize:vertical;min-height:64px;line-height:1.55}',
    '.dkw-input-sm,.dkw-select-sm{height:28px;padding:0 7px;font-size:12px;border-radius:7px}',
    '.dkw-field{display:flex;flex-direction:column;gap:4px;min-width:0}',
    '.dkw-field>label{font-size:11.5px;color:var(--wb-muted);font-weight:550}',
    '.dkw-field small{color:var(--wb-muted);font-size:11px}',
    '.dkw-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px}',
    '.dkw-form-grid .dkw-span2{grid-column:1/-1}',
    '@media (max-width:720px){.dkw-form-grid{grid-template-columns:1fr}}',
    '.dkw-pill{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:550;white-space:nowrap;line-height:1.7}',
    '.dkw-pill-green{background:rgba(52,211,153,.14);color:#059669}',
    '.dkw-pill-amber{background:rgba(251,191,36,.16);color:#b45309}',
    '.dkw-pill-red{background:rgba(248,113,113,.15);color:#dc2626}',
    '.dkw-pill-blue{background:rgba(96,165,250,.16);color:#2563eb}',
    '.dkw-pill-mute{background:rgba(127,127,127,.14);color:var(--wb-muted)}',
    'body[data-ds-dark-theme] .dkw-pill-green{color:#6ee7b7}',
    'body[data-ds-dark-theme] .dkw-pill-amber{color:#fcd34d}',
    'body[data-ds-dark-theme] .dkw-pill-red{color:#fca5a5}',
    'body[data-ds-dark-theme] .dkw-pill-blue{color:#93c5fd}',
    '.dkw-tag{font-size:11px;color:var(--wb-muted)}',
    '.dkw-avatar{width:22px;height:22px;border-radius:50%;display:inline-grid;place-items:center;font-size:11px;font-weight:650;color:#fff;background:var(--wb-accent);flex:none}',
    '.dkw-avatar-lg{width:32px;height:32px;font-size:13px}',
    '.dkw-avatar-a{background:#5486fa}.dkw-avatar-b{background:#9f7aea}.dkw-avatar-c{background:#e07c3f}.dkw-avatar-d{background:#0e9f8a}.dkw-avatar-e{background:#d0539f}',
    '.dkw-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:36px 16px;text-align:center;color:var(--wb-muted)}',
    '.dkw-empty-ico{width:40px;height:40px;border-radius:12px;background:color-mix(in srgb,var(--wb-accent) 14%,transparent);color:var(--wb-accent);display:grid;place-items:center;font-size:18px}',
    '.dkw-empty p{margin:0;font-size:12.5px;max-width:360px}',
    '.dkw-list{display:flex;flex-direction:column;gap:2px}',
    '.dkw-itemrow{display:flex;align-items:flex-start;gap:8px;padding:8px 9px;border-radius:9px;border:1px solid transparent;background:none;color:inherit;text-align:left;width:100%;cursor:pointer;min-width:0}',
    '.dkw-itemrow:hover{background:var(--wb-base);border-color:var(--wb-edge)}',
    '.dkw-item-main{flex:1;min-width:0}',
    '.dkw-item-title{font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:6px;min-width:0}',
    '.dkw-item-title .dkw-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}',
    '.dkw-item-sub{font-size:11.5px;color:var(--wb-muted);display:flex;gap:8px;flex-wrap:wrap;margin-top:1px}',
    '.dkw-item-detail{font-size:12px;color:var(--wb-muted);margin-top:3px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
    '.dkw-board{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}',
    '@container(max-width:1060px){.dkw-board{grid-template-columns:repeat(2,minmax(0,1fr))}}',
    '@media (max-width:900px){.dkw-board{grid-template-columns:repeat(2,minmax(0,1fr))}}',
    '@media (max-width:600px){.dkw-board{grid-template-columns:1fr}}',
    '.dkw-lane{background:var(--wb-panel);border:1px solid var(--wb-edge);border-radius:12px;padding:9px;min-width:0;min-height:108px}',
    '.dkw-lane.dkw-available{border:1px dashed var(--wb-accent)}',
    '.dkw-lane.dkw-drop{border-color:var(--wb-accent);background:color-mix(in srgb,var(--wb-accent) 8%,var(--wb-panel));box-shadow:0 0 0 1px var(--wb-accent)}',
    '.dkw-lane.dkw-drop .dkw-lane-head{color:var(--wb-accent)}',
    '.dkw-lane-head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px;font-size:12px;font-weight:650}',
    '.dkw-lane-head .dkw-count{font-size:11px;color:var(--wb-muted);font-weight:500}',
    '.dkw-card-item{background:var(--wb-base);border:1px solid var(--wb-edge);border-radius:10px;padding:9px;margin-bottom:8px}',
    '.dkw-card-item[draggable=true]{cursor:grab}',
    '.dkw-card-item[draggable=true]:active{cursor:grabbing}',
    '.dkw-card-item.dkw-dragging{opacity:.5}',
    '.dkw-card-item[aria-busy=true]{cursor:progress;opacity:.7}',
    '.dkw-card-item:hover{border-color:var(--wb-accent)}',
    '.dkw-card-item-title{font-size:12.5px;font-weight:600;margin-bottom:4px}',
    '.dkw-lane .dkw-card-item:last-child{margin-bottom:0}',
    '.dkw-task-head{display:flex;align-items:flex-start;gap:6px;position:relative}',
    '.dkw-task-head .dkw-task-name{min-height:26px;font-weight:600;overflow-wrap:anywhere;text-align:left;color:inherit;background:none;border:0;padding:0;cursor:pointer}',
    '.dkw-task-name:hover{color:var(--wb-accent)}',
    '.dkw-task-options{flex:none}',
    '.dkw-task-options>.dkw-icon-btn{display:grid;font-size:17px}',
    '.dkw-task-options>.dkw-icon-btn:is(:hover,[aria-expanded=true]){background:var(--wb-panel);color:var(--wb-ink)}',
    '.dkw-task-menu{position:absolute;z-index:2;top:28px;right:0;display:grid;width:min(144px,100%);padding:4px;background:var(--wb-panel);border:1px solid var(--wb-edge);border-radius:9px;box-shadow:0 4px 14px var(--wb-edge);scroll-margin-block:6px}',
    '.dkw-task-menu button{padding:6px 8px;border:none;border-radius:5px;background:none;color:inherit;text-align:left;font-size:12px;cursor:pointer;overflow-wrap:anywhere}',
    '.dkw-task-menu button:hover{background:var(--wb-base)}',
    '.dkw-task-menu .dkw-btn-danger{color:var(--wb-red)}',
    '.dkw-lane .dkw-card-item-meta{gap:4px 8px;margin-top:3px;font-size:11.5px;overflow-wrap:anywhere}',
    '.dkw-lane .dkw-select{width:auto;max-width:100%;height:26px;padding:0 2px;border-color:transparent;background:var(--wb-base);color:inherit;font:inherit;cursor:pointer}',
    '.dkw-lane .dkw-select:disabled{cursor:default}',
    '.dkw-lane .dkw-select:enabled:hover,.dkw-lane .dkw-task-progress:hover{background:var(--wb-panel);color:var(--wb-ink)}',
    '.dkw-lane .dkw-select:focus,.dkw-lane button:focus-visible{outline:2px solid var(--wb-accent);outline-offset:1px}',
    '.dkw-task-owner,.dkw-lane .dkw-subtask .dkw-ellipsis{min-width:0;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.dkw-lane .dkw-pill{max-width:100%;white-space:normal}',
    '.dkw-lane .dkw-task-progress{display:flex;align-items:center;gap:4px;min-height:26px;border:0;border-radius:6px;padding:0 4px;background:none;color:inherit;font:inherit;cursor:pointer;font-variant-numeric:tabular-nums}',
    '@media(any-pointer:coarse){.dkw-task-options>.dkw-icon-btn{width:36px;height:36px}.dkw-task-menu{top:38px}.dkw-lane :is(.dkw-task-name,.dkw-select,.dkw-task-progress,.dkw-subtask,.dkw-task-menu button){min-height:36px}}',
    '.dkw-card-item-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--wb-muted)}',
    '.dkw-card-actions{display:flex;align-items:center;gap:4px;margin-top:7px}',
    '.dkw-subtasks{margin:6px 0 0;padding:0 0 0 4px;list-style:none;border-left:2px solid var(--wb-edge);display:flex;flex-direction:column;gap:3px}',
    '.dkw-subtask{display:flex;align-items:center;gap:6px;font-size:11.5px;padding:2px 6px;border-radius:6px;width:100%;border:0;background:none;color:inherit;text-align:left;cursor:pointer}',
    '.dkw-subtask:hover{background:var(--wb-panel)}',
    '.dkw-subtask[data-status=done]{color:var(--wb-muted);text-decoration:line-through}',
    '.dkw-modal-mask{position:fixed;inset:0;z-index:2400;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px}',
    '.dkw-modal{width:100%;max-width:560px;max-height:100%;overflow:auto;background:var(--wb-panel);border:1px solid var(--wb-edge);border-radius:14px;padding:16px 18px;display:flex;flex-direction:column;gap:12px;box-shadow:0 24px 64px rgba(0,0,0,.45)}',
    '.dkw-modal-wide{max-width:760px}',
    '.dkw-modal h3{margin:0;font-size:14.5px;font-weight:700;overflow-wrap:anywhere}',
    '.dkw-modal-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '.dkw-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:4px}',
    '.dkw-drawer-mask{position:fixed;inset:0;z-index:2300;background:rgba(0,0,0,.5);display:flex;justify-content:flex-end}',
    '.dkw-drawer{width:min(520px,100%);height:100%;background:var(--wb-panel);border-left:1px solid var(--wb-edge);display:flex;flex-direction:column;box-shadow:-20px 0 60px rgba(0,0,0,.35)}',
    '.dkw-drawer-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:13px 16px;border-bottom:1px solid var(--wb-edge);flex:none}',
    '.dkw-drawer-body{flex:1;min-height:0;overflow:auto;padding:14px 16px 24px;display:flex;flex-direction:column;gap:12px}',
    '.dkw-drawer-body h4{margin:0;font-size:12.5px;font-weight:650;color:var(--wb-muted)}',
    '.dkw-drawer-body p{margin:0;font-size:12.5px;line-height:1.6}',
    '.dkw-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2600;padding:8px 14px;border-radius:9px;background:#27272f;border:1px solid #454552;color:#f4f4f5;font-size:12px;box-shadow:0 8px 24px rgba(0,0,0,.45);max-width:90vw}',
    '.dkw-pager{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px}',
    '.dkw-tabs{display:flex;gap:4px;flex-wrap:wrap}',
    '.dkw-tab{padding:4px 10px;border-radius:8px;border:1px solid transparent;background:none;color:var(--wb-muted);font-size:12px;cursor:pointer}',
    '.dkw-tab:hover{color:var(--wb-ink)}',
    '.dkw-tab[aria-selected=true]{background:color-mix(in srgb,var(--wb-accent) 13%,transparent);color:var(--wb-accent);border-color:color-mix(in srgb,var(--wb-accent) 35%,transparent);font-weight:600}',
    '.dkw-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:7px;background:var(--wb-base);border:1px solid var(--wb-edge);font-size:11.5px;color:var(--wb-ink)}',
    '.dkw-chip-remove{border:0;background:none;color:var(--wb-muted);cursor:pointer;font-size:11px;padding:0 0 0 2px}',
    '.dkw-mark{background:color-mix(in srgb,var(--wb-accent) 14%,transparent);border-radius:5px;padding:1px 4px}',
    '.dkw-kanban-scroll{display:flex;gap:10px;overflow:auto;align-items:flex-start;padding-bottom:6px}',
    '.dkw-delivery-scroll{display:flex;gap:10px;overflow:auto;align-items:stretch}',
    '.dkw-delivery-card{width:240px;flex:none;background:var(--wb-panel);border:1px solid var(--wb-edge);border-radius:12px;padding:10px}',
    '.dkw-delivery-card h3{margin:0 0 4px;font-size:12.5px}',
    '.dkw-delivery-card p{margin:0;font-size:11.5px;color:var(--wb-muted)}',
    '.dkw-two{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:12px;align-items:start}',
    '@media (max-width:980px){.dkw-two{grid-template-columns:1fr}}',
    '.dkw-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
    '.dkw-muted{color:var(--wb-muted)}',
    '.dkw-clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}',
    '.dkw-section-title{font-size:12.5px;font-weight:650;color:var(--wb-muted);margin:0 0 8px}',
    '.dkw-progress{height:6px;border-radius:6px;background:var(--wb-base);overflow:hidden;border:1px solid var(--wb-edge)}',
    '.dkw-progress>span{display:block;height:100%;background:var(--wb-accent);border-radius:6px}',
    '.dkw-orbit{container-type:inline-size;--orbit-idle:color-mix(in srgb,var(--wb-muted) 72%,var(--wb-panel))}',
    '.dkw-orbit-body{display:grid;grid-template-columns:minmax(220px,1fr) minmax(190px,.92fr) minmax(220px,1.18fr);gap:16px;align-items:start}',
    '.dkw-orbit-plot{width:100%;max-width:330px;margin:auto;text-align:center}',
    '.dkw-orbit-plot svg{display:block;width:100%;height:auto;overflow:visible;font-variant-numeric:tabular-nums}',
    '.dkw-orbit-plot path[role=button]{cursor:pointer}',
    '.dkw-orbit-plot path[role=button]:hover,.dkw-orbit-plot path:focus-visible{opacity:1;outline:none;stroke:var(--wb-ink);stroke-width:2}',
    '.dkw-orbit-key{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:5px 12px;font-size:11px;color:var(--wb-muted)}',
    '.dkw-orbit-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none}',
    '.dkw-orbit-list{display:flex;flex-direction:column;gap:3px;max-height:360px;overflow:auto;min-width:0;scrollbar-width:thin}',
    '.dkw-orbit-row{display:flex;align-items:center;gap:8px;padding:9px;width:100%;background:none;border:1px solid transparent;border-radius:8px;text-align:left;cursor:pointer;color:var(--wb-ink);overflow-wrap:anywhere}',
    '.dkw-orbit-row:hover{background:var(--wb-panel2)}',
    '.dkw-orbit-row[aria-pressed=true]{background:color-mix(in srgb,var(--wb-accent) 12%,transparent);border-color:color-mix(in srgb,var(--wb-accent) 65%,transparent)}',
    '.dkw-orbit-num{border-radius:50%;border:2px solid;min-width:24px;height:24px;display:grid;place-items:center;font-size:11px;font-weight:650;flex:none}',
    '.dkw-orbit-side{padding:14px;background:var(--wb-base);border-radius:10px;min-width:0;overflow-wrap:anywhere}',
    '.dkw-orbit-side p{margin:0;white-space:pre-wrap;max-height:110px;overflow:auto;color:var(--wb-muted)}',
    '.dkw-orbit-side .dkw-orbit-list{max-height:230px}',
    '@container(max-width:700px){.dkw-orbit-body{grid-template-columns:repeat(2,minmax(0,1fr))}.dkw-orbit-side{grid-column:1/-1}}',
    '@container(max-width:440px){.dkw-orbit-body{grid-template-columns:minmax(0,1fr)}.dkw-orbit-plot{max-width:270px}.dkw-orbit-list{max-height:190px}}',
    '.dkw-rule-editor{display:grid;gap:10px}',
    '.dkw-rule-row{display:grid;grid-template-columns:120px minmax(0,1fr);gap:10px;align-items:start}',
    '.dkw-rule-row>label{padding-top:5px}',
    '.dkw-rule-tag{font-size:11px;color:var(--wb-muted);border:1px dashed var(--wb-edge);border-radius:6px;padding:1px 6px;display:inline-block}',
    '.dkw-top .dkw-space-title{display:flex;align-items:center;gap:10px;flex:1 1 210px;min-width:0}',
    '.dkw-space-title button{flex:none;border:0;background:none;color:var(--wb-accent);cursor:pointer;padding:4px 0;font-size:12px}',
    '.dkw-space-title button:hover{text-decoration:underline}',
    '@media (any-pointer:coarse){.dkw-space-title button{min-height:44px;padding-inline:6px;margin:-6px}}',
    '.dkw-space-title h1{min-width:0;overflow-wrap:anywhere;border-left:1px solid var(--wb-edge);padding-left:10px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}',
    '.dkw-space-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 16px;margin-bottom:10px}',
    '.dkw-space-head .dkw-pager{margin:0;min-width:0;gap:4px}',
    '.dkw-space-head .dkw-tab{white-space:nowrap}',
    '.dkw-space-meta{margin-bottom:8px;color:var(--wb-muted);font-size:12px;overflow-wrap:anywhere}',
    '.dkw-actions-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
    '.dkw-table{width:100%;border-collapse:collapse;font-size:12px}',
    '.dkw-table th{text-align:left;font-weight:600;color:var(--wb-muted);font-size:11px;padding:6px 8px;border-bottom:1px solid var(--wb-edge)}',
    '.dkw-table td{padding:7px 8px;border-bottom:1px solid color-mix(in srgb,var(--wb-edge) 55%,transparent);vertical-align:top}',
    '.dkw-table tr:hover td{background:var(--wb-base)}',
    '.dkw-scroll-x{overflow-x:auto}',
    '.dkw-modal .dkw-scroll-x,.dkw-page .dkw-scroll-x{max-width:100%}',
    '.dkw-banner{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border:1px solid var(--wb-edge);border-radius:9px;background:var(--wb-panel);font-size:12px;line-height:1.5}',
    '.dkw-banner-err{border-color:color-mix(in srgb,var(--wb-red) 45%,transparent);color:var(--wb-red)}',
    '.dkw-banner-info{color:var(--wb-muted)}',
    '.dkw-error-banner{margin:8px 16px 0;flex:none}',
    '.dkw-nav-cap-row{display:flex;align-items:center;gap:6px}',
    '.dkw-nav-link{border:0;background:none;color:var(--wb-accent);font-size:11px;cursor:pointer;padding:0;text-align:left}',
    '.dkw-nav-group{display:flex;flex-direction:column;gap:1px}',
    '.dkw-nav-group-head{display:flex;align-items:center;gap:5px;width:100%;padding:5px 6px;border:0;background:none;color:var(--wb-muted);font-size:11.5px;text-align:left;cursor:pointer;border-radius:6px}',
    '.dkw-nav-group-head:hover{background:var(--wb-base);color:var(--wb-ink)}',
    '.dkw-nav-caret{width:12px;flex:none;font-size:10px;text-align:center}',
    '.dkw-nav-group-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1;font-weight:600}',
    '.dkw-nav-group-head .dkw-count{flex:none;font-size:10.5px;color:var(--wb-muted);background:var(--wb-base);border-radius:8px;padding:0 5px;min-width:18px;text-align:center}',
    '.dkw-nav-group-children{display:flex;flex-direction:column;gap:1px}',
    '.dkw-nav-group-children.is-collapsed{display:none}',
    '.dkw-nav-group-children .dkw-nav-item{padding-left:20px}',
    '.dkw-nav-group-empty{font-size:11px;color:var(--wb-muted);padding:3px 8px 5px 20px;opacity:.8}',
    '.dkw-nav-empty{padding:4px 8px;font-size:11.5px;line-height:1.55;color:var(--wb-muted);display:flex;flex-direction:column;gap:4px}',
    '.dkw-dir-btn{display:inline-flex;align-items:center;gap:5px;padding:5px 9px;border:1px solid var(--wb-edge);border-radius:8px;background:var(--wb-base);color:var(--wb-ink);font-size:12px;cursor:pointer;white-space:nowrap}',
    '.dkw-dir-btn:hover,.dkw-dir-btn[aria-expanded=true]{border-color:var(--wb-accent);color:var(--wb-accent)}',
    '.dkw-dir-btn b{font-size:10px;font-weight:400}',
    '.dkw-dir-pop{position:absolute;left:9px;top:calc(100% + 4px);z-index:1201;display:flex;flex-direction:column;gap:2px;width:min(286px,calc(100% - 18px));max-height:min(65vh,540px);overflow:auto;padding:10px;border:1px solid var(--wb-edge);border-radius:12px;background:var(--wb-panel);box-shadow:0 18px 44px rgba(0,0,0,.35)}',
    '.dkw-dir-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px}',
    '.dkw-dir-head strong{font-size:12px;color:var(--wb-muted);font-weight:600}',
    '.dkw-dir-mask{position:fixed;inset:0;z-index:1200;background:transparent}',
    '.dkw-archive-card{padding:10px 12px}',
    '.dkw-group-body.is-collapsed,.dkw-archive-body.is-collapsed{display:none}',
    '.dkw-archive-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px}',
    '.dkw-archive-tools .dkw-input{flex:1 1 150px;min-width:110px}',
    '.dkw-archive-tools .dkw-select{width:auto;max-width:160px}',
    '.dkw-archive-origin{color:var(--wb-muted)}',
    '.dkw-group-card{padding:10px 12px}',
    '.dkw-group-ungrouped{border-style:dashed}',
    '.dkw-group-card.dkw-drop,.dkw-group-ungrouped.dkw-drop{border-color:var(--wb-accent);border-style:solid;background:color-mix(in srgb,var(--wb-accent) 7%,var(--wb-panel));box-shadow:0 0 0 1px var(--wb-accent)}',
    '.dkw-group-card.dkw-insert-before{box-shadow:0 -3px 0 var(--wb-accent)}',
    '.dkw-group-card.dkw-insert-after{box-shadow:0 3px 0 var(--wb-accent)}',
    '.dkw-group-card.dkw-dragging{opacity:.55}',
    '.dkw-group-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:6px;border-bottom:1px solid var(--wb-edge);margin-bottom:4px}',
    '.dkw-group-title{display:flex;align-items:center;gap:7px;min-width:0}',
    '.dkw-group-title strong{font-size:13px;overflow-wrap:anywhere}',
    '.dkw-group-title .dkw-count{font-size:11px;color:var(--wb-muted);background:var(--wb-base);border-radius:8px;padding:0 6px;min-width:20px;text-align:center}',
    '.dkw-group-actions{display:flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:flex-end}',
    '.dkw-group-body{display:flex;flex-direction:column;gap:1px}',
    '.dkw-group-empty{font-size:11.5px;color:var(--wb-muted);padding:8px 6px;line-height:1.5}',
    '.dkw-dot-muted{background:var(--wb-muted);opacity:.55}',
    '.dkw-drag-handle{display:inline-flex;align-items:center;justify-content:center;width:18px;height:24px;flex:none;border-radius:5px;color:var(--wb-muted);cursor:grab;user-select:none;font-size:12px;letter-spacing:-2px}',
    '.dkw-drag-handle:hover{background:var(--wb-base);color:var(--wb-ink)}',
    '.dkw-drag-handle:active{cursor:grabbing}',
    '.dkw-proj-managed{padding:2px 0;gap:6px;align-items:center;cursor:default}',
    '.dkw-proj-managed:hover{background:none;border-color:transparent}',
    '.dkw-proj-managed.dkw-dragging{opacity:.5}',
    '.dkw-proj-open{display:flex;align-items:center;gap:8px;flex:1;min-width:0;border:0;background:none;color:inherit;text-align:left;cursor:pointer;padding:6px 5px;border-radius:8px}',
    '.dkw-proj-open:hover{background:var(--wb-base)}',
    '.dkw-proj-progress{width:72px;flex:none}',
    '.dkw-proj-actions{display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:flex-end}',
    '.dkw-proj-actions .dkw-select{width:auto;max-width:140px}',
    '.dkw-merge-conflict{margin-top:4px;padding:10px 12px;border:1px solid var(--wb-amber);border-radius:8px;background:var(--wb-base);display:flex;flex-direction:column;gap:8px}',
    '.dkw-merge-title{font-size:12.5px;font-weight:600;color:var(--wb-ink)}',
    '.dkw-merge-row{display:flex;flex-direction:column;gap:4px;padding-top:8px;border-top:1px solid var(--wb-edge)}',
    '.dkw-merge-values{display:flex;flex-direction:column;gap:2px;font-size:12px;color:var(--wb-muted);overflow-wrap:anywhere}',
    '.dkw-group-modal-count{font-size:12px;color:var(--wb-muted)}',
    '@container(max-width:620px){.dkw-group-head{align-items:flex-start}.dkw-group-actions{width:100%;justify-content:flex-start}.dkw-proj-managed{flex-wrap:wrap;align-items:flex-start}.dkw-proj-open{flex-basis:calc(100% - 30px)}.dkw-proj-actions{width:100%;justify-content:flex-start;padding-left:24px}.dkw-proj-actions .dkw-select{max-width:190px;flex:1}}'
  ].join('\n')

  function Asset(path) {
    return typeof path === 'string' && path ? path : ''
  }

  // Small inline icons keep the UI dependency-free.
  var ICONS = {
    dashboard: '◈', projects: '▦', tasks: '☑', inbox: '⏏', confirm: '⇄', people: '◉', followup: '➤', rules: '⚙', reports: '▤', custom: '◇', plus: '＋', search: '⌕'
  }
  function NavIcon(kind) { return ICONS[kind] || '•' }

  // Relative timestamp; accepts both clock strings and Date inputs.
  function timeText(iso, withTime) { return withTime ? fmtTime(iso) : fmtDate(iso) }

  // Text field builders shared by editors.
  function Field(props) {
    return h('div', { className: 'dkw-field' + (props.span ? ' dkw-span2' : '') },
      props.label && h('label', null, props.label),
      props.children,
      props.hint && h('small', null, props.hint))
  }

  // Controlled input bound to a form state object.
  function TextInput(props) {
    return h('input', {
      className: 'dkw-input' + (props.small ? ' dkw-input-sm' : ''),
      type: props.type || 'text',
      value: props.value == null ? '' : props.value,
      placeholder: props.placeholder || '',
      disabled: props.disabled,
      maxLength: props.maxLength,
      'aria-label': props.ariaLabel,
      list: props.list,
      autoFocus: props.autoFocus,
      onChange: function (e) { props.onChange && props.onChange(e.target.value) }
    })
  }
  function TextArea(props) {
    return h('textarea', {
      className: 'dkw-textarea',
      value: props.value == null ? '' : props.value,
      placeholder: props.placeholder || '',
      disabled: props.disabled,
      rows: props.rows || 3,
      onChange: function (e) { props.onChange && props.onChange(e.target.value) }
    })
  }
  function Select(props) {
    var opts = props.options || []
    var dupCount = {}
    var seen = {}
    opts.forEach(function (o) { var k = String(o.value); dupCount[k] = (dupCount[k] || 0) + 1 })
    return h('select', {
      className: 'dkw-select' + (props.small ? ' dkw-select-sm' : ''),
      'aria-label': props.ariaLabel,
      value: props.value == null ? '' : String(props.value),
      disabled: props.disabled,
      onChange: function (e) { props.onChange && props.onChange(e.target.value) }
    }, opts.map(function (o) {
      var k = String(o.value)
      var key = k
      if (dupCount[k] > 1 || k === '') { seen[k] = (seen[k] || 0) + 1; key = k + '#' + seen[k] }
      return h('option', { key: keyOf(key), value: k }, o.label)
    }))
  }
  function Pill(props) { return h('span', { className: statusPillClass(props.status) }, props.text != null ? props.text : statusLabel(props.status)) }
  function Tag(props) { return h('span', { className: 'dkw-tag' }, props.children) }
  function Avatar(props) {
    var name = String(props.name || '?').trim()
    var seed = String(props.id || name)
    var cls = ['a', 'b', 'c', 'd', 'e'][Math.abs(hashStr(seed)) % 5]
    return h('span', { className: 'dkw-avatar dkw-avatar-' + cls + (props.large ? ' dkw-avatar-lg' : ''), title: props.title || name }, name.slice(0, 1).toUpperCase())
  }
  function hashStr(s) { var h = 0; for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0; return h }

  // Modal dialog: closes on mask click / Escape.
  function Modal(props) {
    var modalRef = useRef(null)
    useEffect(function () {
      if (!props.focusCancel) return
      var node = modalRef.current
      var previous = document.activeElement
      function containTab(e) {
        if (e.key !== 'Tab') return
        var buttons = node.querySelectorAll('button:not(:disabled),select:not(:disabled),input:not(:disabled),textarea:not(:disabled)')
        if (!buttons.length) { e.preventDefault(); return }
        var first = buttons[0], last = buttons[buttons.length - 1]
        if (!node.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus()
        }
      }
      document.addEventListener('keydown', containTab)
      return function () {
        document.removeEventListener('keydown', containTab)
        if (previous && previous !== document.body && previous.isConnected) previous.focus()
        else if (props.returnFocus && props.returnFocus.current) props.returnFocus.current.focus()
      }
    }, [props.focusCancel])
    // Hold focus while all buttons are disabled, then re-anchor it if the restored row disappeared.
    var canClose = !!props.onClose
    useEffect(function () {
      if (!props.focusCancel) return
      var node = modalRef.current
      if (canClose) node.querySelector('[data-cancel]').focus()
      else node.focus({ preventScroll: true })
    }, [props.focusCancel, canClose])
    useEffect(function () {
      function onKey(e) { if (e.key === 'Escape' && props.onClose) props.onClose() }
      document.addEventListener('keydown', onKey)
      return function () { document.removeEventListener('keydown', onKey) }
    }, [props.onClose])
    return h('div', { className: 'dkw-modal-mask', onMouseDown: function (e) { if (e.target === e.currentTarget && props.onClose) props.onClose() } },
      h('div', { ref: modalRef, tabIndex: -1, className: 'dkw-modal' + (props.wide ? ' dkw-modal-wide' : ''), role: 'dialog', 'aria-modal': true, 'aria-label': props.title },
        h('div', { className: 'dkw-modal-head' },
          h('h3', null, props.title),
          h('button', { type: 'button', className: 'dkw-icon-btn', 'aria-label': tr('common.close'), disabled: !props.onClose, onClick: props.onClose }, '×')),
        props.children))
  }

  // Drawer detail panel (records open as a right-side sheet).
  function Drawer(props) {
    useEffect(function () {
      function onKey(e) { if (e.key === 'Escape' && props.onClose) props.onClose() }
      document.addEventListener('keydown', onKey)
      return function () { document.removeEventListener('keydown', onKey) }
    }, [props.onClose])
    return h('div', { className: 'dkw-drawer-mask', onMouseDown: function (e) { if (e.target === e.currentTarget && props.onClose) props.onClose() } },
      h('aside', { className: 'dkw-drawer', role: 'dialog', 'aria-modal': true },
        h('div', { className: 'dkw-drawer-head' },
          h('div', { className: 'dkw-row', style: { minWidth: 0 } }, props.icon, h('strong', { style: { fontSize: '13.5px' } }, props.title)),
          h('button', { type: 'button', className: 'dkw-icon-btn', 'aria-label': tr('common.close'), onClick: props.onClose }, '×')),
        h('div', { className: 'dkw-drawer-body' }, props.children)))
  }

  // Toast shown near the bottom of the screen, shared by every workbench surface.
  var toastListener = null
  var toastTimer = null
  function toast(message) {
    if (toastListener) toastListener(message)
  }

  function EmptyState(props) {
    return h('div', { className: 'dkw-empty' },
      h('div', { className: 'dkw-empty-ico' }, props.icon || '✦'),
      props.title && h('strong', null, props.title),
      h('p', null, props.children))
  }

  // Small counters used in navigation.
  function countPills(records) {
    var inbox = recordsByKind(records, 'inbox').filter(function (r) { return r.status !== 'closed' }).length
    var confirm = records.filter(function (r) { return r && (r.kind === 'decision' || r.kind === 'change') && r.status === 'pending' }).length
    var followup = recordsByKind(records, 'followup').filter(function (r) { return r.status === 'open' || r.status === 'waiting' || r.status === 'escalated' }).length
    return {
      'nav.inbox': inbox,
      'nav.confirm': confirm,
      'nav.followup': followup
    }
  }

  function windowStrip(h) {
    return h('div', { className: 'dkw-window-strip', 'data-window-drag': '', 'aria-hidden': true })
  }

  // ---- Workbench core -------------------------------------------------------
  function createWorkbench(React) {
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect

    function createWorkbenchStore() {
      var state = { records: [], trash: [], groups: [], groupsVersion: 1, loaded: false, loading: false, error: null, view: { name: 'dashboard' }, projectId: null, open: null, search: '', searchResults: null, query: '', toast: null }
      var listeners = new Set()
      function emit() { listeners.forEach(function (fn) { try { fn() } catch (_) {} }) }
      return {
        get: function () { return state },
        set: function (patch) { state = Object.assign({}, state, patch); emit() },
        subscribe: function (fn) { listeners.add(fn); return function () { listeners.delete(fn) } }
      }
    }

    function createApi(store) {
      var latestRefresh = 0
      function splitRecords(rows) {
        return {
          records: rows.filter(function (row) { return !row.deletedAt }),
          trash: rows.filter(function (row) { return row.deletedAt })
        }
      }
      async function refresh() {
        var ticket = ++latestRefresh
        store.set({ loading: true, error: null })
        try {
          var snap = await projectSnapshot({ includeDeleted: true })
          if (ticket !== latestRefresh) return store.get().records
          var lists = splitRecords(snap.records)
          store.set({
            records: lists.records, trash: lists.trash, groups: snap.groups, groupsVersion: snap.groupsVersion,
            loaded: true, loading: false, error: null
          })
          return lists.records
        } catch (err) {
          if (ticket !== latestRefresh) return store.get().records
          store.set({ loading: false, error: err && err.message || String(err) })
          throw err
        }
      }
      async function mutate(op, payload) {
        try {
          var res = await projectCall(op, payload)
          return res
        } catch (err) {
          // Optimistic refresh on conflict: message says "期望 N，当前 M".
          if (err && (err.code === 'VERSION_CONFLICT' || /版本/.test(err.message || ''))) {
            await refresh().then(function () { toast(tr('common.conflict')) }, function () { toast(tr('error.load')) })
            err.notified = true
          }
          throw err
        }
      }
      // The write is committed before the follow-up snapshot. Do not invite a second
      // create on a failed reload; the workbench keeps a separate stale-data banner.
      async function writeRecord(op, payload) {
        var result = await mutate(op, payload)
        var saved = result && result.record
        if (saved) {
          var records = store.get().records.concat(store.get().trash)
          var index = records.findIndex(function (r) { return r.id === saved.id })
          if (index < 0) records.push(saved)
          else if (records[index].version <= saved.version) records[index] = saved
          store.set(splitRecords(records))
        }
        await refresh().catch(function () { /* refresh stored the error for retry */ })
        return saved
      }
      async function groupMutate(op, payload, expectedGroupsVersion) {
        var body = Object.assign({}, payload || {}, {
          groupsVersion: expectedGroupsVersion === undefined
            ? normalizeGroupsVersion(store.get().groupsVersion)
            : normalizeGroupsVersion(expectedGroupsVersion),
          requestId: groupRequestId(op)
        })
        try {
          var res = await projectCall(op, body)
          try {
            await refresh()
          } catch (_) {
            // The write already succeeded; use its response so local state is not stale.
            if (res && Array.isArray(res.groups) && res.groupsVersion >= store.get().groupsVersion) {
              var changes = new Map(asArray(res.movedProjects).map(function (p) { return [p.id, p] }))
              store.set({
                records: store.get().records.map(function (record) {
                  var moved = changes.get(record.id)
                  if (!moved || moved.version <= record.version) return record
                  // An intermediate write may contain unseen edits. Keep the stale
                  // version in that case so the next update cannot overwrite them.
                  return Object.assign({}, record, { groupId: moved.groupId,
                    version: moved.version === record.version + 1 ? moved.version : record.version })
                }),
                groups: normalizeGroups(res.groups),
                groupsVersion: normalizeGroupsVersion(res.groupsVersion),
                loading: false
              })
            }
          }
          return res
        } catch (err) {
          if (isGroupConflict(err)) {
            await refresh().then(function () { toast(tr('group.conflict')) }, function () { toast(tr('error.load')) })
            err.notified = true
          }
          throw err
        }
      }
      function find(id) { return asArray(store.get().records).find(function (r) { return r && r.id === id }) }
      function setView(view, projectId) {
        store.set({ view: view, projectId: projectId === undefined ? store.get().projectId : projectId })
      }
      var api = {
        store: store, refresh: refresh, mutate: mutate, find: find, setView: setView,
        async create(kind, record) {
          var payload = Object.assign({ kind: kind }, record || {})
          if (kind === 'project' || kind === 'contact' || kind === 'inbox') delete payload.projectId
          return writeRecord('create', { record: payload })
        },
        async update(record, patch, options) {
          // Partial metadata updates need a merge. The project form
          // has already merged the full metadata, including intentional removals.
          var body = Object.assign({}, patch)
          if (patch && patch.meta !== undefined && !(options && options.replaceMeta)) body.meta = Object.assign({}, metaOf(record), patch.meta)
          // Never send status through update for stateful kinds.
          if (body.status !== undefined && STATUSES[record.kind] && body.status !== record.status) delete body.status
          return writeRecord('update', { id: record.id, version: record.version, record: body })
        },
        async transition(record, status) {
          return writeRecord('transition', { id: record.id, version: record.version, status: status })
        },
        async convert(record, kind, projectId, extraRecord) {
          return writeRecord('convert', { id: record.id, version: record.version, kind: kind, projectId: projectId, record: extraRecord || {} })
        },
        async projectDelete(project, confirmTitle, expectedRecordCount, requestId) {
          var result
          try {
            result = await projectCall('projectDelete', { id: project.id, version: project.version,
              confirmTitle: confirmTitle, expectedRecordCount: expectedRecordCount, requestId: requestId })
          } catch (err) {
            if (err.code === 'VERSION_CONFLICT' || err.code === 'NOT_FOUND' || err.code === 'INVALID_STATUS') {
              err.stale = true
              await refresh().catch(function () { /* stale-data banner */ })
            }
            throw err
          }
          var state = store.get()
          function keep(r) { return r.id !== project.id && r.projectId !== project.id }
          store.set({ records: state.records.filter(keep), trash: state.trash.filter(keep), searchResults: state.searchResults && state.searchResults.filter(keep),
            projectId: state.projectId === project.id ? null : state.projectId })
          await refresh().catch(function () { /* deletion committed; retry only the refresh */ })
          return result
        },
        async restore(record, requestId) {
          if (record.kind !== 'task' && record.kind !== 'milestone') throw new Error('not supported')
          return writeRecord(record.kind + 'Restore', { id: record.id, version: record.version, requestId: requestId })
        },
        async remove(record, requestId) {
          if (record.kind === 'task' || record.kind === 'milestone') {
            var op = record.kind + 'Delete'
            return writeRecord(op, { id: record.id, version: record.version, requestId: requestId || groupRequestId(op) })
          }
          // Other records can only be closed or paused.
          if (record.kind === 'inbox') return this.transition(record, record.status === 'closed' ? 'open' : 'closed')
          if (STATUSES[record.kind]) return this.transition(record, STATUSES[record.kind][0] === 'active' ? 'paused' : 'closed')
          throw new Error('not supported')
        },
        async search(query) {
          if (!String(query || '').trim()) { store.set({ searchResults: null, query: '' }); return [] }
          var records = await projectSearch(query)
          store.set({ searchResults: records, query: query })
          return records
        },
        async groupCreate(title) {
          return groupMutate('groupCreate', { title: title })
        },
        async groupRename(id, title, groupsVersion) {
          return groupMutate('groupRename', { id: id, title: title }, groupsVersion)
        },
        async groupDelete(id, groupsVersion, options) {
          var expected = options && options.expectedProjectIds || store.get().records.filter(function (p) {
            return p.kind === 'project' && p.groupId === id
          }).map(function (p) { return p.id })
          var body = { id: id, expectedProjectIds: expected }
          if (options && options.targetGroupId) body.targetGroupId = options.targetGroupId
          if (options && options.newGroupTitle) body.newGroupTitle = options.newGroupTitle
          return groupMutate('groupDelete', body, groupsVersion)
        },
        async groupReorder(groupIds, groupsVersion) {
          return groupMutate('groupReorder', { groupIds: groupIds }, groupsVersion)
        }
      }
      api.moveProject = async function (record, groupId) {
        return api.update(record, { groupId: groupId || '' })
      }
      return api
    }

    // Resolve the owner avatars etc.; records may arrive out of order.
    function useStore(store) {
      var snap = React.useSyncExternalStore(store.subscribe, store.get, store.get)
      return snap
    }

    // ---- Record lists -------------------------------------------------------
    // Both the picker and drag preview follow opTransition. The host rechecks on save.
    var taskDropTargets = { todo: ['doing', 'done'], doing: ['todo', 'review', 'done'], review: ['done'], done: ['todo'] }
    function StatusSelect(props) {
      var record = props.record
      var options = STATUSES.task.filter(function (s) { return s === record.status || taskDropTargets[record.status].includes(s) })
      return h(Select, {
        small: true, value: record.status, options: options.map(function (s) { return { value: s, label: statusLabel(s) } }),
        disabled: props.disabled, ariaLabel: props.ariaLabel,
        onChange: function (next) { if (next !== record.status) props.onTransition(record, next) }
      })
    }

    // One compact row in any list.
    function RecordRow(props) {
      var rec = props.record
      var records = props.records
      var owner = rec.ownerId ? contactName(records, rec.ownerId) : ''
      var sub = recordSubtitle(rec, records)
      return h('div', { className: 'dkw-itemrow', role: 'button', tabIndex: 0, onClick: function () { props.onOpen(rec) }, onKeyDown: function (e) { if (e.key === 'Enter') props.onOpen(rec) } },
        props.leading,
        h('div', { className: 'dkw-item-main' },
          h('div', { className: 'dkw-item-title' },
            h('span', { className: 'dkw-ellipsis' }, kindTitle(rec)),
            hasMetaPriority(rec) && h('span', { className: priorityPillClass(metaOf(rec).priority) }, metaOf(rec).priority),
            props.pill !== false && h(Pill, { status: rec.status })),
          sub && h('div', { className: 'dkw-item-sub' }, sub),
          rec.detail && h('div', { className: 'dkw-item-detail' }, rec.detail)),
        props.trailing)
    }

    // ---- Project edit merge ------------------------------------------------
    // Project edits merge field by field against the store's latest record. Base is the
    // snapshot the form opened with, mine is the current draft, latest is the refreshed
    // store record. Only fields actually changed in the draft are ever sent.
    var MAX_PROJECT_MERGE_RETRIES = 2
    var PROJECT_MERGE_FIELD_KEYS = ['title', 'detail', 'ownerId', 'due', 'members', 'groupId']

    function stableMergeString(value) {
      if (value === undefined) return 'u'
      if (value === null) return 'n'
      if (Array.isArray(value)) return '[' + value.map(stableMergeString).join(',') + ']'
      if (typeof value === 'object') {
        return '{' + Object.keys(value).filter(function (k) { return value[k] !== undefined }).sort().map(function (k) {
          return JSON.stringify(k) + ':' + stableMergeString(value[k])
        }).join(',') + '}'
      }
      return typeof value + ':' + JSON.stringify(value)
    }

    function sameMergeValue(a, b) { return stableMergeString(a) === stableMergeString(b) }

    function normalizeProjectMeta(meta) {
      var out = {}
      var src = isRecord(meta) ? meta : {}
      Object.keys(src).forEach(function (k) {
        if (src[k] === undefined) return
        if (k === 'priority' && src[k] === '') return
        if (k === 'tags' && Array.isArray(src[k]) && src[k].length === 0) return
        out[k] = Array.isArray(src[k]) ? src[k].slice() : src[k]
      })
      return out
    }

    function projectDraftFromForm(form, groupId) {
      return {
        title: String(form.title || '').trim(),
        detail: String(form.detail || '').trim() || null,
        ownerId: form.ownerId || null,
        due: form.due || null,
        meta: normalizeProjectMeta(form.meta),
        members: asArray(form.members).slice(),
        groupId: groupId || ''
      }
    }

    function projectDraftFromRecord(rec, groups, rawGroupId) {
      var form = formFromRecord(rec)
      return projectDraftFromForm(form, rawGroupId ? (rec.groupId || '') : projectGroupId(rec, groups))
    }

    function mergeProjectEdit(base, mine, latest, resolved, latestVersion) {
      resolved = resolved || {}
      var patch = {}
      var conflicts = []
      function shouldWrite(key, original, draft, current) {
        var choice = resolved[key]
        // Adopting their value discards our edit. Only subsequent local changes
        // relative to that value can turn it back into a write.
        if (choice && choice.action === 'theirs') {
          original = choice.theirs
          choice = null
        }
        if (sameMergeValue(draft, current)) return false
        if (!choice && sameMergeValue(draft, original)) return false
        if (choice ? choice.version === latestVersion && sameMergeValue(choice.theirs, current)
                   : sameMergeValue(current, original)) return true
        conflicts.push({ key: key, base: original, mine: draft, theirs: current, version: latestVersion })
        return false
      }

      PROJECT_MERGE_FIELD_KEYS.forEach(function (key) {
        if (shouldWrite(key, base[key], mine[key], latest[key])) patch[key] = mine[key]
      })
      var metaKeys = new Set(Object.keys(base.meta).concat(Object.keys(mine.meta), Object.keys(latest.meta)))
      Object.keys(resolved).forEach(function (key) { if (key.startsWith('meta.')) metaKeys.add(key.slice(5)) })
      metaKeys.forEach(function (k) {
        if (!shouldWrite('meta.' + k, base.meta[k], mine.meta[k], latest.meta[k])) return
        if (!patch.meta) patch.meta = Object.assign({}, latest.meta)
        if (mine.meta[k] === undefined) delete patch.meta[k]
        else patch.meta[k] = mine.meta[k]
      })
      return { patch: patch, conflicts: conflicts }
    }

    function projectFieldLabel(key) {
      var labels = { title: 'field.title', detail: 'field.detail', ownerId: 'field.owner', due: 'field.due', members: 'space.members', groupId: 'group.projectGroup' }
      if (labels[key]) return tr(labels[key])
      if (key.indexOf('meta.') === 0) {
        var mk = key.slice(5)
        var metaLabels = { priority: 'field.priority', tags: 'field.tags', code: 'project.code', projectKind: 'project.kind', location: 'project.location', goal: 'project.goal', phase: 'project.phase', hiddenModules: 'nav.custom' }
        return metaLabels[mk] ? tr(metaLabels[mk]) : mk
      }
      return key
    }

    function formatMergeValue(key, value, records, groups) {
      if (key === 'groupId') {
        if (!value) return tr('group.ungrouped')
        var group = groups.find(function (g) { return g.id === value })
        return group ? group.title : String(value)
      }
      if (key === 'ownerId' || key === 'members') {
        var ids = key === 'members' ? asArray(value) : (value ? [value] : [])
        if (!ids.length) return tr('form.none')
        return ids.map(function (id) {
          var contact = records.find(function (r) { return r && r.id === id })
          return contact ? (contact.title || id) : id
        }).join(', ')
      }
      if (value === undefined || value === null || value === '') return tr('form.none')
      if (key === 'due') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
        var instant = new Date(value)
        if (!Number.isFinite(instant.getTime())) return String(value)
        var seconds = String(instant.getSeconds()).padStart(2, '0')
        var fraction = instant.getMilliseconds() ? '.' + String(instant.getMilliseconds()).padStart(3, '0') : ''
        return fmtTime(value) + ':' + seconds + fraction
      }
      if (key === 'meta.projectKind') return tr('project.kind.' + value)
      if (key === 'meta.hiddenModules') return asArray(value).map(kindLabel).join(', ')
      if (Array.isArray(value)) return value.map(function (v) { return typeof v === 'object' ? JSON.stringify(v) : String(v) }).join(', ')
      if (typeof value === 'object') return JSON.stringify(value)
      return String(value)
    }

    function isProjectMergeConflict(error) {
      if (!error) return false
      var code = error.code || ''
      if (code === 'VERSION_CONFLICT' || code === 'GROUP_VERSION_CONFLICT') return true
      return /版本/.test(String(error.message || ''))
    }

    // A form modal for creating / editing a record. Kinds decide the visible fields.
    function RecordForm(props) {
      var records = props.records
      var editing = props.editing || null
      var groups = normalizeGroups(props.groups)
      var [kind, setKind] = useState(props.kind || (editing && editing.kind) || 'task')
      var [projectId, setProjectId] = useState(props.defaultProjectId || (editing && editing.projectId) || '')
      var initialGroupId = editing ? editing.groupId || '' : ''
      if (!editing && typeof props.defaultGroupId === 'string' && groups.some(function (g) { return g.id === props.defaultGroupId })) initialGroupId = props.defaultGroupId
      var [groupId, setGroupId] = useState(initialGroupId)
      var [form, setForm] = useState(function () {
        var draft = formFromRecord(editing, props.defaultProjectId, props.defaultParentId)
        if (!editing && kind === 'task' && props.defaultMilestoneId) draft.meta.milestoneId = props.defaultMilestoneId
        return draft
      })
      var setMeta = setMetaFactory(setForm)
      var [busy, setBusy] = useState(false)
      var [err, setErr] = useState('')
      var [conflicts, setConflicts] = useState([])
      var [resolved, setResolved] = useState({})
      var conflictPanel = useRef(null)
      useEffect(function () {
        if (conflicts.length && !busy && conflictPanel.current) {
          conflictPanel.current.focus({ preventScroll: true })
          conflictPanel.current.scrollIntoView({ block: 'nearest' })
        }
      }, [conflicts, busy])
      var activeKind = editing ? editing.kind : kind
      var milestoneOptions = activeKind === 'task' ? recordsByKind(records, 'milestone')
        .filter(function (m) { return m.projectId === projectId }).sort(byDueAsc)
        .map(function (m) { return { value: m.id, label: m.title + ' · ' + statusLabel(m.status) } }) : []
      // An untouched group follows a migration. An explicit destination must never
      // be silently dropped or replaced when another editor deletes that group.
      var groupChoice = resolved.groupId
      var followsGroup = activeKind === 'project' && editing && (groupChoice ? groupChoice.action === 'theirs' && groupId === groupChoice.theirs : groupId === initialGroupId)
      function missingDestination(directory) {
        return activeKind === 'project' && !followsGroup && !!groupId && !directory.some(function (g) { return g.id === groupId })
      }
      var needsGroup = missingDestination(groups)
      var effectiveGroupId = followsGroup ? projectGroupId(props.api.find(editing.id) || editing, groups) : groupId
      function selectGroup(nextId) {
        // A live move may have changed the picker since the editor opened.
        // Compare a new choice to the group the editor actually saw.
        if (followsGroup && effectiveGroupId !== groupId) {
          setResolved(function (r) {
            return Object.assign({}, r, { groupId: { action: 'theirs', theirs: effectiveGroupId } })
          })
        }
        setGroupId(nextId)
      }

      function setField(key, value) { setForm(function (f) { return Object.assign({}, f, { [key]: value }) }) }
      function selectDue(day) {
        // Returning to the displayed day undoes the edit, including after adopting
        // another editor's precise timestamp. Only a new day gets an end-of-day time.
        var anchor = resolved.due?.action === 'theirs' ? resolved.due.theirs : editing?.due
        setField('due', day && day === dateOnly(anchor) ? anchor : isoFromInput(day, true))
      }

      // Changing the create kind resets kind-specific meta fields.
      function changeKind(next) {
        setKind(next)
        setForm(function (f) { return Object.assign({}, f, { kind: next, status: DEFAULT_STATUS[next] || 'open', meta: {}, milestoneCleared: false }) })
      }

      // Apply a resolved field value to whatever control the draft uses for it.
      function applyMergeField(key, value) {
        if (key === 'groupId') { setGroupId(typeof value === 'string' ? value : ''); return }
        if (key.indexOf('meta.') === 0) {
          var mk = key.slice(5)
          setForm(function (f) {
            var nextMeta = Object.assign({}, f.meta || {})
            if (value === undefined) delete nextMeta[mk]
            else nextMeta[mk] = Array.isArray(value) ? value.slice() : value
            return Object.assign({}, f, { meta: nextMeta })
          })
          return
        }
        if (key === 'members') {
          setForm(function (f) { return Object.assign({}, f, { members: asArray(value).slice() }) })
          return
        }
        setForm(function (f) {
          var patch = {}
          patch[key] = value == null ? '' : value
          return Object.assign({}, f, patch)
        })
      }

      // "保留我的" and "重新填写" both pin the field to the latest version the user
      // just saw; if latest moves again the pin is stale and the field conflicts again.
      function resolveMergeConflict(conflict, action) {
        var key = conflict.key
        if (action === 'theirs') applyMergeField(key, conflict.theirs)
        if (action === 'reenter') applyMergeField(key, conflict.base)
        setResolved(function (r) {
          var next = Object.assign({}, r)
          next[key] = { action: action, version: conflict.version, theirs: conflict.theirs }
          return next
        })
        setConflicts(function (list) { return (list || []).filter(function (c) { return c.key !== key }) })
        setErr('')
      }

      // Project edits never send untouched fields. They merge the draft against the
      // refreshed store record, and on a version conflict refresh, re-merge and retry
      // a bounded number of times before asking the user to confirm.
      async function submitProjectEdit() {
        function mergeGroupsNow() {
          var s = props.api && props.api.store && typeof props.api.store.get === 'function' ? props.api.store.get() : null
          return normalizeGroups(s && s.groups || props.groups)
        }
        var draft = projectDraftFromForm(form, groupId)
        var base = projectDraftFromRecord(editing, [], true)
        var latest = props.api.find(editing.id) || editing
        var retries = 0
        while (true) {
          var mergeGroups = mergeGroupsNow()
          if (missingDestination(mergeGroups)) return
          var merged = mergeProjectEdit(base, draft, projectDraftFromRecord(latest, mergeGroups, false), resolved, latest.version)
          if (merged.conflicts.length) {
            setConflicts(merged.conflicts)
            setErr(tr(retries ? 'merge.changedAgain' : 'merge.conflictNotice'))
            return
          }
          if (retries > MAX_PROJECT_MERGE_RETRIES) {
            setConflicts([])
            setErr(tr('merge.retryLimit'))
            return
          }
          if (!Object.keys(merged.patch).length) {
            setConflicts([])
            props.onSaved(latest)
            return
          }
          try {
            var updated = await props.api.update(latest, merged.patch, { replaceMeta: true })
            setConflicts([])
            props.onSaved(updated)
            return
          } catch (error) {
            if (!isProjectMergeConflict(error)) throw error
            var fresh = props.api.find(editing.id)
            if (!fresh) throw error
            latest = fresh
            retries += 1
          }
        }
      }

      async function submit(e) {
        if (e && e.preventDefault) e.preventDefault()
        if (busy || needsGroup) return
        var title = String(form.title || '').trim()
        if (!title) { setErr(tr('form.titleRequired')); return }
        if (PROJECT_BOUND.indexOf(activeKind) >= 0 && !projectId) { setErr(tr('field.project')); return }
        setBusy(true); setErr('')
        try {
          if (editing && activeKind === 'project') {
            await submitProjectEdit()
            return
          }
          var meta = Object.assign({}, form.meta || {})
          if (activeKind === 'meeting' && form.actionText !== undefined) {
            var prior = asArray(meta.actionItems || meta.actions)
            meta.actionItems = form.actionText.split('\n').map(s => s.trim()).filter(Boolean).map(title => prior.find(a => a.title === title) || { title, ownerId: form.ownerId || undefined, status: 'pending' })
          }
          // priority is always a string meta field; drop empties.
          if (meta.priority === '') delete meta.priority
          if (Array.isArray(meta.tags) && meta.tags.length === 0) delete meta.tags
          var record = {
            title: title,
            detail: String(form.detail || '').trim() || undefined,
            ownerId: form.ownerId || undefined,
            due: form.due || undefined,
            meta: Object.keys(meta).length ? meta : undefined
          }
          if (projectId && PROJECT_BOUND.includes(activeKind)) record.projectId = projectId
          if (form.matterId) record.matterId = form.matterId
          if (activeKind === 'project') record.groupId = effectiveGroupId || ''
          if (activeKind === 'project' && Array.isArray(form.members) && form.members.length) record.members = form.members
          if (activeKind === 'task') {
            if (form.parentId) record.parentId = form.parentId
            if (Array.isArray(form.dependsOn) && form.dependsOn.length) record.dependsOn = form.dependsOn
          }
          if (editing) {
            var patch = { title: title, detail: record.detail == null ? null : record.detail, ownerId: form.ownerId || null }
            if (projectId && PROJECT_BOUND.includes(activeKind)) patch.projectId = projectId
            if (form.matterId !== undefined) patch.matterId = form.matterId || null
            // The picker displays days, but the host may hold a precise instant.
            if (dateOnly(form.due) !== dateOnly(editing.due)) patch.due = record.due || null
            if (activeKind === 'task') { patch.parentId = form.parentId || null; patch.dependsOn = Array.isArray(form.dependsOn) ? form.dependsOn : [] }
            if (Object.keys(meta).length || Object.keys(metaOf(editing)).length) patch.meta = meta
            var updated = await props.api.update(editing, patch)
            props.onSaved(updated)
          } else {
            var created = await props.api.create(activeKind, record)
            props.onSaved(created)
          }
        } catch (error) {
          if (activeKind === 'project' && groupId && /groupId/.test(error.message || '')) {
            await props.api.refresh().catch(function () {})
            if (missingDestination(props.api.store.get().groups)) return
          }
          setErr(error && error.message || String(error))
        } finally { setBusy(false) }
      }

      var projectOptions = [{ value: '', label: tr('form.none') }].concat(activeProjects(records).map(function (p) { return { value: p.id, label: p.title || p.id } }))
      var groupOptions = [{ value: '', label: tr('group.ungrouped') }].concat(groups.map(function (g) { return { value: g.id, label: g.title } }))
      if (needsGroup) groupOptions.unshift({ value: groupId, label: tr('group.missing') })
      var ownerOptions = [{ value: '', label: tr('form.noOwner') }].concat(contacts(records).map(function (c) { return { value: c.id, label: c.title || c.id } }))
      var parentOptions = [{ value: '', label: tr('form.none') }].concat(recordsByKind(records, 'task').filter(function (t) { return !editing || t.id !== editing.id }).sort(byUpdatedDesc).map(function (t) { return { value: t.id, label: (t.title || t.id) + (t.projectId && t.projectId !== projectId ? ' · ' + projectName(records, t.projectId) : '') } }))
      var dependsOptions = recordsByKind(records, 'task').filter(function (t) { return (!projectId || t.projectId === projectId) && (!editing || t.id !== editing.id) })
      var kindOptions = (props.kinds || ['task', 'matter', 'requirement', 'issue', 'risk', 'activity', 'asset', 'milestone', 'delivery', 'decision', 'change', 'followup', 'log', 'meeting', 'report', 'contact', 'inbox', 'project', 'rule']).map(function (k) { return { value: k, label: kindLabel(k) } })

      return h(Modal, { title: editing ? tr('form.edit', { kind: kindLabel(activeKind) }) : (props.title || tr('form.new', { kind: kindLabel(activeKind) })), onClose: busy ? undefined : props.onClose },
        h('form', { onSubmit: submit, 'aria-busy': busy },
          h('fieldset', { disabled: busy, className: 'dkw-stack', style: { gap: '11px', border: 0, margin: 0, padding: 0, minWidth: 0 } },
          !editing && h(Field, { label: tr('field.kind') }, h(Select, { value: kind, options: kindOptions, onChange: changeKind, disabled: props.kinds && props.kinds.length === 1 })),
          h(Field, { label: tr('field.title') }, h(TextInput, { value: form.title, autoFocus: true, maxLength: 200, placeholder: tr('title.placeholder'), onChange: function (v) { setField('title', v) } })),
          h('div', { className: 'dkw-form-grid' },
            PROJECT_BOUND.indexOf(activeKind) >= 0 && h(Field, { label: tr('field.project') }, h(Select, { value: projectId, options: projectOptions, onChange: function (id) {
              if (activeKind === 'task' && id !== projectId && form.meta.milestoneId) {
                setMeta('milestoneId', null)
                setField('milestoneCleared', true)
              }
              setProjectId(id)
            }, disabled: !!props.fixedProject })),
            activeKind !== 'contact' && h(Field, { label: tr('field.owner') }, h(Select, { value: form.ownerId || '', options: ownerOptions, onChange: function (v) { setField('ownerId', v) } })),
            activeKind !== 'contact' && h(Field, { label: tr('field.due') }, h(TextInput, { type: 'date', value: dateOnly(form.due), onChange: selectDue })),
            (activeKind === 'contact') && h(Field, { label: tr('field.role') }, h(TextInput, { value: form.meta.role || '', onChange: function (v) { setMeta('role', v) } })),
            (activeKind === 'contact') && h(Field, { label: tr('field.company') }, h(TextInput, { value: form.meta.company || '', onChange: function (v) { setMeta('company', v) } })),
            (activeKind === 'contact') && h(Field, { label: tr('field.email') }, h(TextInput, { value: form.meta.email || '', onChange: function (v) { setMeta('email', v) } })),
            (activeKind === 'contact') && h(Field, { label: tr('field.phone') }, h(TextInput, { value: form.meta.phone || '', onChange: function (v) { setMeta('phone', v) } })),
            (activeKind !== 'contact') && h(Field, { label: tr('field.priority') }, h(Select, { value: form.meta.priority || '', options: [
              { value: '', label: tr('form.none') }, { value: 'P0', label: tr('tag.priorityP0') }, { value: 'P1', label: tr('tag.priorityP1') }, { value: 'P2', label: tr('tag.priorityP2') }, { value: 'P3', label: tr('tag.priorityP3') }
            ], onChange: function (v) { setMeta('priority', v) } })),
            (activeKind !== 'contact') && h(Field, { label: tr('field.tags') }, h(TextInput, { value: asArray(form.meta.tags).join(', '), placeholder: tr('tags.placeholder'), onChange: function (v) { setMeta('tags', parseTags(v)) } })),
            activeKind === 'task' && h(Field, { label: kindLabel('milestone') }, h(Select, {
              ariaLabel: kindLabel('milestone'), value: form.meta.milestoneId || '', disabled: !projectId,
              options: [{ value: '', label: tr('orbit.loose') }].concat(milestoneOptions),
              onChange: function (id) { setMeta('milestoneId', id || null); setField('milestoneCleared', false) }
            }), form.milestoneCleared && h('small', { role: 'status' }, tr('orbit.cleared')),
            projectId && !milestoneOptions.length && h('small', null, tr('orbit.noOptions'))),
            activeKind === 'task' && h(Field, { label: tr('task.parent') }, h(Select, { value: form.parentId || '', options: parentOptions, onChange: function (v) { setField('parentId', v) } })),
            activeKind === 'task' && h(Field, { label: tr('task.depends'), span: true }, h('div', { className: 'dkw-row dkw-row-wrap' },
              (form.dependsOn || []).map(function (id) { return h('span', { key: keyOf(id), className: 'dkw-chip' }, taskTitle(records, id), h('button', { type: 'button', className: 'dkw-chip-remove', onClick: function () { setField('dependsOn', (form.dependsOn || []).filter(function (x) { return x !== id })) } }, '×')) }),
              h(Select, { small: true, value: '', options: [{ value: '', label: tr('depends.placeholder') }].concat(dependsOptions.map(function (t) { return { value: t.id, label: t.title || t.id } })), onChange: function (v) { if (v && (form.dependsOn || []).indexOf(v) < 0) setField('dependsOn', (form.dependsOn || []).concat([v])) } }))),
            activeKind === 'asset' && h(Field, { label: tr('asset.link'), span: true }, h(TextInput, { value: form.meta.link || '', onChange: function (v) { setMeta('link', v) } })),
            (activeKind === 'meeting' || activeKind === 'report' || activeKind === 'log') && h(Field, { label: tr('log.meetingAttendees'), span: true }, h(TextInput, { value: asArray(form.meta.attendees).map(function (a) { return typeof a === 'string' ? contactName(records, a) : (a && a.name) || '' }).join(', '), placeholder: tr('log.meetingAttendees'), onChange: function (v) { setMeta('attendees', v.split(/[,，]/).map(function (s) { return s.trim() }).filter(Boolean).map(function (name) { var found = contacts(records).find(function (c) { return (c.title || '').toLowerCase() === name.toLowerCase() }); return found ? found.id : name })) } })),
            activeKind === 'meeting' && h(Field, { label: tr('log.actionItems'), span: true }, h(TextArea, { value: form.actionText ?? actionItemsToText(form.meta.actionItems || form.meta.actions), rows: 3, placeholder: tr('log.actionAdd'), onChange: v => setField('actionText', v) })),
            activeKind === 'log' && h(Field, { label: lang === 'zh' ? '实际工时（小时）' : 'Hours worked' }, h(TextInput, { type:'number', value: form.meta.hours ?? '', onChange: v => setMeta('hours', v) })),
            PROJECT_BOUND.includes(activeKind) && activeKind !== 'matter' && h(Field, { label: kindLabel('matter') }, h(Select, { value: form.matterId ?? editing?.matterId ?? '', options: [{value:'',label:tr('form.none')}].concat(records.filter(r => r.kind==='matter' && r.projectId===projectId && r.status==='open').map(r => ({value:r.id,label:r.title}))), onChange: v => setField('matterId',v) })),
            activeKind === 'project' && h(Field,{label:tr('nav.custom'),span:true},h('div',{className:'dkw-row dkw-row-wrap'},MORE_KINDS.map(k=>h('label',{key:k},h('input',{type:'checkbox',checked:!asArray(form.meta.hiddenModules).includes(k),onChange:e=>setMeta('hiddenModules',e.target.checked?asArray(form.meta.hiddenModules).filter(x=>x!==k):asArray(form.meta.hiddenModules).concat(k))}),kindLabel(k))))),

            activeKind === 'project' && h(Field, { label: tr('group.projectGroup'), span: true }, h(Select, {
              value: effectiveGroupId, ariaLabel: tr('group.projectGroup'),
              options: groupOptions,
              onChange: selectGroup
            })),
            activeKind === 'project' && h(Field, { label: tr('project.code'), span: true }, h(TextInput, { value: form.meta.code || '', onChange: function (v) { setMeta('code', v) } })),
            activeKind === 'project' && h(Field, { label: tr('project.kind') }, h(Select, { value: form.meta.projectKind || 'delivery', options: [
              { value: 'delivery', label: tr('project.kind.delivery') }, { value: 'internal', label: tr('project.kind.internal') }, { value: 'research', label: tr('project.kind.research') }, { value: 'marketing', label: tr('project.kind.marketing') }, { value: 'custom', label: tr('project.kind.custom') }
            ], onChange: function (v) { setMeta('projectKind', v) } })),
            activeKind === 'project' && h(Field, { label: tr('project.location') }, h(TextInput, { value: form.meta.location || '', onChange: function (v) { setMeta('location', v) } })),
            activeKind === 'project' && h(Field, { label: tr('project.phase') }, h(TextInput, { value: form.meta.phase || '', onChange: v => setMeta('phase', v) })),
            activeKind === 'project' && h(Field, { label: tr('project.goal'), span: true }, h(TextArea, { value: form.meta.goal || '', rows: 2, onChange: v => setMeta('goal', v) })),
            activeKind === 'project' && h(Field, { label: tr('space.members'), span: true }, h(MemberPicker, { records: records, value: form.members || [], onChange: function (v) { setField('members', v) } })),
            activeKind !== 'contact' && h(Field, { label: tr('field.detail'), span: true }, h(TextArea, { value: form.detail || '', placeholder: tr('detail.placeholder'), onChange: function (v) { setField('detail', v) } }))
          ),
          Object.keys(resolved).filter(function (key) { return resolved[key].action === 'reenter' }).map(function (key) {
            return h('div', { key: key, role: 'status', className: 'dkw-muted' }, projectFieldLabel(key) + ' — ' + tr('merge.reenterHint'))
          }),
          !conflicts.length && !err && !needsGroup && Object.values(resolved).some(function (choice) { return choice.version != null }) &&
            h('div', { role: 'status', className: 'dkw-muted' }, tr('merge.saveAgain')),
          conflicts.length > 0 && h('div', { ref: conflictPanel, tabIndex: -1, className: 'dkw-merge-conflict', role: 'alert' },
            h('div', { className: 'dkw-merge-title' }, tr('merge.conflictTitle')),
            conflicts.map(function (c) {
              return h('div', { key: c.key, className: 'dkw-merge-row', 'data-conflict-field': c.key },
                h('strong', null, projectFieldLabel(c.key)),
                h('div', { className: 'dkw-merge-values' },
                  h('span', null, tr('merge.base') + ': ' + formatMergeValue(c.key, c.base, records, groups)),
                  h('span', null, tr('merge.mine') + ': ' + formatMergeValue(c.key, c.mine, records, groups)),
                  h('span', null, tr('merge.theirs') + ': ' + formatMergeValue(c.key, c.theirs, records, groups))),
                h('div', { className: 'dkw-row dkw-row-wrap' },
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { resolveMergeConflict(c, 'mine') } }, tr('merge.keepMine')),
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { resolveMergeConflict(c, 'theirs') } }, tr('merge.useTheirs')),
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { resolveMergeConflict(c, 'reenter') } }, tr('merge.reenter'))))
            })),
          needsGroup && h('div', { role: 'alert', style: { color: 'var(--wb-red)' } }, tr('group.reselect')),
          err && h('div', { role: 'status', className: 'dkw-tag', style: { color: 'var(--wb-red)' } }, err),
          h('div', { className: 'dkw-modal-foot' },
            h('button', { type: 'button', className: 'dkw-btn', disabled: busy, onClick: props.onClose }, tr('form.cancel')),
            h('button', { type: 'submit', className: 'dkw-btn dkw-btn-primary', disabled: busy || needsGroup }, busy ? tr('form.saving') : tr('form.save'))
          )
        )))
    }

    function setMetaFactory(setForm) {
      return function (key, value) { setForm(function (f) { return Object.assign({}, f, { meta: Object.assign({}, f.meta || {}, { [key]: value }) }) }) }
    }

    function formFromRecord(rec, defaultProjectId, defaultParentId) {
      if (!rec) return { title: '', detail: '', ownerId: '', due: '', meta: {}, parentId: defaultParentId || '', dependsOn: [], members: [] }
      var meta = metaOf(rec)
      return {
        title: rec.title || '', detail: rec.detail || '', ownerId: rec.ownerId || '',
        due: rec.due || '',
        meta: Object.assign({}, meta), parentId: rec.parentId || '',
        dependsOn: asArray(rec.dependsOn).slice(), members: asArray(rec.members).slice()
      }
    }

    function actionItemsToText(items) {
      return asArray(items).map(function (it) { return typeof it === 'string' ? it : (it && (it.title || it.text || it.name)) || '' }).filter(Boolean).join('\n')
    }

    function taskTitle(records, id) { var t = asArray(records).find(function (r) { return r && r.id === id }); return t ? (t.title || t.id) : id }

    // Contact multi-select with chips.
    function MemberPicker(props) {
      var records = props.records
      var all = contacts(records).filter(function (c) { return props.value.indexOf(c.id) < 0 })
      return h('div', { className: 'dkw-row dkw-row-wrap' },
        asArray(props.value).map(function (id) {
          return h('span', { key: keyOf(id), className: 'dkw-chip' }, contactName(records, id), h('button', { type: 'button', className: 'dkw-chip-remove', 'aria-label': tr('common.remove'), onClick: function () { props.onChange(props.value.filter(function (x) { return x !== id })) } }, '×'))
        }),
        all.length > 0 && h(Select, { small: true, value: '', options: [{ value: '', label: props.placeholder || tr('member.placeholder') }].concat(all.map(function (c) { return { value: c.id, label: c.title || c.id } })), onChange: function (v) { if (v) props.onChange(props.value.concat([v])) } }))
    }

    // ---- Activity model -----------------------------------------------------
    // Everything "recent" in the workspace is derived from record timestamps and kind.
    function activityFeed(records, limit) {
      var items = []
      asArray(records).forEach(function (r) {
        if (!r || r.kind === 'contact' || r.kind === 'project') return
        items.push({ record: r, at: r.createdAt || r.updatedAt })
      })
      items.sort(function (a, b) { return Date.parse(b.at || '') - Date.parse(a.at || '') })
      return limit ? items.slice(0, limit) : items
    }

    // ---- Per-view renderers -------------------------------------------------
    // Dashboard: metrics + progress + my todos + confirmations and follow-ups + activity.
    function DashboardView(props) {
      var records = props.records
      var api = props.api
      var counts = countPills(records)
      var active = activeProjects(records)
      var todo = recordsByKind(records, 'task').filter(function (t) { return t.status !== 'done' }).sort(byDueAsc).slice(0, 6)
      var pending = records.filter(function (r) { return r && (r.kind === 'decision' || r.kind === 'change') && r.status === 'pending' }).sort(byUpdatedDesc)
      var followups = recordsByKind(records, 'followup').filter(function (f) { return f.status !== 'closed' })
      var nearest = followups.slice().sort(function (a, b) { return String(a.due || '9999').localeCompare(String(b.due || '9999')) })[0]
      var feed = activityFeed(records, 6)
      function metric(label, value, icon, view) {
        return h('button', { type: 'button', className: 'dkw-metric', onClick: function () { api.setView({ name: view }) } },
          h('span', { className: 'dkw-metric-ico' }, NavIcon(view)), h('small', null, label), h('b', null, String(value)))
      }
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' },
              h('h1', null, tr('ws.title')),
              h('small', null, tr('ws.subtitle', { date: fmtDate(new Date().toISOString()) })))),
          h('div', { className: 'dkw-metrics' },
            metric(tr('ws.metrics.activeProjects'), active.length, 'projects', 'projects'),
            metric(tr('ws.metrics.todo'), recordsByKind(records, 'task').filter(function (t) { return t.status !== 'done' }).length, 'tasks', 'tasks'),
            metric(tr('ws.metrics.confirm'), pending.length, 'confirm', 'confirm'),
            metric(tr('ws.metrics.followup'), followups.length, 'followup', 'followup')),
          !active.length && !records.length
            ? h('div', { className: 'dkw-card' }, h(EmptyState, { icon: '◈', title: tr('ws.emptyTitle') }, tr('ws.emptyDesc')),
                h('div', { style: { display: 'flex', justifyContent: 'center' } }, h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew('project') } }, tr('ws.create'))))
            : h('div', { className: 'dkw-grid' },
              h('div', { className: 'dkw-stack' },
                h('div', { className: 'dkw-card' },
                  h('h2', null, h('span', { className: 'dkw-grow' }, tr('ws.progress')),
                    h('button', { type: 'button', className: 'dkw-btn dkw-btn-ghost dkw-btn-sm', onClick: function () { api.setView({ name: 'projects' }) } }, tr('ws.allProjects') + ' →')),
                  active.length
                    ? active.map(function (p) { return h(ProjectRow, { key: p.id, record: p, records: records, onOpen: props.onOpenProject, onOpenRecord: props.onOpenRecord }) })
                    : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none'))),
                h('div', { className: 'dkw-card' },
                  h('h2', null, h('span', { className: 'dkw-grow' }, tr('ws.todo')),
                    h('button', { type: 'button', className: 'dkw-btn dkw-btn-ghost dkw-btn-sm', onClick: function () { api.setView({ name: 'tasks' }) } }, tr('ws.viewAll') + ' →')),
                  todo.length
                    ? todo.map(function (t) { return h(RecordRow, { key: t.id, record: t, records: records, onOpen: props.onOpenRecord }) })
                    : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none')))),
              h('div', { className: 'dkw-stack' },
                h('div', { className: 'dkw-card' },
                  h('h2', null, tr('ws.brief')),
                  h('p', { style: { margin: '0 0 8px', fontSize: '12.5px' } }, tr('ws.brief.text', { pending: pending.length, followup: followups.length })),
                  nearest && h('p', { style: { margin: '0 0 10px', fontSize: '12.5px' } }, tr('ws.brief.more', { title: nearest.title || '' })),
                  !pending.length && !followups.length && h('p', { style: { margin: '0 0 10px', fontSize: '12.5px', color: 'var(--wb-muted)' } }, tr('ws.brief.none')),
                  h('div', { className: 'dkw-row' },
                    h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { api.setView({ name: 'confirm' }) } }, tr('nav.confirm')),
                    h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { api.setView({ name: 'followup' }) } }, tr('nav.followup')))),
                h('div', { className: 'dkw-card' },
                  h('h2', null, h('span', { className: 'dkw-grow' }, tr('ws.activity')),
                    h('button', { type: 'button', className: 'dkw-btn dkw-btn-ghost dkw-btn-sm', onClick: function () { api.setView({ name: 'reports' }) } }, tr('ws.more') + ' →')),
                  feed.length
                    ? feed.map(function (it) { return h(RecordRow, { key: it.record.id, record: it.record, records: records, onOpen: props.onOpenRecord }) })
                    : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none')))))))
    }

    // One project line with progress derived from its tasks.
    function ProjectRow(props) {
      var p = props.record
      var records = props.records
      var tasks = recordsByKind(records, 'task').filter(function (t) { return t.projectId === p.id })
      var done = tasks.filter(function (t) { return t.status === 'done' }).length
      var pct = tasks.length ? Math.round(done / tasks.length * 100) : 0
      return h('div', { className: 'dkw-itemrow', role: 'button', tabIndex: 0, onClick: function () { props.onOpen(p) }, onKeyDown: function (e) { if (e.key === 'Enter') props.onOpen(p) } },
        h('span', { className: 'dkw-proj-dot' }),
        h('div', { className: 'dkw-item-main' },
          h('div', { className: 'dkw-item-title' }, h('span', { className: 'dkw-ellipsis' }, p.title || p.id), h(Pill, { status: p.status })),
          h('div', { className: 'dkw-item-sub' },
            p.ownerId && h('span', null, tr('space.owner') + ' ' + contactName(records, p.ownerId)),
            h('span', null, kindLabel('task') + ' ' + done + '/' + tasks.length))),
        h('div', { style: { width: '92px', flex: 'none' } }, h('div', { className: 'dkw-progress', title: pct + '%' }, h('span', { style: { width: pct + '%' } }))))
    }

    // One managed project row: open, move to another group, archive or restore.
    function ManagedProjectRow(props) {
      var p = props.record
      var records = props.records
      var archived = p.status === 'archived'
      var tasks = recordsByKind(records, 'task').filter(function (t) { return t.projectId === p.id })
      var done = tasks.filter(function (t) { return t.status === 'done' }).length
      var pct = tasks.length ? Math.round(done / tasks.length * 100) : 0
      return h('div', { className: 'dkw-itemrow dkw-proj-managed' + (props.dragging ? ' dkw-dragging' : '') },
        h('span', {
          className: 'dkw-drag-handle', draggable: !props.disabled,
          title: tr('group.dragProject'), 'aria-label': tr('group.dragProject'),
          onDragStart: function (e) { props.onDragStart(e, p) }, onDragEnd: props.onDragEnd
        }, '⋮⋮'),
        h('button', { type: 'button', className: 'dkw-proj-open', onClick: function () { props.onOpen(p) } },
          h('span', { className: 'dkw-proj-dot' }),
          h('div', { className: 'dkw-item-main' },
            h('div', { className: 'dkw-item-title' }, h('span', { className: 'dkw-ellipsis' }, p.title || p.id), h(Pill, { status: p.status })),
            h('div', { className: 'dkw-item-sub' },
              p.ownerId && h('span', null, tr('space.owner') + ' ' + contactName(records, p.ownerId)),
              h('span', null, kindLabel('task') + ' ' + done + '/' + tasks.length),
              props.originLabel && h('span', { className: 'dkw-archive-origin' }, props.originLabel))),
          h('div', { className: 'dkw-proj-progress' }, h('div', { className: 'dkw-progress', title: pct + '%' }, h('span', { style: { width: pct + '%' } })))),
        h('div', { className: 'dkw-proj-actions' },
          h(Select, {
            small: true, value: props.groupId, options: props.groupOptions, disabled: props.disabled,
            ariaLabel: tr('group.projectGroup') + ' · ' + p.title,
            onChange: function (v) { if (v !== props.groupId) return props.onMove(p, v) }
          }),
          h('button', {
            type: 'button', className: 'dkw-btn dkw-btn-sm' + (archived ? '' : ' dkw-btn-ghost'), disabled: props.disabled,
            onClick: function () { return props.onToggleArchive(p) }
          }, archived ? tr('group.restore') : tr('group.archive')),
          archived && h('button', {
            type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-danger', disabled: props.disabled,
            'aria-label': tr('project.delete') + ' · ' + p.title, onClick: function () { props.onDelete(p) }
          }, tr('project.delete'))))
    }

    // Projects list: group management, project moves, archive/restore and drag reorder.
    function ProjectsView(props) {
      var records = props.records
      var groups = normalizeGroups(props.groups)
      var all = projectRecords(records)
      var activeCount = all.filter(function (p) { return p.status !== 'archived' }).length
      var archivedCount = all.length - activeCount
      var [busyOp, setBusyOp] = useState('')
      var busyRef = useRef(false)
      var [dragGroupId, setDragGroupId] = useState(null)
      var [dragProjectId, setDragProjectId] = useState(null)
      var [dropTarget, setDropTarget] = useState(null)
      var dragRef = useRef(null)
      var addGroupRef = useRef(null)
      var [dialog, setDialog] = useState(null)
      var [groupTitle, setGroupTitle] = useState('')
      var [dialogErr, setDialogErr] = useState('')
      var [dialogBusy, setDialogBusy] = useState(false)
      var [pageCollapsed, setPageCollapsed] = useState(function () {
        var saved = readCollapsePrefs(PAGE_COLLAPSE_KEY)
        return Object.assign({}, saved, { __archive__: saved.__archive__ !== false })
      })
      var [archiveQuery, setArchiveQuery] = useState('')
      var [archiveGroup, setArchiveGroup] = useState('__all__')
      var archiveRef = useRef(null)
      function showArchive() {
        if (pageCollapsed.__archive__) togglePageGroup('__archive__')
        // Wait for the expanded contents to take up space before scrolling.
        setTimeout(function () {
          var section = archiveRef.current
          if (!section) return
          section.scrollIntoView({ block: 'start' })
          section.querySelector('input').focus({ preventScroll: true })
        }, 0)
      }
      var busy = !!busyOp || dialogBusy
      var groupOptions = [{ value: '', label: tr('group.ungrouped') }].concat(groups.map(function (g) { return { value: g.id, label: g.title } }))

      var indexedProjects = projectsByGroup(all, groups)
      var archivedProjects = all.filter(function (p) { return p.status === 'archived' })
      var archiveGroups = [{ value: '__all__', label: tr('group.allGroups') }].concat(groupOptions)
      var selectedArchiveGroup = indexedProjects.has(archiveGroup) ? archiveGroup : '__all__'
      var archiveNeedle = archiveQuery.trim().toLowerCase()
      var visibleArchived = archivedProjects.filter(function (p) {
        if (selectedArchiveGroup !== '__all__' && (indexedProjects.has(p.groupId) ? p.groupId : '') !== selectedArchiveGroup) return false
        if (!archiveNeedle) return true
        return String(p.title || '').toLowerCase().indexOf(archiveNeedle) >= 0
          || String(p.id || '').toLowerCase().indexOf(archiveNeedle) >= 0
      })
      function projectsFor(gid) {
        return indexedProjects.get(gid).filter(function (p) { return p.status !== 'archived' })
      }
      function isPageCollapsed(collapseKey) { return !!pageCollapsed[collapseKey] }
      function togglePageGroup(collapseKey) {
        var next = Object.assign({}, pageCollapsed)
        next[collapseKey] = !pageCollapsed[collapseKey]
        setPageCollapsed(next)
        writeCollapsePrefs(PAGE_COLLAPSE_KEY, next)
      }
      function originName(p) {
        var gid = projectGroupId(p, groups)
        var found = gid && groups.find(function (g) { return g.id === gid })
        return tr('group.originGroup', { group: found ? found.title : tr('group.ungrouped') })
      }
      function clearDrag() {
        dragRef.current = null
        setDragGroupId(null)
        setDragProjectId(null)
        setDropTarget(null)
      }
      function runOp(key, fn, okKey) {
        if (busyRef.current) return Promise.resolve()
        busyRef.current = true
        setBusyOp(key)
        return Promise.resolve().then(fn).then(function (res) {
          if (okKey) toast(tr(okKey))
          return res
        }).catch(function (err) {
          if (!err || !err.notified) toast(err && err.message || String(err))
        }).then(function () {
          busyRef.current = false
          setBusyOp('')
          clearDrag()
        })
      }
      function moveGroupBy(id, delta) {
        var ids = groups.map(function (g) { return g.id })
        var from = ids.indexOf(id)
        var to = from + delta
        if (from < 0 || to < 0 || to >= ids.length || busyRef.current) return
        var next = ids.slice()
        next.splice(to, 0, next.splice(from, 1)[0])
        return runOp('reorder:' + id, function () { return props.api.groupReorder(next) }, 'group.reordered')
      }
      function dropSide(e, targetId, drag) {
        if (drag.type !== 'group') return 'into'
        if (e && e.currentTarget && Number.isFinite(e.clientY)) {
          var rect = e.currentTarget.getBoundingClientRect()
          return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
        }
        var ids = groups.map(function (g) { return g.id })
        return ids.indexOf(drag.id) < ids.indexOf(targetId) ? 'after' : 'before'
      }
      function dropGroupOn(targetId, drag, side) {
        if (!targetId || !drag || drag.id === targetId) { clearDrag(); return }
        var next = groups.map(function (g) { return g.id })
        var from = next.indexOf(drag.id)
        if (from < 0 || !next.includes(targetId)) { clearDrag(); return }
        next.splice(from, 1)
        var to = next.indexOf(targetId) + (side === 'after' ? 1 : 0)
        if (from === to) { clearDrag(); return }
        next.splice(to, 0, drag.id)
        return runOp('reorder:' + drag.id, function () { return props.api.groupReorder(next, drag.version) }, 'group.reordered')
      }
      function moveProjectTo(project, targetId) {
        if (!project) { clearDrag(); return }
        var target = targetId || ''
        if (projectGroupId(project, groups) === target) { clearDrag(); return }
        return runOp('move:' + project.id, function () { return props.api.moveProject(project, target) }, 'group.moved')
      }
      function toggleArchive(project) {
        var archive = project.status !== 'archived'
        return runOp('status:' + project.id, function () { return props.api.transition(project, archive ? 'archived' : 'active') }, archive ? 'group.archived' : 'group.restored')
      }
      function startDrag(e, type, id) {
        if (busyRef.current) { if (e && e.preventDefault) e.preventDefault(); return }
        dragRef.current = { type: type, id: id, version: props.api.store.get().groupsVersion,
          project: type === 'project' ? all.find(function (p) { return p.id === id }) : null }
        if (type === 'group') setDragGroupId(id)
        else setDragProjectId(id)
        if (e && e.dataTransfer) {
          try {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', type + ':' + id)
          } catch (_) {}
        }
      }
      function zoneOver(e, targetId) {
        var drag = dragRef.current
        if (!drag) return
        if (drag.type === 'group' && (!targetId || drag.id === targetId)) return
        if (e && e.preventDefault) e.preventDefault()
        if (e && e.dataTransfer) { try { e.dataTransfer.dropEffect = 'move' } catch (_) {} }
        var side = dropSide(e, targetId, drag)
        if (!dropTarget || dropTarget.id !== targetId || dropTarget.side !== side) setDropTarget({ id: targetId, side: side })
      }
      function zoneLeave(e, targetId) {
        if (!e || !dropTarget || dropTarget.id !== targetId) return
        var rel = e.relatedTarget
        if (rel && e.currentTarget && e.currentTarget.contains && e.currentTarget.contains(rel)) return
        setDropTarget(null)
      }
      function zoneDrop(e, targetId) {
        var drag = dragRef.current
        if (!drag) return
        if (drag.type === 'group') {
          if (!targetId) return
          if (e && e.preventDefault) e.preventDefault()
          return dropGroupOn(targetId, drag, dropSide(e, targetId, drag))
        }
        if (drag.type === 'project') {
          if (e && e.preventDefault) e.preventDefault()
          return moveProjectTo(drag.project, targetId)
        }
      }
      function openProjectDelete(project) {
        if (busyRef.current || project.status !== 'archived') return
        setDialog({ mode: 'projectDelete', project: project, confirmation: '', requestId: groupRequestId('projectDelete'),
          count: records.concat(props.trash).filter(function (r) { return r.projectId === project.id }).length })
        setDialogErr('')
      }
      async function deleteProject() {
        if (busyRef.current || dialog.stale || dialog.confirmation !== dialog.project.title) return
        busyRef.current = true
        setDialogBusy(true); setDialogErr('')
        try {
          await props.api.projectDelete(dialog.project, dialog.confirmation, dialog.count, dialog.requestId)
          setDialog(null)
          toast(tr('project.deleted'))
        } catch (err) {
          if (err.stale) setDialog(Object.assign({}, dialog, { stale: true }))
          setDialogErr(err.stale ? tr('project.deleteStale') : err.message || String(err))
        } finally {
          busyRef.current = false
          setDialogBusy(false)
        }
      }
      function openDialog(mode, group) {
        if (busyRef.current) return
        var members = mode === 'delete' ? indexedProjects.get(group.id) : []
        setDialog({
          mode: mode, group: group || null,
          expectedProjectIds: members.map(function (p) { return p.id }),
          archived: members.filter(function (p) { return p.status === 'archived' }).length,
          destinations: groupOptions.filter(function (o) { return !group || o.value !== group.id }),
          destination: '',
          groupsVersion: normalizeGroupsVersion(props.api.store.get().groupsVersion)
        })
        setGroupTitle(mode === 'rename' && group ? group.title : '')
        setDialogErr('')
      }
      function closeDialog() {
        if (dialogBusy) return
        setDialog(null)
        setDialogErr('')
      }
      async function submitDialog(e) {
        if (e && e.preventDefault) e.preventDefault()
        if (!dialog || dialogBusy) return
        var mode = dialog.mode
        if (mode === 'delete') {
          var target = dialog.group
          if (!target || dialog.stale) return
          var transfer = { expectedProjectIds: dialog.expectedProjectIds }
          if (dialog.destination === '__new') {
            var name = groupTitle.trim()
            if (!name) { setDialogErr(tr('group.nameRequired')); return }
            if (groupNameTaken(name, null)) { setDialogErr(tr('group.nameTaken')); return }
            transfer.newGroupTitle = name
          } else transfer.targetGroupId = dialog.destination
          setDialogBusy(true); setDialogErr('')
          try {
            await props.api.groupDelete(target.id, dialog.groupsVersion, transfer)
            toast(tr('group.deleted'))
            setDialog(null)
          } catch (err) {
            if (isGroupConflict(err)) setDialog(Object.assign({}, dialog, { stale: true }))
            setDialogErr(isGroupConflict(err) ? tr('group.staleDialog') : (err && err.message || String(err)))
          } finally { setDialogBusy(false) }
          return
        }
        var title = String(groupTitle || '').trim()
        if (!title) { setDialogErr(tr('group.nameRequired')); return }
        if (groupNameTaken(title, dialog.group)) {
          setDialogErr(tr('group.nameTaken')); return
        }
        setDialogBusy(true); setDialogErr('')
        try {
          if (mode === 'create') {
            await props.api.groupCreate(title)
            toast(tr('group.created'))
          } else {
            await props.api.groupRename(dialog.group.id, title, dialog.groupsVersion)
            toast(tr('group.renamed'))
          }
          setDialog(null)
        } catch (err) {
          setDialogErr(isGroupConflict(err) ? tr('group.staleDialog') : (err && err.message || String(err)))
        } finally { setDialogBusy(false) }
      }
      function renderProjectRow(p) {
        var gid = projectGroupId(p, groups)
        return h(ManagedProjectRow, {
          key: p.id, record: p, records: records, groupId: gid, groupOptions: groupOptions, disabled: busy,
          dragging: dragProjectId === p.id,
          originLabel: p.status === 'archived' ? originName(p) : '',
          onOpen: props.onOpenProject,
          onMove: moveProjectTo,
          onToggleArchive: toggleArchive,
          onDelete: openProjectDelete,
          onDragStart: function (e, project) { startDrag(e, 'project', project.id) },
          onDragEnd: clearDrag
        })
      }
      function renderGroupCard(g, index) {
        var list = projectsFor(g.id)
        var collapsed = isPageCollapsed(g.id)
        var archivedInGroup = indexedProjects.get(g.id).length - list.length
        var cls = 'dkw-card dkw-group-card'
          + (dropTarget && dropTarget.id === g.id ? (dropTarget.side === 'into' ? ' dkw-drop' : ' dkw-insert-' + dropTarget.side) : '')
          + (dragGroupId === g.id ? ' dkw-dragging' : '')
        return h('section', {
          key: keyOf('g:' + g.id), className: cls, 'data-group-id': g.id,
          onDragOver: function (e) { zoneOver(e, g.id) },
          onDragLeave: function (e) { zoneLeave(e, g.id) },
          onDrop: function (e) { return zoneDrop(e, g.id) }
        },
          h('div', { className: 'dkw-group-head' },
            h('span', {
              className: 'dkw-drag-handle', draggable: !busy,
              title: tr('group.dragSort'), 'aria-label': tr('group.dragSort'),
              onDragStart: function (e) { startDrag(e, 'group', g.id) },
              onDragEnd: clearDrag
            }, '⋮⋮'),
            h('button', {
              type: 'button', className: 'dkw-icon-btn dkw-group-collapse',
              title: tr(collapsed ? 'group.expand' : 'group.collapse'),
              'aria-label': tr(collapsed ? 'group.expand' : 'group.collapse'),
              'aria-expanded': !collapsed,
              onClick: function () { togglePageGroup(g.id) }
            }, collapsed ? '▸' : '▾'),
            h('div', { className: 'dkw-group-title dkw-grow' },
              h('strong', null, g.title),
              h('span', { className: 'dkw-count' }, tr('group.activeCount', { count: list.length })),
              h('span', { className: 'dkw-count dkw-count-archived' }, tr('group.archivedCount', { count: archivedInGroup }))),
            h('div', { className: 'dkw-group-actions' },
              h('button', {
                type: 'button', className: 'dkw-icon-btn', title: tr('group.moveUp'), 'aria-label': tr('group.moveUp'),
                disabled: busy || index === 0, onClick: function () { return moveGroupBy(g.id, -1) }
              }, '↑'),
              h('button', {
                type: 'button', className: 'dkw-icon-btn', title: tr('group.moveDown'), 'aria-label': tr('group.moveDown'),
                disabled: busy || index === groups.length - 1, onClick: function () { return moveGroupBy(g.id, 1) }
              }, '↓'),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', disabled: busy, onClick: function () { openDialog('rename', g) } }, tr('group.rename')),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-danger', disabled: busy, onClick: function () { openDialog('delete', g) } }, tr('group.delete')),
              h('button', {
                type: 'button', className: 'dkw-btn dkw-btn-sm', disabled: busy,
                title: tr('group.newIn'), 'aria-label': tr('group.newIn'),
                onClick: function () { props.onNew('project', { defaults: { groupId: g.id } }) }
              }, '＋'))),
          h('div', { className: 'dkw-group-body' + (collapsed ? ' is-collapsed' : '') },
            list.length ? list.map(renderProjectRow) : h('div', { className: 'dkw-group-empty' }, tr('group.projectsEmpty'))))
      }
      function renderUngrouped() {
        var list = projectsFor('')
        var collapsed = isPageCollapsed('__ungrouped__')
        var archivedInGroup = indexedProjects.get('').length - list.length
        var cls = 'dkw-card dkw-group-card dkw-group-ungrouped' + (dropTarget && dropTarget.id === '' ? ' dkw-drop' : '')
        return h('section', {
          key: 'ungrouped', className: cls, 'data-group-id': '',
          onDragOver: function (e) { zoneOver(e, '') },
          onDragLeave: function (e) { zoneLeave(e, '') },
          onDrop: function (e) { return zoneDrop(e, '') }
        },
          h('div', { className: 'dkw-group-head' },
            h('span', { className: 'dkw-proj-dot dkw-dot-muted' }),
            h('button', {
              type: 'button', className: 'dkw-icon-btn dkw-group-collapse',
              title: tr(collapsed ? 'group.expand' : 'group.collapse'),
              'aria-label': tr(collapsed ? 'group.expand' : 'group.collapse'),
              'aria-expanded': !collapsed,
              onClick: function () { togglePageGroup('__ungrouped__') }
            }, collapsed ? '▸' : '▾'),
            h('div', { className: 'dkw-group-title dkw-grow' },
              h('strong', null, tr('group.ungrouped')),
              h('span', { className: 'dkw-count' }, tr('group.activeCount', { count: list.length })),
              h('span', { className: 'dkw-count dkw-count-archived' }, tr('group.archivedCount', { count: archivedInGroup }))),
            h('div', { className: 'dkw-group-actions' },
              h('button', {
                type: 'button', className: 'dkw-btn dkw-btn-sm', disabled: busy,
                onClick: function () { props.onNew('project', { defaults: { groupId: '' } }) }
              }, '＋ ' + tr('ws.newProject')))),
          h('div', { className: 'dkw-group-body' + (collapsed ? ' is-collapsed' : '') },
            list.length ? list.map(renderProjectRow) : h('div', { className: 'dkw-group-empty' },
              groups.length ? tr('group.noUngrouped') : tr('ws.emptyDesc'))))
      }
      function renderArchive() {
        if (!archivedCount) return null
        var collapsed = isPageCollapsed('__archive__')
        return h('section', {
          key: 'archive', ref: archiveRef, className: 'dkw-card dkw-archive-card', 'data-archive-section': ''
        },
          h('div', { className: 'dkw-group-head' },
            h('button', {
              type: 'button', className: 'dkw-icon-btn dkw-archive-toggle',
              title: tr(collapsed ? 'group.archiveExpand' : 'group.archiveCollapse'),
              'aria-label': tr(collapsed ? 'group.archiveExpand' : 'group.archiveCollapse'),
              'aria-expanded': !collapsed,
              onClick: function () { togglePageGroup('__archive__') }
            }, collapsed ? '▸' : '▾'),
            h('div', { className: 'dkw-group-title dkw-grow' },
              h('strong', null, tr('group.archivedTitle')),
              h('span', { className: 'dkw-count' }, String(archivedProjects.length))),
            h('small', { style: { fontSize: '11px', color: 'var(--wb-muted)' } }, tr('group.archivedSummary'))),
          h('div', { className: 'dkw-archive-body' + (collapsed ? ' is-collapsed' : '') },
            h('div', { className: 'dkw-archive-tools' },
              h(TextInput, {
                small: true, value: archiveQuery, placeholder: tr('group.searchArchived'), ariaLabel: tr('group.searchArchived'),
                onChange: function (v) { setArchiveQuery(v) }
              }),
              h(Select, {
                small: true, value: selectedArchiveGroup, options: archiveGroups, ariaLabel: tr('group.filterOrigin'),
                onChange: function (v) { setArchiveGroup(v) }
              })),
            visibleArchived.length
              ? visibleArchived.map(renderProjectRow)
              : h('div', { className: 'dkw-group-empty' }, tr('group.archivedNoMatch'))))
      }

      function groupNameTaken(name, current) {
        return name === MESSAGES.zh['group.ungrouped'] || name === MESSAGES.en['group.ungrouped'] ||
          groups.some(function (g) { return g.title === name && (!current || g.id !== current.id) })
      }
      var dialogEl = null
      if (dialog) {
        if (dialog.mode === 'projectDelete') {
          var project = dialog.project
          var locked = dialogBusy || !!dialog.stale
          dialogEl = h(Modal, { title: tr('project.deleteTitle'), onClose: dialogBusy ? null : closeDialog, focusCancel: true, returnFocus: addGroupRef },
            h('div', { className: 'dkw-stack', style: { gap: '12px' } },
              h('div', { style: { overflowWrap: 'anywhere' } },
                h('strong', { style: { whiteSpace: 'pre-wrap' } }, project.title),
                h('div', { className: 'dkw-muted' }, originName(project) + ' · ID: ' + project.id)),
              h('p', { style: { margin: 0, lineHeight: 1.6 } }, tr('project.deleteWarning', { count: dialog.count })),
              h(Field, { label: tr('project.confirmTitle') }, h(/[\r\n]/.test(project.title) ? 'textarea' : 'input', {
                className: 'dkw-input', value: dialog.confirmation, disabled: locked, autoComplete: 'off', spellCheck: false,
                'aria-label': tr('project.confirmTitle'), onChange: function (e) {
                  setDialog(Object.assign({}, dialog, { confirmation: e.target.value })); setDialogErr('')
                }
              })),
              dialogErr && h('div', { role: 'alert', style: { color: 'var(--wb-red)' } }, dialogErr),
              h('div', { className: 'dkw-modal-foot' },
                h('button', { type: 'button', className: 'dkw-btn', 'data-cancel': true, disabled: dialogBusy, onClick: closeDialog }, tr('form.cancel')),
                h('button', { type: 'button', className: 'dkw-btn dkw-btn-danger', disabled: locked || dialog.confirmation !== project.title,
                  onClick: deleteProject }, dialogBusy ? tr('project.deleting') : tr('project.delete')))))
        } else if (dialog.mode === 'delete') {
          var target = dialog.group
          var count = dialog.expectedProjectIds.length
          dialogEl = h(Modal, { title: tr('group.deleteTitle'), onClose: closeDialog, focusCancel: true, returnFocus: addGroupRef },
            h('div', { className: 'dkw-stack', style: { gap: '12px' } },
              h('p', { style: { margin: 0, fontSize: '13px', lineHeight: 1.6 } }, tr('group.deleteConfirm', { title: target.title, count: count, active: count - dialog.archived, archived: dialog.archived })),
              h(Field, { label: tr('group.destination') }, h(Select, {
                value: dialog.destination, disabled: dialogBusy || dialog.stale, ariaLabel: tr('group.destination'),
                options: dialog.destinations.concat([{ value: '__new', label: tr('group.new') }]),
                onChange: function (v) { setDialog(Object.assign({}, dialog, { destination: v })); setDialogErr('') }
              })),
              dialog.destination === '__new' && h(Field, { label: tr('group.titlePlaceholder') }, h(TextInput, {
                value: groupTitle, disabled: dialogBusy || dialog.stale, maxLength: 80, placeholder: tr('group.titlePlaceholder'), ariaLabel: tr('group.titlePlaceholder'),
                onChange: function (v) { setGroupTitle(v); setDialogErr('') }
              })),
              dialogErr && h('div', { role: 'alert', style: { color: 'var(--wb-red)' } }, dialogErr),
              h('div', { className: 'dkw-modal-foot' },
                h('button', { type: 'button', className: 'dkw-btn', 'data-cancel': true, disabled: dialogBusy, onClick: closeDialog }, tr('form.cancel')),
                h('button', { type: 'button', className: 'dkw-btn dkw-btn-danger', disabled: dialogBusy || dialog.stale, onClick: submitDialog }, dialogBusy ? tr('form.saving') : tr('group.delete')))))
        } else {
          dialogEl = h(Modal, { title: dialog.mode === 'create' ? tr('group.new') : tr('group.renameTitle'), onClose: closeDialog },
            h('form', { onSubmit: submitDialog, className: 'dkw-stack', style: { gap: '11px' } },
              h(Field, { label: tr('group.titlePlaceholder') }, h(TextInput, {
                value: groupTitle, autoFocus: true, maxLength: 80, placeholder: tr('group.titlePlaceholder'),
                onChange: function (v) { setGroupTitle(v); if (dialogErr) setDialogErr('') }
              })),
              dialogErr && h('div', { className: 'dkw-tag', style: { color: 'var(--wb-red)' } }, dialogErr),
              h('div', { className: 'dkw-modal-foot' },
                h('button', { type: 'button', className: 'dkw-btn', disabled: dialogBusy, onClick: closeDialog }, tr('form.cancel')),
                h('button', { type: 'submit', className: 'dkw-btn dkw-btn-primary', disabled: dialogBusy }, dialogBusy ? tr('form.saving') : tr('form.save')))))
        }
      }

      var hasAny = groups.length > 0 || all.length > 0
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' },
              h('h1', null, tr('nav.projects')),
              h('small', null, tr('projects.summary', { active: activeCount, archived: archivedCount, groups: groups.length }))),
            h('div', { className: 'dkw-actions-row' },
              archivedCount > 0 && h('button', { type: 'button', className: 'dkw-btn', onClick: showArchive }, tr('group.archivedTitle')),
              h('button', { ref: addGroupRef, type: 'button', className: 'dkw-btn', disabled: busy, onClick: function () { openDialog('create', null) } }, '＋ ' + tr('group.new')),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew('project') } }, tr('ws.newProject')))),
          hasAny
            ? h('div', { className: 'dkw-stack' },
                groups.length === 0 && h('div', { className: 'dkw-banner dkw-banner-info' }, tr('group.emptyDesc')),
                groups.map(renderGroupCard),
                renderUngrouped(),
                renderArchive())
            : h('div', { className: 'dkw-card' },
                h(EmptyState, { icon: '▦', title: tr('ws.emptyTitle') }, tr('group.emptyDesc')),
                h('div', { className: 'dkw-row dkw-row-wrap', style: { justifyContent: 'center', marginTop: '10px' } },
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew('project') } }, tr('ws.create')),
                  h('button', { type: 'button', className: 'dkw-btn', disabled: busy, onClick: function () { openDialog('create', null) } }, '＋ ' + tr('group.new')))),
          dialogEl))
    }

    // Tasks: board lanes for task, plus list alternatives for matter/delivery/milestone.
    function TasksView(props) {
      var records = props.records
      var api = props.api
      var [boardKind, setBoardKind] = useState('task')
      var [ownerFilter, setOwnerFilter] = useState('')
      var [viewMode, setViewMode] = useState('board') // board | list
      if (boardKind === 'milestone' || boardKind === 'matter' || boardKind === 'delivery') viewMode = 'list'
      var all = recordsByKind(records, boardKind)
      var filtered = ownerFilter ? all.filter(function (t) { return t.ownerId === ownerFilter }) : all
      var owners = contacts(records)
      var kindTabs = ['task', 'matter', 'delivery', 'milestone'].map(function (k) {
        return h('button', { key: keyOf(k), type: 'button', className: 'dkw-tab', 'aria-selected': boardKind === k, onClick: function () { setBoardKind(k) } }, kindLabel(k))
      })
      var ownerSelect = h(Select, { small: true, value: ownerFilter, options: [{ value: '', label: tr('task.ownerAll') }].concat(owners.map(function (c) { return { value: c.id, label: c.title || c.id } })), onChange: setOwnerFilter })
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('nav.tasks')), h('small', null, all.length + ' ' + kindLabel(boardKind))),
            h('div', { className: 'dkw-actions-row' },
              ownerSelect,
              boardKind === 'task' && h('div', { className: 'dkw-tabs' },
                h('button', { type: 'button', className: 'dkw-tab', 'aria-selected': viewMode === 'board', onClick: function () { setViewMode('board') } }, tr('task.board')),
                h('button', { type: 'button', className: 'dkw-tab', 'aria-selected': viewMode === 'list', onClick: function () { setViewMode('list') } }, tr('task.list'))),
              (boardKind === 'task' || boardKind === 'milestone') && h('button', { type: 'button', className: 'dkw-btn', onClick: function () { props.onTrash() } }, tr('task.trash')),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew(boardKind) } }, tr('form.new', { kind: kindLabel(boardKind) })))),
          h('div', { className: 'dkw-pager' }, kindTabs),
          boardKind === 'task' && viewMode === 'board'
            ? h(TaskBoard, { records: records, tasks: filtered, api: api, onOpen: props.onOpenRecord, onNew: props.onNew, onDelete: props.onDeleteTask })
            : h('div', { className: 'dkw-card', style: { padding: 0, overflow: 'hidden' } },
                filtered.length
                  ? h('div', { className: 'dkw-list', style: { padding: '6px' } }, filtered.slice().sort(boardKind === 'milestone' ? byDueAsc : byUpdatedDesc).map(function (t) { return h(RecordRow, { key: t.id, record: t, records: records, onOpen: props.onOpenRecord }) }))
                  : h(EmptyState, { icon: '☑' }, tr('common.none')))))
    }

    function TaskBoard(props) {
      var [optionsId, setOptionsId] = useState(null)
      var [expanded, setExpanded] = useState([])
      var [dragging, setDragging] = useState(null)
      var [dropLane, setDropLane] = useState(null)
      var [saving, setSaving] = useState([])
      var dragRef = useRef(null)
      var fromControl = useRef(false)
      var menuRef = useRef(null)
      useEffect(function () {
        if (menuRef.current) menuRef.current.scrollIntoView({ block: 'nearest' })
      }, [optionsId])
      var records = props.records
      var api = props.api
      var lanes = STATUSES.task
      var today = todayStr()
      var byId = new Map()
      var subgroups = new Map()
      records.forEach(function (r) {
        byId.set(r.id, r)
        if (r.kind !== 'task' || !r.parentId) return
        if (!subgroups.has(r.parentId)) subgroups.set(r.parentId, { items: [], done: 0 })
        var group = subgroups.get(r.parentId)
        group.items.push(r)
        if (r.status === 'done') group.done++
      })
      function lockReason(t) {
        if (byId.get(t.projectId)?.status === 'archived') return 'task.archived'
        if (byId.get(t.matterId)?.status === 'closed') return 'task.matterClosed'
        if (t.status === 'done' && byId.get(t.parentId)?.status === 'done') return 'task.parentDone'
        if (t.status === 'review') {
          var group = subgroups.get(t.id)
          if (group && group.done < group.items.length) return 'task.subtasksPending'
          if (asArray(t.dependsOn).some(function (id) { return byId.get(id)?.status !== 'done' })) return 'task.blockedReason'
        }
        return null
      }
      function locked(t) { return !!lockReason(t) || saving.includes(t.id) }
      async function changeStatus(t, next) {
        if (locked(t) || t.status === next) return
        setSaving(function (ids) { return ids.concat(t.id) })
        try { await api.transition(t, next) }
        catch (err) { if (!err.notified) toast(err.message) }
        finally { setSaving(function (ids) { return ids.filter(function (id) { return id !== t.id }) }) }
      }
      function clearDrag() {
        dragRef.current = null
        setDragging(null)
        setDropLane(null)
      }
      function startDrag(e, t) {
        if (locked(t) || fromControl.current) { e.preventDefault(); return }
        // Keep the original version even if a snapshot arrives during the drag.
        dragRef.current = t
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-dk-project-task', t.id)
        setOptionsId(null)
        setDragging(t)
      }
      function canDrop(t, lane) {
        return t && !locked(t) && taskDropTargets[t.status].includes(lane)
      }
      function closeOptions(e) {
        if (e) e.currentTarget.closest('.dkw-task-options').querySelector('[aria-expanded]').focus()
        setOptionsId(null)
      }
      return h('div', { className: 'dkw-board' },
        lanes.map(function (lane) {
          var items = props.tasks.filter(function (t) { return t.status === lane }).sort(byDueAsc)
          var available = canDrop(dragging, lane)
          var over = available && dropLane === lane
          return h('div', { key: lane, className: 'dkw-lane' + (over ? ' dkw-drop' : available ? ' dkw-available' : ''),
            onDragOver: function (e) {
              if (!canDrop(dragRef.current, lane)) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              if (dropLane !== lane) setDropLane(lane)
            },
            onDragLeave: function (e) {
              if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return
              setDropLane(function (current) { return current === lane ? null : current })
            },
            onDrop: function (e) {
              var task = dragRef.current
              if (!task) return
              e.preventDefault()
              clearDrag()
              if (canDrop(task, lane)) return changeStatus(task, lane)
            } },
            h('div', { className: 'dkw-lane-head' }, h('span', null, over ? tr('task.drop', { status: statusLabel(lane) }) : statusLabel(lane)), h('span', { className: 'dkw-count' }, String(items.length))),
            items.length === 0 && h('div', { className: 'dkw-muted', style: { fontSize: '11.5px', padding: '4px 2px' } }, tr('task.emptyCol')),
            items.map(function (t) {
              var group = subgroups.get(t.id)
              var showSubs = expanded.includes(t.id)
              var owner = contactName(records, t.ownerId)
              var blocked = blockedBy(t, records)
              var due = dateOnly(t.due)
              var overdue = due && due < today && t.status !== 'done'
              var reason = lockReason(t)
              var disabled = !!reason || saving.includes(t.id)
              return h('div', { key: t.id, className: 'dkw-card-item' + (dragging && dragging.id === t.id ? ' dkw-dragging' : ''),
                draggable: !disabled, 'aria-busy': saving.includes(t.id),
                onMouseDownCapture: function (e) { fromControl.current = !!e.target.closest('select,button:not(.dkw-task-name)') },
                onDragStart: function (e) { startDrag(e, t) }, onDragEnd: clearDrag },
                h('div', { className: 'dkw-task-head' },
                  h('button', { type: 'button', className: 'dkw-grow dkw-task-name', title: tr(disabled ? 'task.open' : 'task.drag'), onClick: function () { props.onOpen(t) } }, kindTitle(t)),
                  h('div', { className: 'dkw-task-options',
                    onBlur: function (e) { if (!e.currentTarget.contains(e.relatedTarget)) setOptionsId(null) },
                    onKeyDown: function (e) {
                      if (e.key !== 'Escape' || optionsId !== t.id) return
                      e.stopPropagation()
                      closeOptions(e)
                    } },
                    h('button', { type: 'button', className: 'dkw-icon-btn', 'aria-expanded': optionsId === t.id,
                      'aria-label': tr('task.more', { title: kindTitle(t) }), title: tr('task.more', { title: kindTitle(t) }),
                      onClick: function (e) { if (e) e.currentTarget.focus(); setOptionsId(optionsId === t.id ? null : t.id) } }, '⋯'),
                    optionsId === t.id && h('div', { ref: menuRef, className: 'dkw-task-menu', onMouseDown: function (e) { e.preventDefault() } },
                      h('button', { type: 'button', onClick: function (e) { closeOptions(e); props.onNew('task', t) } }, tr('task.subAdd')),
                      h('button', { type: 'button', className: 'dkw-btn-danger', onClick: function (e) { closeOptions(e); props.onDelete(t) } }, tr('task.delete'))))),
                h('div', { className: 'dkw-card-item-meta' },
                  h(StatusSelect, { record: t, disabled: disabled, ariaLabel: tr('task.changeStatus', { title: kindTitle(t) }), onTransition: changeStatus }),
                  owner && h('span', { className: 'dkw-task-owner', title: owner }, owner),
                  due && h('time', { dateTime: due, title: tr('field.due') + ' · ' + due, className: overdue ? 'dkw-pill dkw-pill-red' : '' },
                    (overdue ? tr('task.overdue') + ' ' : '') + (due.slice(0, 4) === today.slice(0, 4) ? due.slice(5) : due)),
                  hasMetaPriority(t) && h('span', { className: priorityPillClass(metaOf(t).priority) }, metaOf(t).priority),
                  group && h('button', { type: 'button', className: 'dkw-task-progress', 'aria-expanded': showSubs,
                    'aria-label': tr('task.subProgress', { done: group.done, total: group.items.length }),
                    onClick: function () { setExpanded(function (ids) { return ids.includes(t.id) ? ids.filter(function (id) { return id !== t.id }) : ids.concat(t.id) }) } },
                    h('span', { 'aria-hidden': true }, showSubs ? '▾' : '▸'), tr('task.subtasks') + ' ' + group.done + '/' + group.items.length),
                  reason && (reason !== 'task.blockedReason' || !blocked.length) && h('span', { className: 'dkw-muted' }, tr(reason)),
                  blocked.length > 0 && h('span', { className: 'dkw-pill dkw-pill-amber', title: blocked.map(function (id) { return byId.get(id).title }).join(', ') }, tr('task.blocked'))),
                group && showSubs && h('ul', { className: 'dkw-subtasks' }, group.items.sort(byDueAsc).map(function (s) {
                  return h('li', { key: s.id }, h('button', { type: 'button', className: 'dkw-subtask', 'data-status': s.status, onClick: function () { props.onOpen(s) } },
                    h('span', { title: statusLabel(s.status) }, s.status === 'done' ? '✓' : '·'), h('span', { className: 'dkw-ellipsis' }, s.title || s.id)))
                })))
            }))
        }))
    }

    // Contact list + create.
    function PeopleView(props) {
      var records = props.records
      var list = contacts(records)
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('people.title')), h('small', null, tr('people.count', { n: list.length }))),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew('contact') } }, '＋ ' + kindLabel('contact'))),
          list.length ? h('div', { className: 'dkw-grid' }, list.map(function (c) {
            var ownedProjects = projectRecords(records).filter(function (p) { return p.ownerId === c.id || asArray(p.members).indexOf(c.id) >= 0 })
            return h('div', { key: c.id, className: 'dkw-card' },
              h('div', { className: 'dkw-row', style: { marginBottom: '6px' } },
                h(Avatar, { id: c.id, name: c.title, large: true }),
                h('div', { className: 'dkw-grow' },
                  h('div', { style: { fontWeight: 650 } }, c.title || c.id),
                  h('div', { className: 'dkw-item-sub' }, [metaOf(c).role, metaOf(c).company, metaOf(c).email].filter(Boolean).join(' · ')))),
              h('div', { className: 'dkw-item-sub' }, ownedProjects.length ? ownedProjects.map(function (p) { return p.title || p.id }).join(' · ') : tr('people.unassigned')),
              h('div', { className: 'dkw-card-actions' }, h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onEdit(c) } }, tr('common.edit')), h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-ghost', onClick: function () { props.onOpenRecord(c) } }, tr('common.edit') + ' ›')))
          })) : h('div', { className: 'dkw-card' }, h(EmptyState, { icon: '◉' }, tr('people.empty')))))
    }

    // ---- record detail drawer content --------------------------------------
    function RecordDetail(props) {
      var rec = props.record
      var records = props.records
      var api = props.api
      var [busy, setBusy] = useState(false)
      var [note, setNote] = useState('')
      var [subtaskTitle, setSubtaskTitle] = useState('')
      var subs = subtasksOf(records, rec.id)
      var children = childrenOf(records, rec.id)
      var links = recordLinks(records, rec.id)
      var blocked = blockedBy(rec, records)
      var meta = metaOf(rec)
      var milestone = rec.kind === 'task' && meta.milestoneId && records.find(function (m) {
        return m.kind === 'milestone' && m.id === meta.milestoneId && rec.projectId === m.projectId
      })
      function run(promise) { return promise.catch(function (e) { toast(e.message) }) }
      async function addSubtask(e) {
        if (e && e.preventDefault) e.preventDefault()
        var t = subtaskTitle.trim()
        if (!t || busy) return
        setBusy(true)
        try {
          await api.create('task', { title: t, parentId: rec.id, projectId: rec.projectId, ownerId: rec.ownerId })
          setSubtaskTitle('')
        } catch (error) { toast(error.message) } finally { setBusy(false) }
      }
      var kind = rec.kind
      var propsChildren = [
        // header chips
        h('div', { key: 'chips', className: 'dkw-row dkw-row-wrap' },
          h('span', { className: statusPillClass(rec.status) }, statusLabel(rec.status)),
          h('span', { className: 'dkw-tag' }, kindLabel(kind)),
          rec.projectId && h('button', { key: 'proj', type: 'button', className: 'dkw-chip', onClick: function () { api.setView({ name: 'space' }, rec.projectId); props.onClose() } }, projectName(records, rec.projectId)),
          hasMetaPriority(rec) && h('span', { key: 'prio', className: priorityPillClass(meta.priority) }, meta.priority),
          asArray(meta.tags).map(function (t) { return h('span', { key: t, className: 'dkw-chip' }, '#' + t) })),
        h('div', { key: 'title', className: 'dkw-row' }, h('strong', { style: { fontSize: '15px', lineHeight: 1.4 } }, rec.title || tr('common.noneTitle'))),
        h('div', { key: 'meta', className: 'dkw-item-sub' },
          rec.ownerId && h('span', { className: 'dkw-row', style: { gap: '4px' } }, h(Avatar, { id: rec.ownerId, name: contactName(records, rec.ownerId) }), contactName(records, rec.ownerId)),
          rec.due && h('span', null, tr('field.due') + ' ' + fmtDate(rec.due)),
          h('span', null, tr('common.since', { time: fmtTime(rec.updatedAt) }))),
        rec.detail && h('p', { key: 'detail', style: { whiteSpace: 'pre-wrap' } }, rec.detail),
        STATUSES[kind] && h('div', { key: 'transitions', className: 'dkw-row dkw-row-wrap' },
          STATUSES[kind].map(function (s) {
            var disabled = s === rec.status || busy
            return h('button', { key: s, type: 'button', className: 'dkw-btn dkw-btn-sm' + (s === rec.status ? ' dkw-btn-primary' : ''), disabled: disabled, onClick: function () { setBusy(true); api.transition(rec, s).catch(function () {}).finally(function () { setBusy(false) }) } }, statusLabel(s))
          })),
        kind === 'task' && blocked.length > 0 && h('div', { key: 'blocked', className: 'dkw-tag', style: { color: 'var(--wb-amber)' } }, tr('task.blockedNow') + ' ' + blocked.map(function (b) { return taskTitle(records, b.id) }).join('、')),
        kind === 'task' && blocked.length === 0 && asArray(rec.dependsOn).length > 0 && h('div', { key: 'deps', className: 'dkw-tag' }, tr('task.depends') + '：' + asArray(rec.dependsOn).map(function (id) { return taskTitle(records, id) }).join('、')),
        kind === 'task' && rec.parentId && h('div', { key: 'parent', className: 'dkw-tag' }, tr('task.parent') + '：', h('button', { type: 'button', className: 'dkw-btn dkw-btn-ghost dkw-btn-sm', onClick: function () { props.onClose(); props.onOpenRecord(taskById(records, rec.parentId)) } }, taskTitle(records, rec.parentId))),
        milestone && h('div', { key: 'milestone', className: 'dkw-row' }, kindLabel('milestone'), h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onClose(); props.onOpenRecord(milestone) } }, milestone.title)),
        kind === 'task' && h('h4', { key: 'subh' }, tr('task.subtasks')),
        kind === 'task' && subs.map(function (s) {
          return h('div', { key: keyOf(s.id), className: 'dkw-row' },
            h('button', { type: 'button', className: 'dkw-subtask', 'data-status': s.status, onClick: function () { props.onClose(); props.onOpenRecord(s) } },
              h('span', null, s.status === 'done' ? '☑' : '☐'), h('span', { className: 'dkw-ellipsis' }, s.title || s.id)),
            h(Select, { small: true, value: s.status, options: STATUSES.task.map(function (x) { return { value: x, label: statusLabel(x) } }), onChange: function (next) { run(api.transition(s, next)) } }))
        }),
        kind === 'task' && h('form', { key: 'subform', onSubmit: addSubtask, className: 'dkw-row' },
          h(TextInput, { small: true, value: subtaskTitle, placeholder: tr('task.subPlaceholder'), onChange: setSubtaskTitle }),
          h('button', { type: 'submit', className: 'dkw-btn dkw-btn-sm', disabled: busy }, tr('task.subAdd'))),
        children.length > 0 && h('div', { key: 'children' },
          h('h4', null, tr('task.subtasks') + ' · ' + children.length),
          children.map(function (c) { return h('button', { key: keyOf(c.id), type: 'button', className: 'dkw-itemrow', onClick: function () { props.onClose(); props.onOpenRecord(c) } }, h('span', { className: 'dkw-grow' }, c.title || c.id, ' ', h(Pill, { status: c.status }))) })),
        links.length > 0 && h('div', { key: 'links' },
          h('h4', null, tr('record.links')),
          links.slice(0, 12).map(function (it) { return h('button', { key: keyOf(it.record.id), type: 'button', className: 'dkw-itemrow', onClick: function () { props.onClose(); props.onOpenRecord(it.record) } }, h('span', { className: 'dkw-grow' }, it.record.title || it.record.id), h(Pill, { status: it.record.status })) })),
        // meeting: attendees + action items + confirm extraction
        kind === 'meeting' && h('div', { key: 'meeting' },
          h('h4', null, tr('log.meetingAttendees')),
          h('div', { className: 'dkw-row dkw-row-wrap' }, asArray(meta.attendees).length ? asArray(meta.attendees).map(function (a) {
            return h('span', { key: keyOf(a), className: 'dkw-chip' }, typeof a === 'string' ? contactName(records, a) : (a.name || a.id || String(a)))
          }) : h('span', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none'))),
          h('h4', null, tr('log.actionItems')),
          h(MeetingActions, { h: h, record: rec, records: records, api: api })),
        h('div', { key: 'edit', className: 'dkw-row', style: { marginTop: '6px' } },
          h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onEdit(rec); props.onClose() } }, tr('common.edit')),
          (kind === 'task' || kind === 'milestone') && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-danger', disabled: busy || api.find(rec.projectId)?.status === 'archived', onClick: function () { props.onDelete(rec) } }, tr(kind + '.delete'))),
        note && h('div', { key: 'note', className: 'dkw-tag' }, note)
      ]
      return h(React.Fragment, null, propsChildren)
    }

    // Meeting action items: list + "confirm & create tasks" through the host's extract op.
    function MeetingActions(props) {
      var rec = props.record
      var records = props.records
      var api = props.api
      var meta = metaOf(rec)
      var items = asArray(meta.actions).length ? asArray(meta.actions) : asArray(meta.actionItems)
      var [busy, setBusy] = useState(false)
      var [results, setResults] = useState(null)
      async function confirmAll() {
        if (busy) return
        setBusy(true)
        try {
          var res = await projectCall('extract', { id: rec.id, actionItems: items, confirmed: true, actor: 'user' })
          setResults(res && (res.results || res.items) || [])
          toast(tr('log.extractResult', { n: res && res.counts ? (res.counts.created || 0) : 0 }))
          await api.refresh().catch(function () {})
        } catch (error) { toast(error.message || String(error)) } finally { setBusy(false) }
      }
      if (!items.length) return h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('log.none'))
      return h('div', { className: 'dkw-stack', style: { gap: '6px' } },
        items.map(function (it, i) {
          var title = typeof it === 'string' ? it : (it.title || it.text || it.name || '')
          var owner = it && (it.ownerId || it.assigneeId)
          var st = it && it.status
          var r = results && (results[i] || {})
          return h('div', { key: keyOf(i), className: 'dkw-card-item' },
            h('div', { className: 'dkw-row' }, h('strong', { className: 'dkw-grow', style: { fontSize: '12.5px' } }, title),
              st && h('span', { className: statusPillClass(st === 'created' ? 'done' : st === 'done' ? 'done' : 'pending') }, st)),
            h('div', { className: 'dkw-item-sub' },
              owner && h('span', null, contactName(records, owner)),
              it && it.due && h('span', null, fmtDate(it.due)),
              r && r.status && h('span', null, r.status === 'created' ? tr('log.created') : r.status === 'duplicate' ? tr('log.duplicateTask') : r.reason || r.status)))
        }),
        h('div', { className: 'dkw-row' },
          h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-primary', disabled: busy, onClick: confirmAll }, busy ? tr('form.saving') : tr('log.confirmAll'))))
    }


    // Inbox: personal todo collection → convert to project task.
    function InboxView(props) {
            var records = props.records
      var api = props.api
      var [draft, setDraft] = useState('')
      var [busy, setBusy] = useState(false)
      var [convertFor, setConvertFor] = useState(null) // inbox id being converted
      var [convertProject, setConvertProject] = useState('')
      var items = recordsByKind(records, 'inbox').filter(function (r) { return r.status !== 'closed' }).sort(byUpdatedDesc)
      var closed = recordsByKind(records, 'inbox').filter(function (r) { return r.status === 'closed' }).sort(byUpdatedDesc)
      var projects = activeProjects(records)
      async function add(e) {
        if (e && e.preventDefault) e.preventDefault()
        var t = draft.trim()
        if (!t || busy) return
        setBusy(true)
        try { await api.create('inbox', { title: t, status: 'open' }); setDraft('') } catch (error) { toast(error.message) } finally { setBusy(false) }
      }
      async function convert() {
        if (!convertFor || !convertProject) { toast(tr('inbox.needProject')); return }
        setBusy(true)
        try {
          await api.convert(convertFor, 'task', convertProject, { status: 'todo' })
          toast(tr('inbox.converted'))
          setConvertFor(null); setConvertProject('')
        } catch (error) { toast(error.message) } finally { setBusy(false) }
      }
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('inbox.title')), h('small', null, tr('inbox.sub')))),
          h('form', { className: 'dkw-row', onSubmit: add, style: { marginBottom: '12px' } },
            h(TextInput, { value: draft, placeholder: tr('inbox.placeholder'), onChange: setDraft }),
            h('button', { type: 'submit', className: 'dkw-btn dkw-btn-primary', disabled: busy || !draft.trim() }, tr('inbox.add'))),
          h('div', { className: 'dkw-card' },
            items.length ? items.map(function (item) {
              var converting = convertFor === item.id
              return h('div', { key: item.id, className: 'dkw-card-item' },
                h('div', { className: 'dkw-card-item-title' }, item.title || tr('common.noneTitle')),
                item.detail && h('div', { className: 'dkw-item-detail' }, item.detail),
                h('div', { className: 'dkw-card-item-meta' }, fmtTime(item.createdAt)),
                h('div', { className: 'dkw-card-actions' },
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setConvertFor(converting ? null : item.id); setConvertProject(projects[0] && projects[0].id || '') } }, tr('inbox.convert')),
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-ghost', onClick: function () { api.transition(item, 'closed').catch(function (e) { toast(e.message) }) } }, tr('inbox.done'))),
                converting && h('div', { className: 'dkw-row', style: { marginTop: '8px' } },
                  h(Select, { small: true, value: convertProject, options: projects.map(function (p) { return { value: p.id, label: p.title || p.id } }), onChange: setConvertProject }),
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-primary', disabled: busy || !projects.length, onClick: convert }, tr('inbox.convertSubmit'))),
                converting && !projects.length && h('div', { className: 'dkw-tag' }, tr('ws.emptyTitle')))
            }) : h(EmptyState, { icon: '⏏' }, tr('inbox.empty'))),
          closed.length > 0 && h('div', { className: 'dkw-card', style: { marginTop: '12px' } },
            h('h2', null, tr('status.closed')),
            closed.map(function (item) {
              return h('div', { key: item.id, className: 'dkw-row', style: { padding: '5px 2px' } },
                h('span', { className: 'dkw-grow dkw-muted', style: { fontSize: '12px', textDecoration: 'line-through' } }, item.title || item.id),
                h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-ghost', onClick: function () { api.transition(item, 'open').catch(function (e) { toast(e.message) }) } }, tr('inbox.reopen')))
            }))))
    }

    // Confirmations: pending decisions / changes with approve / reject.
    function ConfirmView(props) {
            var records = props.records
      var api = props.api
      var [busy, setBusy] = useState('')
      var [note, setNote] = useState({})
      var all = records.filter(function (r) { return r && (r.kind === 'decision' || r.kind === 'change') }).sort(byUpdatedDesc)
      var pending = all.filter(function (r) { return r.status === 'pending' })
      var done = all.filter(function (r) { return r.status !== 'pending' })
      function decide(rec, next) {
        setBusy(rec.id)
        api.transition(rec, next).then(function () {
          toast(tr('common.saved')); setNote(function (n) { return Object.assign({}, n, { [rec.id]: '' }) })
        }).catch(function (e) { toast(e.message) }).finally(function () { setBusy('') })
      }
      function card(rec) {
        return h('div', { key: rec.id, className: 'dkw-card-item' },
          h('div', { className: 'dkw-row', style: { marginBottom: '4px' } },
            h('span', { className: 'dkw-card-item-title dkw-grow' }, rec.title || tr('common.noneTitle')),
            h('span', { className: statusPillClass(rec.status) }, statusLabel(rec.status))),
          h('div', { className: 'dkw-card-item-meta' },
            h('span', null, kindLabel(rec.kind)),
            rec.projectId && h('span', null, projectName(records, rec.projectId)),
            rec.ownerId && h('span', null, contactName(records, rec.ownerId)),
            rec.due && h('span', null, fmtDate(rec.due))),
          rec.detail && h('div', { className: 'dkw-item-detail' }, rec.detail),
          rec.status === 'pending' && h(React.Fragment, null,
            h('div', { className: 'dkw-tag', style: { marginTop: '6px' } }, tr('confirm.risk')),
            h('div', { className: 'dkw-row', style: { marginTop: '8px' } },
              h(TextInput, { small: true, value: note[rec.id] || '', placeholder: tr('confirm.notePlaceholder'), onChange: function (v) { setNote(function (n) { return Object.assign({}, n, { [rec.id]: v }) }) } }),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-primary', disabled: busy === rec.id, onClick: function () { decide(rec, 'approved') } }, tr('confirm.approve')),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-danger', disabled: busy === rec.id, onClick: function () { decide(rec, 'rejected') } }, tr('confirm.reject')))))
      }
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('confirm.title')), h('small', null, tr('confirm.sub')))),
          h('div', { className: 'dkw-card', style: { marginBottom: '12px' } },
            h('h2', null, tr('confirm.pending') + ' · ' + pending.length),
            pending.length ? pending.map(card) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('confirm.empty'))),
          done.length > 0 && h('div', { className: 'dkw-card' },
            h('h2', null, tr('confirm.done') + ' · ' + done.length),
            done.map(function (rec) {
              return h('div', { key: rec.id, className: 'dkw-itemrow', role: 'button', tabIndex: 0, onClick: function () { props.onOpenRecord(rec) } },
                h('div', { className: 'dkw-item-main' },
                  h('div', { className: 'dkw-item-title' }, h('span', { className: 'dkw-ellipsis' }, rec.title || rec.id), h(Pill, { status: rec.status })),
                  h('div', { className: 'dkw-item-sub' }, kindLabel(rec.kind), rec.projectId && h('span', null, projectName(records, rec.projectId)))))
            }))))
    }

    // Follow-ups list (global).
    function FollowupView(props) {
            var records = props.records
      var list = recordsByKind(records, 'followup').sort(function (a, b) { return String(a.due || '9999').localeCompare(String(b.due || '9999')) || byUpdatedDesc(a, b) })
      var open = list.filter(function (f) { return f.status !== 'closed' })
      var closed = list.filter(function (f) { return f.status === 'closed' })
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('followup.title')), h('small', null, tr('followup.sub'))),
            h('div', { className: 'dkw-actions-row' },
              h('button', { type: 'button', className: 'dkw-btn', onClick: function () { props.api.setView({ name: 'rules' }) } }, '⚙ ' + tr('followup.automation')),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew('followup') } }, '＋ ' + tr('kind.followup')))),
          h('div', { className: 'dkw-card' },
            open.length ? open.map(function (f) {
              var meta = metaOf(f)
              return h('div', { key: f.id, className: 'dkw-card-item' },
                h('div', { className: 'dkw-row' },
                  h('span', { className: 'dkw-card-item-title dkw-grow', onClick: function () { props.onOpenRecord(f) } }, f.title || tr('common.noneTitle')),
                  h(Pill, { status: f.status })),
                h('div', { className: 'dkw-card-item-meta' },
                  f.projectId && h('span', null, projectName(records, f.projectId)),
                  f.ownerId && h('span', null, contactName(records, f.ownerId)),
                  f.due && h('span', null, (f.status === 'waiting' ? tr('followup.waitUntil') + ' ' : tr('field.due') + ' ') + fmtDate(f.due))),
                (f.detail || meta.next) && h('div', { className: 'dkw-item-detail' }, meta.next || f.detail),
                h('div', { className: 'dkw-card-actions' },
                  h(Select, { small: true, value: f.status, options: STATUSES.followup.map(function (s) { return { value: s, label: statusLabel(s) } }), onChange: function (next) { props.api.transition(f, next).catch(function (e) { toast(e.message) }) } }),
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-ghost', onClick: function () { props.onOpenRecord(f) } }, tr('common.edit'))))
            }) : h(EmptyState, { icon: '➤' }, tr('followup.empty'))),
          closed.length > 0 && h('div', { className: 'dkw-card', style: { marginTop: '12px' } },
            h('h2', null, tr('status.closed') + ' · ' + closed.length),
            closed.map(function (f) { return h(RecordRow, { key: f.id, record: f, records: records, onOpen: props.onOpenRecord }) }))))
    }

    // Rules: automation trigger → action editor (aligned with src/project-automation.js normalised meta).
    // meta = { trigger: {type, at?, everyMs?, quietMinutes?/silenceMs?, event?, onStatus?, dueAt?, recordId?},
    //          action: {type, to?, title?, body?, ownerId?, period?, target?, status?, projectId?},
    //          enabled?, escalateAfterMs?, maxEscalations? }
    var TRIGGERS = ['schedule', 'periodic', 'silent', 'event', 'promise', 'timeout']
    var ACTIONS = ['notify', 'escalate', 'create-followup', 'report', 'transition']
    var WATCH_TRIGGERS = ['silent', 'event', 'promise', 'timeout']
    function RuleEditor(props) {
      var records = props.records
      var editing = props.editing || null
      var initial = editing ? ruleFormFrom(editing) : { title: '', description: '', projectId: props.defaultProjectId || '', triggerType: 'schedule', actionType: 'notify', meta: { trigger: {}, action: {} } }
      var [f, setF] = useState(initial)
      var [busy, setBusy] = useState(false)
      var [err, setErr] = useState('')
      function trig(key, value) { setF(function (x) { return Object.assign({}, x, { meta: Object.assign({}, x.meta, { trigger: Object.assign({}, x.meta.trigger, { [key]: value }) }) }) }) }
      function act(key, value) { setF(function (x) { return Object.assign({}, x, { meta: Object.assign({}, x.meta, { action: Object.assign({}, x.meta.action, { [key]: value }) }) }) }) }
      function setTriggerType(next) { setF(function (x) { return Object.assign({}, x, { triggerType: next, meta: Object.assign({}, x.meta, { trigger: Object.assign({}, x.meta.trigger, { type: next }) }) }) }) }
      function setActionType(next) { setF(function (x) { return Object.assign({}, x, { actionType: next, meta: Object.assign({}, x.meta, { action: Object.assign({}, x.meta.action, { type: next }) }) }) }) }
      function ruleFormFrom(rec) {
        var meta = metaOf(rec)
        var trigger = isRecord(meta.trigger) ? meta.trigger : {}
        var action = isRecord(meta.action) ? meta.action : {}
        return {
          title: rec.title || '', description: rec.detail || '', projectId: rec.projectId || meta.projectId || '',
          enabled: rec.status !== 'paused' && meta.enabled !== false,
          triggerType: trigger.type || 'schedule', actionType: action.type || 'notify',
          meta: { trigger: Object.assign({}, trigger), action: Object.assign({}, action) }
        }
      }
      function minutesOf(ms) {
        var n = Number(ms)
        return Number.isFinite(n) && n > 0 ? String(Math.max(1, Math.round(n / 60000))) : ''
      }
      async function submit(e) {
        if (e && e.preventDefault) e.preventDefault()
        var title = String(f.title || '').trim()
        if (!title) { setErr(tr('rules.label')); return }
        var trigger = Object.assign({}, f.meta.trigger, { type: f.triggerType })
        var action = Object.assign({}, f.meta.action, { type: f.actionType })
        // everyMs / quietMinutes are held as minutes in the inputs; normalise to milliseconds.
        if (trigger.everyMs !== undefined && trigger.everyMs !== '' && trigger.everyMs !== null) trigger.everyMs = Math.max(1, Number(trigger.everyMs) || 0) * 60000
        else delete trigger.everyMs
        if (trigger.quietMinutes !== undefined && trigger.quietMinutes !== '' && trigger.quietMinutes !== null) {
          trigger.quietMinutes = Math.max(1, Number(trigger.quietMinutes) || 0)
          trigger.silenceMs = trigger.quietMinutes * 60000
        } else { delete trigger.quietMinutes }
        if (trigger.at === '' || trigger.at === null) delete trigger.at
        if (trigger.dueAt === '' || trigger.dueAt === null) delete trigger.dueAt
        if (trigger.recordId === '' || trigger.recordId === null) delete trigger.recordId
        if (trigger.event === '') delete trigger.event
        if (trigger.onStatus === '') delete trigger.onStatus
        if (action.to === '' || action.to === null) delete action.to
        if (action.ownerId === '' || action.ownerId === null) delete action.ownerId
        if (action.target === '' || action.target === null) delete action.target
        if (action.status === '' || action.status === null) delete action.status
        if (action.body === '') delete action.body
        if (action.title === '') delete action.title
        if (action.period === '') delete action.period
        setBusy(true); setErr('')
        try {
          var projectId = f.projectId || undefined
          var meta = Object.assign({}, f.meta, { trigger: trigger, action: action, enabled: f.enabled !== false })
          if (editing) {
            await props.api.update(editing, { title: title, detail: String(f.description || '').trim() || null, projectId: projectId || null, meta: meta })
          } else {
            await props.api.create('rule', { title: title, detail: String(f.description || '').trim() || undefined, projectId: projectId, status: 'active', meta: meta })
          }
          props.onSaved(); props.onClose()
        } catch (error) { setErr(error.message || String(error)) } finally { setBusy(false) }
      }
      var projectOptions = [{ value: '', label: tr('form.none') }].concat(activeProjects(records).map(function (p) { return { value: p.id, label: p.title || p.id } }))
      var contactsList = contacts(records)
      var watchers = records.filter(function (r) { return r && ['issue', 'risk', 'followup', 'task', 'matter', 'delivery', 'milestone', 'requirement'].indexOf(r.kind) >= 0 && (!f.projectId || r.projectId === f.projectId) }).sort(byUpdatedDesc)
      var recordOptions = [{ value: '', label: tr('form.none') }].concat(watchers.slice(0, 150).map(function (r) { return { value: r.id, label: (r.title || r.id) + ' · ' + kindLabel(r.kind) } }))
      var contactOptions = [{ value: '', label: tr('form.noOwner') }].concat(contactsList.map(function (c) { return { value: c.id, label: c.title || c.id } }))
      var statusOptions = [{ value: 'todo', label: statusLabel('todo') }, { value: 'doing', label: statusLabel('doing') }, { value: 'review', label: statusLabel('review') }, { value: 'done', label: statusLabel('done') }, { value: 'closed', label: statusLabel('closed') }, { value: 'open', label: statusLabel('open') }]
      return h(Modal, { title: editing ? tr('form.edit', { kind: kindLabel('rule') }) : tr('form.new', { kind: kindLabel('rule') }), onClose: props.onClose, wide: true },
        h('form', { onSubmit: submit, className: 'dkw-stack', style: { gap: '11px' } },
          h('div', { className: 'dkw-form-grid' },
            h(Field, { label: tr('rules.label'), span: true }, h(TextInput, { value: f.title, autoFocus: true, placeholder: tr('title.placeholder'), onChange: function (v) { setF(function (x) { return Object.assign({}, x, { title: v }) }) } })),
            h(Field, { label: tr('field.project') }, h(Select, { value: f.projectId || '', options: projectOptions, onChange: function (v) { setF(function (x) { return Object.assign({}, x, { projectId: v }) }) } })),
            h(Field, { label: tr('field.detail'), span: true }, h(TextArea, { value: f.description, rows: 2, onChange: function (v) { setF(function (x) { return Object.assign({}, x, { description: v }) }) } }))),
          h('div', { className: 'dkw-rule-editor' },
            h('h4', { className: 'dkw-section-title', style: { margin: 0 } }, tr('rules.triggerLabel')),
            h('div', { className: 'dkw-rule-row' },
              h('label', null, tr('rules.triggerLabel')),
              h(Select, { value: f.triggerType, options: TRIGGERS.map(function (t) { return { value: t, label: tr('trigger.' + t) } }), onChange: setTriggerType })),
            f.triggerType === 'schedule' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.at')), h(TextInput, { type: 'datetime-local', value: f.meta.trigger.at || '', onChange: function (v) { trig('at', v) } })),
            f.triggerType === 'periodic' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.every')), h(TextInput, { type: 'number', value: minutesOf(f.meta.trigger.everyMs), onChange: function (v) { trig('everyMs', v) } })),
            f.triggerType === 'silent' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.quiet')), h(TextInput, { type: 'number', value: f.meta.trigger.quietMinutes != null ? String(f.meta.trigger.quietMinutes) : minutesOf(f.meta.trigger.silenceMs), onChange: function (v) { trig('quietMinutes', v) } })),
            f.triggerType === 'event' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.eventName')), h(TextInput, { value: f.meta.trigger.event || '', placeholder: 'e.g. task.done', onChange: function (v) { trig('event', v) } })),
            f.triggerType === 'event' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.onStatus')), h(Select, { value: f.meta.trigger.onStatus || '', options: statusOptions, onChange: function (v) { trig('onStatus', v) } })),
            (f.triggerType === 'promise' || f.triggerType === 'timeout') && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.dueAt')), h(TextInput, { type: 'datetime-local', value: f.meta.trigger.dueAt || '', onChange: function (v) { trig('dueAt', v) } })),
            (f.triggerType === 'promise' || f.triggerType === 'timeout') && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('trigger.onStatus')), h(Select, { value: f.meta.trigger.onStatus || '', options: statusOptions, onChange: function (v) { trig('onStatus', v) } })),
            WATCH_TRIGGERS.indexOf(f.triggerType) >= 0 && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('rules.watchRecord')), h(Select, { value: f.meta.trigger.recordId || '', options: recordOptions, onChange: function (v) { trig('recordId', v) } })),
            h('h4', { className: 'dkw-section-title', style: { margin: '4px 0 0' } }, tr('rules.actionLabel')),
            h('div', { className: 'dkw-rule-row' },
              h('label', null, tr('rules.actionLabel')),
              h(Select, { value: f.actionType, options: ACTIONS.map(function (t) { return { value: t, label: tr('action.' + t) } }), onChange: setActionType })),
            (f.actionType === 'notify' || f.actionType === 'escalate') && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.to')), h(Select, { value: f.meta.action.to || '', options: contactOptions, onChange: function (v) { act('to', v) } })),
            (f.actionType === 'notify' || f.actionType === 'escalate' || f.actionType === 'create-followup') && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.title')), h(TextInput, { value: f.meta.action.title || '', onChange: function (v) { act('title', v) } })),
            (f.actionType === 'notify' || f.actionType === 'escalate' || f.actionType === 'create-followup') && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.body')), h(TextArea, { value: f.meta.action.body || '', rows: 2, onChange: function (v) { act('body', v) } })),
            (f.actionType === 'create-followup' || f.actionType === 'escalate') && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.ownerId')), h(Select, { value: f.meta.action.ownerId || '', options: contactOptions, onChange: function (v) { act('ownerId', v) } })),
            f.actionType === 'report' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.period')), h(Select, { value: f.meta.action.period || '', options: [{ value: '', label: tr('form.none') }, { value: 'day', label: tr('log.reportDay') }, { value: 'week', label: tr('log.reportWeek') }, { value: 'month', label: tr('log.reportMonth') }], onChange: function (v) { act('period', v) } })),
            f.actionType === 'report' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.to')), h(Select, { value: f.meta.action.to || '', options: contactOptions, onChange: function (v) { act('to', v) } })),
            f.actionType === 'transition' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.target')), h(Select, { value: f.meta.action.target || '', options: recordOptions, onChange: function (v) { act('target', v) } })),
            f.actionType === 'transition' && h('div', { className: 'dkw-rule-row' }, h('label', null, tr('action.status')), h(Select, { value: f.meta.action.status || '', options: [{ value: '', label: tr('form.none') }].concat(statusOptions), onChange: function (v) { act('status', v) } })),
            h('div', { className: 'dkw-rule-row' }, h('label', null, tr('rules.enabled')), h('input', { type: 'checkbox', checked: f.enabled !== false, onChange: function (e) { setF(function (x) { return Object.assign({}, x, { enabled: e.target.checked }) }) } }))),
          err && h('div', { className: 'dkw-tag', style: { color: 'var(--wb-red)' } }, err),
          h('div', { className: 'dkw-modal-foot' },
            h('button', { type: 'button', className: 'dkw-btn', onClick: props.onClose }, tr('form.cancel')),
            h('button', { type: 'submit', className: 'dkw-btn dkw-btn-primary', disabled: busy }, busy ? tr('form.saving') : tr('form.save')))))
    }


    // Rules list + run history.
    function RulesView(props) {
      var records = props.records
      var api = props.api
      var [editing, setEditing] = useState(null)
      var [createOpen, setCreateOpen] = useState(false)
      var list = recordsByKind(records, 'rule').sort(byUpdatedDesc)
      var logs = recordsByKind(records, 'log').filter(function (l) { return metaOf(l).ruleId }).sort(byUpdatedDesc)
      function toggle(rule) {
        var next = rule.status === 'paused' ? 'active' : 'paused'
        api.transition(rule, next).catch(function (e) { toast(e.message) })
      }
      function ruleSummary(rule) {
        var meta = metaOf(rule)
        var trig = isRecord(meta.trigger) ? meta.trigger : {}
        var act = isRecord(meta.action) ? meta.action : {}
        var bits = [tr('trigger.' + (trig.type || 'schedule'))]
        if (trig.at) bits.push(fmtTime(trig.at))
        if (trig.everyMs) bits.push('every ' + Math.round(trig.everyMs / 60000) + 'm')
        if (trig.quietMinutes) bits.push('silent ' + trig.quietMinutes + 'm')
        if (trig.event) bits.push(trig.event)
        var out = bits.join(' · ') + ' → ' + tr('action.' + (act.type || 'notify'))
        if (act.title) out += '：' + act.title
        if (act.kind) out += ' (' + act.kind + ')'
        return out
      }
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('rules.title')), h('small', null, tr('rules.sub'))),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { setCreateOpen(true) } }, '＋ ' + tr('kind.rule'))),
          h('div', { className: 'dkw-card', style: { marginBottom: '12px' } },
            list.length ? list.map(function (rule) {
              var active = rule.status === 'active'
              return h('div', { key: keyOf(rule.id), className: 'dkw-card-item' },
                h('div', { className: 'dkw-row' },
                  h('strong', { className: 'dkw-grow' }, rule.title || tr('common.noneTitle')),
                  h('span', { className: statusPillClass(rule.status) }, active ? tr('rules.active') : tr('rules.paused'))),
                h('div', { className: 'dkw-item-sub' }, ruleSummary(rule)),
                rule.detail && h('div', { className: 'dkw-item-detail' }, rule.detail),
                h('div', { className: 'dkw-card-actions' },
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setEditing(rule) } }, tr('common.edit')),
                  h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { toggle(rule) } }, active ? tr('rules.pause') : tr('rules.resume')),
                  rule.projectId && h('span', { className: 'dkw-tag' }, projectName(records, rule.projectId))))
            }) : h(EmptyState, { icon: '⚙' }, tr('rules.empty'))),
          h('div', { className: 'dkw-card' },
            h('h2', null, tr('rules.logs')),
            logs.length ? logs.slice(0, 20).map(function (l) {
              var m = metaOf(l)
              return h('div', { key: keyOf(l.id), className: 'dkw-itemrow', role: 'button', tabIndex: 0, onClick: function () { props.onOpenRecord(l) } },
                h('div', { className: 'dkw-item-main' },
                  h('div', { className: 'dkw-item-title' }, h('span', { className: 'dkw-ellipsis' }, l.title || l.id), h('span', { className: 'dkw-pill ' + (m.status === 'ok' || m.status === 'escalated' ? 'dkw-pill-green' : m.status === 'failed' ? 'dkw-pill-red' : 'dkw-pill-mute') }, String(m.status || ''))),
                  h('div', { className: 'dkw-item-sub' }, fmtTime(l.createdAt), m.detail && h('span', null, String(m.detail).slice(0, 80)))))
            }) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('rules.noLogs'))),
          createOpen && h(RuleEditor, { h: h, records: records, api: api, onClose: function () { setCreateOpen(false) }, onSaved: function () { toast(tr('rule.created')) } }),
          editing && h(RuleEditor, { h: h, records: records, api: api, editing: editing, onClose: function () { setEditing(null) }, onSaved: function () { toast(tr('common.saved')) } })))
    }

    // Reports: logs / meetings / reports in one place, with report generation & action-item extraction.
    function ReportsView(props) {
            var records = props.records
      var api = props.api
      var [tab, setTab] = useState('all')
      var [filter, setFilter] = useState('')
      var [busy, setBusy] = useState(false)
      var [reportKind, setReportKind] = useState('week')
      var [reportProject, setReportProject] = useState(props.projectId || '')
      var [preview, setPreview] = useState('')
      var [showReport, setShowReport] = useState(false)
      var [err, setErr] = useState('')
      var all = records.filter(function (r) { return r && (r.kind === 'log' || r.kind === 'meeting' || r.kind === 'report') })
        .filter(function (r) { return tab === 'all' || r.kind === tab })
        .filter(function (r) { var q = filter.trim().toLowerCase(); return !q || ((r.title || '') + ' ' + (r.detail || '')).toLowerCase().includes(q) })
        .sort(byUpdatedDesc)
      async function generateReport() {
        if (busy) return
        setBusy(true); setErr('')
        try {
          var res = await projectCall('report', { projectId: reportProject || undefined, period: reportKind, persist: !!reportProject })
          setPreview(res.report.markdown)
          toast(tr('log.reportGenerated') + (res && res.duplicate ? ' ' + tr('log.duplicate') : ''))
          setShowReport(false)
          await api.refresh()
        } catch (error) { setErr(error.message || String(error)) } finally { setBusy(false) }
      }
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('log.title')), h('small', null, tr('nav.reports'))),
            h('div', { className: 'dkw-actions-row' },
              h('button', { type: 'button', className: 'dkw-btn', onClick: function () { props.onNew('log') } }, '＋ ' + tr('log.newLog')),
              h('button', { type: 'button', className: 'dkw-btn', onClick: function () { props.onNew('meeting') } }, '＋ ' + tr('log.newMeeting')),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { setShowReport(true); setErr('') } }, '▤ ' + tr('log.newReport')))),
          h('div', { className: 'dkw-pager' },
            ['all', 'log', 'meeting', 'report'].map(function (k) {
              return h('button', { key: keyOf(k), type: 'button', className: 'dkw-tab', 'aria-selected': tab === k, onClick: function () { setTab(k) } }, k === 'all' ? tr('log.filter.all') : tr('log.' + k))
            }),
            h('div', { style: { flex: 1, minWidth: '140px' } }, h(TextInput, { small: true, value: filter, placeholder: tr('log.search'), onChange: setFilter }))),
          h('div', { className: 'dkw-card', style: { padding: 0, overflow: 'hidden' } },
            all.length ? h('div', { className: 'dkw-list', style: { padding: '6px' } }, all.map(function (r) {
              return h(RecordRow, { key: r.id, record: r, records: records, onOpen: props.onOpenRecord, pill: false })
            })) : h(EmptyState, { icon: '▤' }, tr('log.empty'))),
          preview && h('pre',{className:'dkw-card',style:{whiteSpace:'pre-wrap'}},preview),
          showReport && h(Modal, { title: tr('log.newReport'), onClose: function () { setShowReport(false) } },
            h('div', { className: 'dkw-stack' },
              h(Select,{value:reportProject,onChange:setReportProject,options:[{value:'',label:lang==='zh'?'全部项目 · 仅预览':'All projects · preview'}].concat(activeProjects(records).map(p=>({value:p.id,label:p.title})))}),
              h('div', { className: 'dkw-row' },
                h('label', { className: 'dkw-tag' }, tr('log.reportType')),
                h(Select, { value: reportKind, options: [{ value: 'day', label: tr('log.reportDay') }, { value: 'week', label: tr('log.reportWeek') }, { value: 'month', label: tr('log.reportMonth') }], onChange: setReportKind })),
              h('div', { className: 'dkw-tag' }, tr('log.reportHint')),
              err && h('div', { className: 'dkw-tag', style: { color: 'var(--wb-red)' } }, err),
              h('div', { className: 'dkw-modal-foot' },
                h('button', { type: 'button', className: 'dkw-btn', onClick: function () { setShowReport(false) } }, tr('form.cancel')),
                h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', disabled: busy, onClick: generateReport }, busy ? tr('form.saving') : tr('log.reportCreate')))))))
    }

    // Custom modules: requirement / issue / risk / activity / asset.
    function CustomView(props) {
            var records = props.records
      var [tab, setTab] = useState('requirement')
      var kinds = ['requirement', 'issue', 'risk', 'activity', 'asset']
      var list = recordsByKind(records, tab).sort(byUpdatedDesc)
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-top', style: { padding: '0 0 12px', border: 0 } },
            h('div', { className: 'dkw-grow' }, h('h1', null, tr('custom.title')), h('small', null, tr('custom.sub'))),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { props.onNew(tab) } }, '＋ ' + tr('custom.new', { kind: kindLabel(tab) }))),
          h('div', { className: 'dkw-pager' },
            kinds.map(function (k) { return h('button', { key: k, type: 'button', className: 'dkw-tab', 'aria-selected': tab === k, onClick: function () { setTab(k) } }, kindLabel(k) + ' ' + recordsByKind(records, k).length) })),
          h('div', { className: 'dkw-card', style: { padding: 0, overflow: 'hidden' } },
            list.length ? h('div', { className: 'dkw-list', style: { padding: '6px' } }, list.map(function (r) { return h(RecordRow, { key: r.id, record: r, records: records, onOpen: props.onOpenRecord }) }))
              : h(EmptyState, { icon: '◇' }, tr('custom.empty')))))
    }

    // Only explicit links count, never titles, shared matters or parent tasks.
    function milestoneGroups(milestones, tasks) {
      var groups = milestones.map(function (m) { return { id: m.id, title: m.title, record: m, tasks: [], done: 0 } })
      var index = new Map(groups.map(function (g) { return [g.id, g] }))
      var loose = { id: '', title: tr('orbit.loose'), tasks: [], done: 0 }
      tasks.forEach(function (t) {
        var group = index.get(metaOf(t).milestoneId) || loose
        group.tasks.push(t)
        if (t.status === 'done') group.done++
      })
      if (loose.tasks.length) groups.push(loose)
      return groups
    }

    function orbitColor(status) {
      if (status === 'done' || status === 'closed') return 'var(--wb-green)'
      if (status === 'open' || status === 'doing' || status === 'review') return 'var(--wb-blue)'
      return 'var(--orbit-idle)'
    }

    function orbitPoint(radius, angle) {
      return [160 + radius * Math.sin(angle), 160 - radius * Math.cos(angle)]
    }

    function orbitSector(inner, outer, start, span) {
      // Leave a seam even for a single segment (SVG arcs cannot span 360°).
      var gap = Math.min(0.016, span * 0.09)
      var a = start + gap, b = start + span - gap
      var large = b - a > Math.PI ? 1 : 0
      return ['M', ...orbitPoint(outer, a), 'A', outer, outer, 0, large, 1, ...orbitPoint(outer, b),
        'L', ...orbitPoint(inner, b), 'A', inner, inner, 0, large, 0, ...orbitPoint(inner, a), 'Z'].join(' ')
    }

    function MilestoneOrbit(props) {
      var [selection, setSelection] = useState({})
      var groups = milestoneGroups(props.milestones, props.tasks)
      // Follow a selected task when it is reassigned in the editor.
      var owner = selection.task && groups.find(function (g) { return g.tasks.some(function (t) { return t.id === selection.task }) })
      var current = owner || groups.find(function (g) { return g.id === selection.group }) || groups.find(function (g) { return g.tasks.length }) || groups[0]
      var task = current && current.tasks.find(function (t) { return t.id === selection.task })
      var focus = task || current?.record
      var step = 2 * Math.PI / (groups.length || 1)
      function pick(group, t) { setSelection({ group: group.id, task: t?.id }) }
      function count(g) { return tr('orbit.count', { done: g.done, total: g.tasks.length }) }
      function segment(key, d, label, color, active, select) {
        return h('path', { key: key, d: d, fill: color, opacity: active ? 1 : 0.65,
          role: 'button', tabIndex: active && (!task || key === task.id) ? 0 : -1, 'aria-label': label, 'aria-pressed': active, onClick: select,
          onKeyDown: function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); return }
            var dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
            if (!dir) return
            e.preventDefault()
            var paths = Array.from(e.currentTarget.ownerSVGElement.querySelectorAll('path[role="button"]'))
            paths[(paths.indexOf(e.currentTarget) + paths.length + dir) % paths.length].focus()
          }
        }, h('title', null, label))
      }
      function sector(g, i) {
        var start = i * step, selected = current === g
        var point = orbitPoint(95, start + step / 2)
        var label = g.title + (g.record ? ' · ' + statusLabel(g.record.status) : '') + ' · ' + count(g)
        return h('g', { key: keyOf(g.id) },
          segment('group', orbitSector(selected ? 69 : 74, 116, start, step), label, orbitColor(g.record?.status), selected, function () { pick(g) }),
          groups.length <= 18 && h('text', { x: point[0], y: point[1], dy: '0.35em', fontSize: 13, fontWeight: 700, fill: 'var(--wb-ink)', pointerEvents: 'none',
            stroke: 'var(--wb-panel)', strokeWidth: 3, paintOrder: 'stroke', 'aria-hidden': true }, i + 1),
          !g.tasks.length && h('path', { d: orbitSector(121, 148, start, step), fill: 'var(--wb-edge)', 'aria-hidden': true }),
          g.tasks.map(function (t, j) {
            var span = step / g.tasks.length
            return segment(t.id, orbitSector(121, task === t ? 155 : 148, start + j * span, span),
              g.title + ' · ' + t.title + ' · ' + statusLabel(t.status), orbitColor(t.status), task === t, function () { pick(g, t) })
          }))
      }
      function legend(status, text) {
        return h('span', { className: 'dkw-row', style: { gap: '4px' } }, h('i', { className: 'dkw-orbit-dot', style: { background: orbitColor(status) } }), text)
      }
      function entry(group, i) {
        return h('button', { key: keyOf(group.id), type: 'button', className: 'dkw-orbit-row', 'aria-pressed': group === current, onClick: function () { pick(group) } },
          h('span', { className: 'dkw-orbit-num', style: { borderColor: orbitColor(group.record?.status) } }, i + 1),
          h('span', { className: 'dkw-grow' }, group.title),
          h('span', { className: 'dkw-tag', title: count(group) }, group.tasks.length ? group.done + '/' + group.tasks.length : '—'))
      }
      function details(g) {
        return h('div', { className: 'dkw-orbit-side dkw-stack' },
          h('div', { className: 'dkw-stack', 'aria-live': 'polite', 'aria-atomic': true },
            h('div', { className: 'dkw-row dkw-row-wrap' }, h('strong', { className: 'dkw-grow' }, g.title),
              g.record && h('span', { className: statusPillClass(g.record.status) }, statusLabel(g.record.status))),
            h('div', { className: 'dkw-muted' }, g.tasks.length ? count(g) : tr('orbit.empty')),
            task && h('strong', null, task.title)),
          focus && (task || focus.ownerId || focus.due) && h('div', { className: 'dkw-row dkw-row-wrap' },
            task && h('span', { className: statusPillClass(task.status) }, statusLabel(task.status)),
            focus.ownerId && h('span', null, contactName(props.records, focus.ownerId)),
            focus.due && h('span', null, tr('field.due') + ' ' + fmtDate(focus.due))),
          focus?.detail && h('p', { key: focus.id }, focus.detail),
          h('div', { className: 'dkw-row dkw-row-wrap' },
            focus && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onOpen(focus) } }, tr('orbit.details')),
            props.writable && task && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onEdit(task) } }, tr(g.record || !props.milestones.length ? 'common.edit' : 'orbit.link')),
            props.writable && g.record && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onNew('task', g.id) } }, '＋ ' + tr('task.new')),
            props.writable && g.record && !task && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-danger', onClick: function () { props.onDelete(g.record) } }, tr('milestone.delete'))),
          h('div', { key: keyOf(g.id), className: 'dkw-orbit-list' }, g.tasks.map(function (t) {
            return h('button', { key: t.id, type: 'button', className: 'dkw-orbit-row', 'aria-pressed': task === t, onClick: function () { pick(g, task === t ? null : t) } },
              h('i', { className: 'dkw-orbit-dot', style: { background: orbitColor(t.status) } }),
              h('span', { className: 'dkw-grow' }, t.title), h('span', { className: 'dkw-tag' }, statusLabel(t.status)))
          })))
      }
      return h('section', { className: 'dkw-card dkw-orbit dkw-stack' },
        h('div', { className: 'dkw-row dkw-row-wrap' }, h('strong', null, tr('orbit.title')),
          h('span', { className: 'dkw-grow dkw-muted' }, groups.length ? tr('orbit.hint') : ''),
          props.writable && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.onNew('milestone') } }, '＋ ' + tr('form.new', { kind: kindLabel('milestone') }))),
        !props.milestones.length && h('div', { className: 'dkw-muted' }, props.writable ? tr('orbit.start') : tr('common.none')),
        groups.some(function (g) { return g.tasks.length * groups.length > 32 }) && h('small', { className: 'dkw-muted' }, tr('orbit.listHint')),
        current && h('div', { className: 'dkw-orbit-body' },
          h('div', { className: 'dkw-orbit-plot' },
            h('svg', { viewBox: '0 0 320 320', role: 'group', 'aria-label': tr('orbit.title') + '. ' + tr('orbit.keys'), textAnchor: 'middle' },
              groups.map(sector),
              h('text', { x: 160, y: 156, fontSize: 30, fontWeight: 650, fill: 'var(--wb-ink)' }, props.tasks.length ? props.pct + '%' : '—'),
              h('text', { x: 160, y: 178, fontSize: 13, fill: 'var(--wb-muted)' }, props.tasks.length ? props.done + ' / ' + props.tasks.length : tr('orbit.empty')),
              props.tasks.length > 0 && h('text', { x: 160, y: 196, fontSize: 11, fill: 'var(--wb-muted)' }, tr('orbit.completed'))),
            h('div', { className: 'dkw-orbit-key' }, legend('done', statusLabel('done')), legend('doing', tr('orbit.active')), legend('todo', statusLabel('todo')))),
          h('div', { className: 'dkw-orbit-list' }, groups.map(entry)), details(current)))
    }

    // Project space: the project's own overview + every kind filed under it.
    function SpaceView(props) {
      var projectId = props.projectId
      var records = props.records
      var project = asArray(records).find(function (r) { return r && r.id === projectId && r.kind === 'project' })
      var [tab, setTab] = useState('overview')
      var [editing, setEditing] = useState(null)
      var [createKind, setCreateKind] = useState(null)
      if (!project) {
        return h('div', { className: 'dkw-page' },
          h('div', { className: 'dkw-page-narrow' },
            h(EmptyState, { icon: '▦', title: tr('space.unknown') })))
      }
      var meta = metaOf(project)
      var tasks = recordsByKind(records, 'task').filter(function (t) { return t.projectId === projectId && !t.deletedAt })
      var done = tasks.filter(function (t) { return t.status === 'done' }).length
      var pct = tasks.length ? Math.round(done / tasks.length * 100) : 0
      var pending = records.filter(function (r) { return r && r.projectId === projectId && (r.kind === 'decision' || r.kind === 'change') && r.status === 'pending' })
      var followups = recordsByKind(records, 'followup').filter(function (f) { return f.projectId === projectId && f.status !== 'closed' })
      var members = asArray(project.members)
      var owner = project.ownerId ? contactName(records, project.ownerId) : ''
      var tabs = [
        ['overview', tr('space.overview')], ['tasks', tr('space.tasks')], ['people', tr('space.people')], ['followup', tr('space.followup')],
        ['logs', tr('space.logs')], ['rules', tr('space.rules')], ['more', tr('space.more')]
      ]
      var body
      if (tab === 'overview') {
        var recent = activityFeed(records.filter(function (r) { return r && r.projectId === projectId }), 8)
        body = h('div', { className: 'dkw-stack' },
          h('div', { className: 'dkw-card' },
            h('div', { className: 'dkw-row dkw-row-wrap' },
              h('span', { className: statusPillClass(project.status) }, statusLabel(project.status)),
              meta.projectKind && h('span', { className: 'dkw-chip' }, tr('project.kind.' + meta.projectKind) !== ('project.kind.' + meta.projectKind) ? tr('project.kind.' + meta.projectKind) : meta.projectKind),
              meta.code && h('span', { className: 'dkw-chip' }, meta.code),
              meta.location && h('span', { className: 'dkw-chip' }, meta.location),
              owner && h('span', { className: 'dkw-chip' }, tr('space.owner') + ' ' + owner)),
            project.detail && h('p', { style: { margin: '8px 0 0', fontSize: '12.5px', lineHeight: 1.6, whiteSpace: 'pre-wrap' } }, project.detail)),
          h(MilestoneOrbit, { records: records, tasks: tasks, done: done, pct: pct, writable: project.status !== 'archived',
            milestones: recordsByKind(records, 'milestone').filter(function (m) { return m.projectId === projectId }).sort(byDueAsc),
            onOpen: props.onOpenRecord, onEdit: props.onEdit, onDelete: props.onDeleteMilestone,
            onNew: function (kind, id) { setCreateKind({ kind: kind, projectId: projectId, milestoneId: id }) } }),
          h('div', { className: 'dkw-card' },
            h('h2', null, tr('ws.activity')),
            recent.length ? recent.map(function (it) { return h(RecordRow, { key: it.record.id, record: it.record, records: records, onOpen: props.onOpenRecord }) }) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none'))),
          h('div', { className: 'dkw-row dkw-row-wrap' },
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setTab('tasks') } }, tr('space.tasks') + ' · ' + tasks.length),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setTab('followup') } }, tr('space.followup') + ' · ' + followups.length),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setTab('logs') } }, tr('space.logs')),
            pending.length > 0 && h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-primary', onClick: function () { props.api.setView({ name: 'confirm' }) } }, tr('confirm.pending') + ' · ' + pending.length)))
      } else if (tab === 'tasks') {
        body = h('div', { className: 'dkw-stack' },
          h('div', { className: 'dkw-actions-row', style: { justifyContent: 'flex-end' } },
            h('button', { type: 'button', className: 'dkw-btn', onClick: function () { props.onTrash(projectId) } }, tr('task.trash')),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-primary', onClick: function () { setCreateKind({ kind: 'task', projectId: projectId }) } }, '＋ ' + tr('task.new'))),
          h(TaskBoard, { records: records, tasks: tasks, api: props.api, onOpen: props.onOpenRecord, onDelete: props.onDeleteTask, onNew: function (kind, parent) { setCreateKind({ kind: kind, parentId: parent && parent.id, projectId: projectId }) } }))
      } else if (tab === 'people') {
        var people = members.map(function (id) { return contacts(records).find(function (c) { return c.id === id }) }).filter(Boolean)
        body = h('div', { className: 'dkw-stack' },
          h('div', { className: 'dkw-card' },
            h('h2', null, h('span', { className: 'dkw-grow' }, tr('space.members') + ' · ' + members.length),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setEditing(project) } }, tr('common.edit'))),
            members.length ? h('div', { className: 'dkw-row dkw-row-wrap' }, members.map(function (id) {
              var c = people.find(function (x) { return x.id === id })
              return h('span', { key: id, className: 'dkw-chip' }, c ? h(Avatar, { id: id, name: c.title }) : null, c ? (c.title || id) : id)
            })) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none'))),
          owner && h('div', { className: 'dkw-card' }, h('h2', null, tr('space.owner')), h('div', { className: 'dkw-row' }, h(Avatar, { id: project.ownerId, name: owner, large: true }), h('span', null, owner))))
      } else if (tab === 'followup') {
        var list = recordsByKind(records, 'followup').filter(function (f) { return f.projectId === projectId })
        body = h('div', { className: 'dkw-card' },
          h('h2', null, h('span', { className: 'dkw-grow' }, tr('space.followup') + ' · ' + list.length),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setCreateKind({ kind: 'followup', projectId: projectId }) } }, '＋ ' + tr('kind.followup'))),
          list.length ? list.map(function (f) { return h(RecordRow, { key: f.id, record: f, records: records, onOpen: props.onOpenRecord }) }) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('followup.empty')))
      } else if (tab === 'logs') {
        var list2 = records.filter(function (r) { return r && r.projectId === projectId && (r.kind === 'log' || r.kind === 'meeting' || r.kind === 'report') }).sort(byUpdatedDesc)
        body = h('div', { className: 'dkw-card' },
          h('h2', null, h('span', { className: 'dkw-grow' }, tr('space.logs') + ' · ' + list2.length),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setCreateKind({ kind: 'log', projectId: projectId }) } }, '＋ ' + tr('log.newLog')),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setCreateKind({ kind: 'meeting', projectId: projectId }) } }, '＋ ' + tr('log.newMeeting'))),
          list2.length ? list2.map(function (r) { return h(RecordRow, { key: r.id, record: r, records: records, onOpen: props.onOpenRecord }) }) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('log.empty')))
      } else if (tab === 'rules') {
        var list3 = recordsByKind(records, 'rule').filter(function (r) { return r.projectId === projectId })
        body = h('div', { className: 'dkw-card' },
          h('h2', null, h('span', { className: 'dkw-grow' }, tr('space.rules') + ' · ' + list3.length),
            h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setCreateKind({ kind: 'rule', projectId: projectId }) } }, '＋ ' + tr('kind.rule'))),
          list3.length ? list3.map(function (r) { return h(RecordRow, { key: r.id, record: r, records: records, onOpen: props.onOpenRecord }) }) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('rules.empty')))
      } else {
        var moreKinds = MORE_KINDS.filter(k => !asArray(meta.hiddenModules).includes(k))
        body = h('div', { className: 'dkw-stack' },
          moreKinds.map(function (k) {
            var items = records.filter(function (r) { return r && r.projectId === projectId && r.kind === k }).sort(byUpdatedDesc)
            return h('div', { key: k, className: 'dkw-card' },
              h('h2', null, h('span', { className: 'dkw-grow' }, kindLabel(k) + ' · ' + items.length),
                h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setCreateKind({ kind: k, projectId: projectId }) } }, '＋ ' + kindLabel(k))),
              items.length ? items.map(function (r) { return h(RecordRow, { key: r.id, record: r, records: records, onOpen: props.onOpenRecord }) }) : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, tr('common.none')))
          }))
      }
      return h('div', { className: 'dkw-page' },
        h('div', { className: 'dkw-page-narrow' },
          h('div', { className: 'dkw-space-head' },
            h('div', { className: 'dkw-pager' }, tabs.map(function (t) {
              return h('button', { key: t[0], type: 'button', className: 'dkw-tab', 'aria-selected': tab === t[0], onClick: function () { setTab(t[0]) } }, t[1])
            })),
            h('div', { className: 'dkw-actions-row' },
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { setEditing(project) } }, tr('common.edit')),
              project.status === 'archived'
                ? h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { props.api.transition(project, 'active').catch(function (e) { toast(e.message) }) } }, tr('group.restore'))
                : h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-ghost', onClick: function () { props.api.transition(project, 'archived').catch(function (e) { toast(e.message) }) } }, tr('group.archive')))),
          tab !== 'overview' && (meta.code || owner) && h('div', { className: 'dkw-space-meta' },
            [meta.code, owner && tr('space.owner') + ' ' + owner].filter(Boolean).join(' · ')),
          body,
          editing && h(RecordForm, { records: records, api: props.api, editing: editing, defaultProjectId: projectId, groups: props.groups, onClose: function () { setEditing(null) }, onSaved: function () { toast(tr('common.saved')); setEditing(null) } }),
          createKind && createKind.kind === 'rule'
            ? h(RuleEditor, { defaultProjectId: projectId, records: records, api: props.api, onClose: function () { setCreateKind(null) }, onSaved: function () { toast(tr('rule.created')); setCreateKind(null) } })
            : createKind && h(RecordForm, { records: records, api: props.api, kind: createKind.kind, defaultProjectId: createKind.projectId, defaultParentId: createKind.parentId, defaultMilestoneId: createKind.milestoneId, groups: props.groups, onClose: function () { setCreateKind(null) }, onSaved: function () { toast(tr('common.created')); setCreateKind(null) } })))
    }


    // Meeting action-item extraction (host op 'extract').
    function extractActions(id, actionItems, confirmed) {
      return projectCall('extract', { id: id, actionItems: actionItems || [], confirmed: confirmed !== false })
    }

    // ---- Workbench root -----------------------------------------------------
    function Workbench(props) {
      var api = props.api
      var snap = useStore(api.store)
      var records = snap.records
      var groups = normalizeGroups(snap.groups)
      var viewName = snap.view && snap.view.name
      var projectId = snap.projectId
      var [searchOpen, setSearchOpen] = useState(false)
      var [searchText, setSearchText] = useState('')
      var [searchRecords, setSearchRecords] = useState(null)
      var [searchBusy, setSearchBusy] = useState(false)
      var [form, setForm] = useState(null) // { kind, editing, defaults }
      var [openRecordId, setOpenRecordId] = useState(null)
      var [trashDialog, setTrashDialog] = useState(null)
      var headingRef = useRef(null)
      var trashLock = useRef(false)
      var [collapsedGroups, setCollapsedGroups] = useState(function () { return readCollapsePrefs(NAV_COLLAPSE_KEY) })
      var [projectDirOpen, setProjectDirOpen] = useState(false)
      var openRecord = openRecordId ? asArray(records).find(function (r) { return r && r.id === openRecordId }) : null

      useEffect(function () {
        toastListener = function (message) {
          api.store.set({ toast: message })
          if (toastTimer) clearTimeout(toastTimer)
          toastTimer = setTimeout(function () { api.store.set({ toast: null }) }, 2600)
        }
        return function () { toastListener = null }
      }, [api])

      useEffect(function () {
        if (!snap.loaded && !snap.loading) api.refresh().catch(function () {})
      }, [snap.loaded, snap.loading, api])

      useEffect(function () {
        // Poll for updates written by the agent / automation every few seconds while visible.
        var timer = setInterval(function () {
          if (api.store.get().loading || (typeof document !== 'undefined' && document.hidden)) return
          api.refresh().catch(function () {})
        }, 4500)
        return function () { clearInterval(timer) }
      }, [api])

      function onNew(kind, options) {
        var defaults = {}
        if (options && options.id) defaults.parentId = options.id
        if (options && options.defaults) defaults = Object.assign(defaults, options.defaults)
        if (kind === 'task' && options && options.id) defaults.defaultProjectId = options.projectId
        else if (projectId) defaults.defaultProjectId = projectId
        setForm({ kind: kind, editing: null, defaults: defaults })
      }
      function onEdit(rec) { setForm({ kind: rec.kind, editing: rec, defaults: {} }) }
      function onOpenRecord(rec) { setOpenRecordId(rec && rec.id || null) }
      function requestDelete(record) { setTrashDialog({ record: record, requestId: groupRequestId(record.kind + 'Delete') }) }
      function onTrash(id) { setTrashDialog({ projectId: id, requestId: groupRequestId('restore') }) }
      function closeTrashDialog() { if (!trashLock.current) setTrashDialog(null) }
      async function changeTrash(record) {
        if (trashLock.current) return
        trashLock.current = true
        var restoring = !!record.deletedAt
        setTrashDialog({ ...trashDialog, busy: record.id, error: '' })
        try {
          if (restoring) await api.restore(record, trashDialog.requestId + ':' + record.id + ':' + record.version)
          else {
            await api.remove(record, trashDialog.requestId)
            setOpenRecordId(null)
          }
          setTrashDialog(restoring ? { projectId: trashDialog.projectId, requestId: trashDialog.requestId } : null)
          toast(tr(record.kind + (restoring ? '.restored' : '.deleted')))
        } catch (err) {
          var message = err.message || String(err)
          if (err.code === 'MILESTONE_IN_USE') {
            await api.refresh().catch(function () { /* keep the refresh error banner */ })
            message = tr('milestone.changedLinks')
          }
          setTrashDialog({ ...trashDialog, busy: null, error: message })
        } finally { trashLock.current = false }
      }
      function trashModal() {
        if (!trashDialog) return null
        var record = trashDialog.record, busy = trashDialog.busy
        var close = busy ? null : closeTrashDialog
        var error = trashDialog.error
        var title = tr(record ? record.kind + '.delete' : 'task.trashTitle')
        var content
        if (record) {
          var current = api.find(record.id)
          var stale = !current || current.version !== record.version
          var archived = api.find(record.projectId)?.status === 'archived'
          var blockers = record.kind !== 'milestone' || stale || archived ? [] : records.filter(function (r) {
            if (r.kind === 'task') return r.meta?.milestoneId === record.id
            return r.kind === 'rule' && (r.meta?.trigger?.recordId === record.id || r.meta?.action?.target === record.id)
          })
          if (!busy && (stale || archived)) error = tr(stale ? record.kind + '.stale' : 'task.archived')
          if (blockers.length) error = h('div', { style: { overflowWrap: 'anywhere' } }, tr('milestone.inUse'),
            blockers.map(function (r) { return h('div', { key: r.id }, kindLabel(r.kind), ' · ', r.title) }))
          content = h('div', { className: 'dkw-stack', style: { overflowWrap: 'anywhere' } },
            h('strong', null, record.title),
            h('small', { className: 'dkw-muted' }, projectName(records, record.projectId), ' · ', statusLabel(record.status)),
            !blockers.length && h('span', null, tr(record.kind + '.confirm')))
        } else {
          if (trashDialog.projectId) title += ' · ' + projectName(records, trashDialog.projectId)
          var items = snap.trash.filter(function (r) { return !trashDialog.projectId || r.projectId === trashDialog.projectId }).sort(byUpdatedDesc)
          var milestones = new Map(items.filter(function (r) { return r.kind === 'milestone' }).map(function (r) { return [r.id, r] }))
          content = items.length ? h('div', { className: 'dkw-list' }, items.map(function (r) {
            var frozen = api.find(r.projectId)?.status === 'archived'
            var prerequisite = r.kind === 'task' && milestones.get(r.meta?.milestoneId)
            return h('div', { key: r.id, className: 'dkw-row' },
              h('div', { className: 'dkw-grow', style: { overflowWrap: 'anywhere' } },
                h('strong', null, r.title),
                h('div', { className: 'dkw-muted' }, kindLabel(r.kind), ' · ', projectName(records, r.projectId), ' · ', statusLabel(r.status), ' · ', tr('task.deletedAt', { date: fmtDate(r.deletedAt, true) })),
                frozen ? h('small', null, tr('task.archived')) : prerequisite && h('small', null, tr('milestone.restoreFirst', { title: prerequisite.title }))),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', disabled: !!busy || frozen || !!prerequisite,
                'aria-label': tr('group.restore') + ' · ' + kindLabel(r.kind) + ' · ' + r.title, onClick: function () { return changeTrash(r) } }, busy === r.id ? tr('form.saving') : tr('group.restore')))
          })) : h('div', { className: 'dkw-muted' }, tr('task.emptyTrash'))
        }
        return h(Modal, { title: title, onClose: close, focusCancel: true, returnFocus: headingRef },
          content,
          error && h('div', { className: 'dkw-banner dkw-banner-err', role: 'alert' }, error),
          h('div', { className: 'dkw-modal-foot' },
            h('button', { type: 'button', className: 'dkw-btn', 'data-cancel': true, disabled: !!busy, onClick: close }, tr(record ? 'common.cancel' : 'common.close')),
            record && h('button', { type: 'button', className: 'dkw-btn dkw-btn-danger', disabled: !!busy || stale || archived || blockers.length > 0,
              onClick: function () { return changeTrash(record) } }, busy ? tr('form.saving') : tr('task.moveToTrash'))))
      }
      function onOpenProject(project) { api.setView({ name: 'space' }, project.id) }
      function onSaved() { toast(tr('common.saved')) }
      function toggleGroupNav(id) {
        setCollapsedGroups(function (current) {
          var next = Object.assign({}, current)
          next[id] = !current[id]
          writeCollapsePrefs(NAV_COLLAPSE_KEY, next)
          return next
        })
      }

      async function runSearch(e) {
        if (e && e.preventDefault) e.preventDefault()
        setSearchOpen(true); setSearchBusy(true)
        try { var list = await api.search(searchText); setSearchRecords(list) } catch (error) { toast(error.message) } finally { setSearchBusy(false) }
      }

      var common = { records: records, groups: groups, api: api, projectId: projectId, onNew: onNew, onEdit: onEdit, onOpenRecord: onOpenRecord, onOpenProject: onOpenProject, onSaved: onSaved,
        trash: snap.trash, onTrash: onTrash, onDeleteTask: requestDelete, onDeleteMilestone: requestDelete }
      var body = null
      if (viewName === 'projects') body = h(ProjectsView, common)
      else if (viewName === 'tasks') body = h(TasksView, common)
      else if (viewName === 'inbox') body = h(InboxView, common)
      else if (viewName === 'confirm') body = h(ConfirmView, common)
      else if (viewName === 'people') body = h(PeopleView, common)
      else if (viewName === 'followup') body = h(FollowupView, common)
      else if (viewName === 'rules') body = h(RulesView, common)
      else if (viewName === 'reports') body = h(ReportsView, common)
      else if (viewName === 'custom') body = h(CustomView, common)
      else if (viewName === 'space') body = h(SpaceView, { ...common, key: projectId })
      else {
        // Retired views must fall back consistently in the body, header and navigation.
        viewName = 'dashboard'
        body = h(DashboardView, common)
      }

      var chrome = windowStrip(h)
      if (snap.error && !snap.loaded) {
        return h('div', { className: 'dkw-root', 'data-theme': 'auto' },
          chrome,
          h('div', { className: 'dkw-page' },
            h('div', { className: 'dkw-page-narrow' },
              h(EmptyState, { icon: '⚠' }, tr('ws.stale', { error: snap.error }) + ' ',
                h('button', { type: 'button', className: 'dkw-btn', onClick: function () { api.refresh().catch(function () {}) } }, tr('ws.reload'))))))
      }
      if (!snap.loaded && snap.loading) {
        return h('div', { className: 'dkw-root', 'data-theme': 'auto' },
          chrome,
          h('div', { className: 'dkw-page' }, h('div', { className: 'dkw-page-narrow' }, h('div', { className: 'dkw-muted', style: { padding: '32px 0', textAlign: 'center' } }, tr('ws.loading')))))
      }

      var counts = countPills(records)
      function go(viewKey) {
        setProjectDirOpen(false)
        api.setView({ name: viewKey })
      }
      function navItem(key) {
        var active = viewName === key
        return h('button', { key: keyOf(key), type: 'button', className: 'dkw-nav-item', 'aria-current': active ? 'true' : undefined, title: tr('nav.' + key), onClick: function () { go(key) } },
          h('span', { className: 'dkw-nav-ico' }, NavIcon(key)),
          h('span', { className: 'dkw-nav-label' }, tr('nav.' + key)),
          counts['nav.' + key] > 0 && h('span', { className: 'dkw-count' }, String(counts['nav.' + key])))
      }
      function projectNav(project) {
        var active = viewName === 'space' && snap.projectId === project.id
        return h('button', { key: keyOf(project.id), type: 'button', className: 'dkw-nav-item', 'aria-current': active ? 'true' : undefined, title: project.title, onClick: function () { setProjectDirOpen(false); api.setView({ name: 'space' }, project.id) } },
          h('span', { className: 'dkw-proj-dot' }),
          h('span', { className: 'dkw-nav-label dkw-proj-label' }, project.title || project.id))
      }
      function projectNavGroup(id, title, list) {
        var collapseKey = id || '__ungrouped'
        var collapsed = !!collapsedGroups[collapseKey]
        return h('div', { key: keyOf('navgroup:' + collapseKey), className: 'dkw-nav-group' },
          h('button', {
            type: 'button', className: 'dkw-nav-group-head', 'aria-expanded': !collapsed,
            title: title, onClick: function () { toggleGroupNav(collapseKey) }
          },
            h('span', { className: 'dkw-nav-caret' }, collapsed ? '▸' : '▾'),
            h('span', { className: 'dkw-nav-label dkw-nav-group-label' }, title),
            h('span', { className: 'dkw-count' }, String(list.length))),
          h('div', { className: 'dkw-nav-group-children' + (collapsed ? ' is-collapsed' : '') },
            list.length ? list.map(projectNav) : h('div', { className: 'dkw-nav-group-empty' }, tr('common.none'))))
      }

      var navGroups = [
        ['nav.workspace', ['dashboard', 'projects', 'tasks', 'inbox', 'confirm']],
        ['nav.collab', ['people', 'followup', 'rules', 'reports', 'custom']]
      ]

      var activeList = activeProjects(records)
      var activeByGroup = projectsByGroup(activeList, groups)
      var ungroupedActive = activeByGroup.get('')
      function projectDirectory() {
        return h(React.Fragment, null,
          h('div', { className: 'dkw-nav-cap dkw-nav-cap-row' },
            h('span', { className: 'dkw-grow' }, tr('space.tabs')),
            h('button', { type: 'button', className: 'dkw-nav-link', onClick: function () { go('projects') } }, tr('group.manage'))),
          groups.map(function (g) {
            return projectNavGroup(g.id, g.title, activeByGroup.get(g.id))
          }),
          ungroupedActive.length > 0 && projectNavGroup('', tr('group.ungrouped'), ungroupedActive),
          !groups.length && !activeList.length && h('div', { className: 'dkw-nav-empty' },
            tr('ws.emptyDesc'),
            h('button', { type: 'button', className: 'dkw-nav-link', onClick: function () { go('projects') } }, tr('ws.newProject'))))
      }

      var nav = h('aside', { className: 'dkw-nav' },
        h('div', { className: 'dkw-brand' }, h('span', { className: 'dkw-brand-dot' }, '◈'), h('span', null, tr('nav.label'))),
        navGroups.map(function (group) {
          return h(React.Fragment, { key: keyOf(group[0]) },
            h('div', { className: 'dkw-nav-cap' }, tr(group[0])),
            group[1].map(navItem))
        }),
        h('div', { className: 'dkw-nav-projects' }, projectDirectory()))

      var heading = viewName === 'space' ? projectName(records, projectId) : tr('nav.' + viewName)
      var top = h('header', { className: 'dkw-top' },
        viewName === 'space'
          ? h('div', { className: 'dkw-space-title' },
              h('button', { type: 'button', onClick: function () { go('projects') } }, tr('space.back')),
              h('h1', { ref: headingRef, tabIndex: -1, title: heading }, heading))
          : h('div', { className: 'dkw-grow' },
              h('h1', { ref: headingRef, tabIndex: -1 }, heading),
              h('small', null, tr('ws.live'))),
        h('div', {
          className: 'dkw-dir-wrap',
          onKeyDown: function (e) { if (e.key === 'Escape' && projectDirOpen) setProjectDirOpen(false) }
        },
          h('button', {
            type: 'button', className: 'dkw-dir-btn', 'aria-expanded': projectDirOpen,
            title: tr('group.directory'), 'aria-label': tr('group.directory'),
            onClick: function () { setProjectDirOpen(function (open) { return !open }) }
          },
            h('span', { 'aria-hidden': 'true' }, '▦'), h('span', null, tr('nav.projects')),
            h('b', { 'aria-hidden': 'true' }, projectDirOpen ? '▴' : '▾')),
          projectDirOpen && h(React.Fragment, null,
            h('div', { className: 'dkw-dir-mask', onClick: function () { setProjectDirOpen(false) } }),
            h('div', { className: 'dkw-dir-pop', role: 'dialog', 'aria-label': tr('group.directory') },
              h('div', { className: 'dkw-dir-head' },
                h('strong', null, tr('group.directory')),
                h('button', { type: 'button', className: 'dkw-icon-btn', 'aria-label': tr('common.close'), onClick: function () { setProjectDirOpen(false) } }, '×')),
              projectDirectory()))),
        h('form', { className: 'dkw-row', onSubmit: runSearch, style: { flex: '0 1 260px' } },
          h(TextInput, { small: true, value: searchText, placeholder: tr('ws.searchPlaceholder'), onChange: setSearchText }),
          h('button', { type: 'submit', className: 'dkw-btn dkw-btn-sm', disabled: searchBusy }, tr('ws.search'))),
        viewName !== 'space' && viewName !== 'projects' && (viewName !== 'dashboard' || records.length > 0) &&
          h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm dkw-btn-primary', onClick: function () { onNew('project') } }, tr('ws.newProject')))

      var overlay = null
      if (searchOpen) {
        overlay = h(Modal, { title: tr('ws.search'), onClose: function () { setSearchOpen(false) }, wide: true },
          h('form', { className: 'dkw-row', onSubmit: runSearch },
            h(TextInput, { value: searchText, autoFocus: true, placeholder: tr('ws.searchPlaceholder'), onChange: setSearchText }),
            h('button', { type: 'submit', className: 'dkw-btn dkw-btn-primary', disabled: searchBusy }, tr('ws.search'))),
          searchRecords && searchRecords.length
            ? h('div', { className: 'dkw-list' }, searchRecords.slice(0, 60).map(function (r) {
                return h(RecordRow, { key: keyOf(r.id), record: r, records: records, onOpen: function (rec) { setSearchOpen(false); setOpenRecordId(rec && rec.id || null) } })
              }))
            : h('div', { className: 'dkw-muted', style: { fontSize: '12px' } }, searchBusy ? tr('common.loading') : tr('ws.searchEmpty')))
      }

      var openDrawer = openRecord ? h(Drawer, {
        title: (openRecord.title || tr('common.noneTitle')),
        onClose: trashDialog ? null : function () { setOpenRecordId(null) },
        icon: h('span', { className: 'dkw-pill dkw-pill-mute' }, kindLabel(openRecord.kind))
      }, h(RecordDetail, {
        record: openRecord, records: records, api: api, onDelete: requestDelete,
        onClose: function () { setOpenRecordId(null) },
        onOpenRecord: function (rec) { setOpenRecordId(rec && rec.id || null) },
        onEdit: function (rec) { setOpenRecordId(null); onEdit(rec) }
      })) : null

      var formDialog = null
      if (form) {
        if (form.kind === 'rule') {
          formDialog = h(RuleEditor, { h: h, records: records, api: api, editing: form.editing, onClose: function () { setForm(null) }, onSaved: function () { setForm(null); toast(tr(form.editing ? 'common.saved' : 'rule.created')) } })
        } else {
          formDialog = h(RecordForm, {
            h: h, records: records, api: api, kind: form.kind, editing: form.editing,
            groups: groups,
            defaultProjectId: form.defaults && form.defaults.defaultProjectId,
            defaultParentId: form.defaults && form.defaults.parentId,
            defaultGroupId: form.defaults && form.defaults.groupId,
            fixedProject: !!(form.defaults && form.defaults.defaultProjectId) && viewName === 'space',
            onClose: function () { setForm(null) },
            onSaved: function () { setForm(null); toast(tr(form.editing ? 'common.saved' : 'common.created')) }
          })
        }
      }

      return h('div', { className: 'dkw-root', 'data-theme': 'auto' },
        chrome,
        h('div', { className: 'dkw-layout' },
          nav,
          h('div', { className: 'dkw-main' },
            top,
            snap.error && snap.loaded && h('div', { className: 'dkw-banner dkw-banner-err dkw-error-banner', role: 'status' },
              h('span', { className: 'dkw-grow' }, tr('ws.stale', { error: snap.error })),
              h('button', { type: 'button', className: 'dkw-btn dkw-btn-sm', onClick: function () { api.refresh().catch(function () {}) } }, tr('ws.reload'))),
            body,
            overlay,
            openDrawer,
            formDialog,
            trashModal(),
            snap.toast && h('div', { className: 'dkw-toast', role: 'status' }, snap.toast))))
    }

    return { Workbench: Workbench, createWorkbenchStore: createWorkbenchStore, createApi: createApi }
  }

    function WorkbenchIcon(props) {
      return h('svg', {
        width: props.size, height: props.size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true'
      }, h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }),
      h('path', { d: 'M7.5 8v4M12 8v8M16.5 8v2' }))
    }

    // ---- Project registrations ----------------------------------------
    var workbenchKit = createWorkbench(React)
    var workbench = workbenchKit.Workbench
    var workbenchStore = workbenchKit.createWorkbenchStore()
    var workbenchApi = workbenchKit.createApi(workbenchStore)

    return {
      name: MODULE_ID,
      inject: ['slots', 'locale'],
      apply: function (ctx) {
        var effect = function (fn, label) {
          return typeof ctx.effect === 'function' ? ctx.effect(fn, label) : fn()
        }

        effect(function () {
          return ctx.locale.register(MODULE_ID, MESSAGES)
        }, 'dk-dsh-project: locale')

        var translate = ctx.locale.bind(MODULE_ID)
        // A live translation: follow the UI language (DSH locale) before falling back to our dictionaries.
        var runtimeTr = function (key, vars) {
          var text = null
          try {
            var val = translate(key)
            if (typeof val === 'string' && val && val !== key) text = val
          } catch (_) {}
          if (text == null) text = (MESSAGES[lang] && MESSAGES[lang][key]) || MESSAGES.zh[key] || MESSAGES.en[key] || key
          if (vars) text = text.replace(/\{(\w+)\}/g, function (m, name) { return Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m })
          return text
        }
        // Keep the module-level tr (used by the workbench views) aligned with the DSH locale.
        tr = runtimeTr
        effect(function () {
          var snap = ctx.locale && typeof ctx.locale.getSnapshot === 'function' ? ctx.locale.getSnapshot() : null
          if (snap && snap.active) setLang(snap.active)
          if (ctx.locale && typeof ctx.locale.subscribe === 'function') {
            return ctx.locale.subscribe(function (next) { if (next && next.active) setLang(next.active) })
          }
          return function () {}
        }, 'dk-dsh-project: language')

        effect(function () {
          if (typeof document === 'undefined' || !document.head) return function () {}
          if (document.getElementById(STYLE_ID)) return function () {}
          var style = document.createElement('style')
          style.id = STYLE_ID
          style.textContent = WORKBENCH_CSS + `
            .dkw-root{container-type:inline-size;color-scheme:dark;--wb-accent:#278870}
            .dkw-window-strip{flex:none;height:0}
            html[data-platform='darwin'] .dkw-window-strip{height:var(--dsh-frame-top-clearance,48px)}
            .dkw-grid>*,.dkw-stack,.dkw-card,.dkw-row>*{min-width:0;overflow-wrap:anywhere}
            .dkw-proj-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
            .dkw-tag{flex-shrink:0;white-space:nowrap}
            @container(max-width:760px){.dkw-grid,.dkw-two,.dkw-form-grid,.dkw-board{grid-template-columns:minmax(0,1fr)}.dkw-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.dkw-nav{width:54px;padding:8px 4px}.dkw-nav .dkw-nav-item{justify-content:center;padding:8px 4px}.dkw-nav .dkw-nav-label,.dkw-nav .dkw-nav-cap,.dkw-nav .dkw-brand span,.dkw-nav .dkw-nav-item .dkw-count,.dkw-nav .dkw-proj-label{display:none}.dkw-nav .dkw-nav-projects{display:none}.dkw-dir-wrap{display:block;flex:none}.dkw-page,.dkw-top{padding:9px}.dkw-card-actions{flex-wrap:wrap}.dkw-error-banner{margin:8px 9px 0}}
          `
          document.head.appendChild(style)
          return function () { style.remove() }
        }, 'dk-dsh-project: styles')

        // Main panel: the multi-project workbench.
        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: PANEL_ID }, function FullProjectMain() {
            return h(workbench, { h: h, api: workbenchApi })
          })
        })

        // Left navigation: one entry for Project (main panel).
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 34,
            label: function () { return tr('panel.label') }
          }, function LeftNavIcon(props) {
            return h(WorkbenchIcon, { size: (props && props.size) || 18 })
          })
        })
      }
    }
  }

  if (typeof window !== 'undefined' && window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === 'function') {
    window.__ModuleLoader__.load({
      id: MODULE_ID,
      factory: function (require) {
        return createPlugin(require('react'))
      }
    })
  }
})();
