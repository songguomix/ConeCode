---
feature: ui-blocks
status: implemented-v1
---

# AI 组件库与工作台布局 v1

## 从一句话开始

在 Work 会话中输入“在 ConeCode 侧栏顶部放预览入口，底部放一个名叫交付进度的区块，包含测试通过勾选框和检查次数计数器”。支持工具调用的当前模型可以用 `ui_catalog` 发现公开组件，用 `ui_propose` 提交变更。用户可以查看差异、拒绝或应用，然后通过通知或设置撤销。模型服务仍遵循原有提供商和计费设置，本地学习完全独立。请求中的文字与模型生成的工具参数仍属于正常对话历史，不要包含凭据。

工具定义在 `src/core/tools/definitions.ts`，执行分派在 `src/stores/chat.store.ts`。界面提案由 `src/stores/blocks.store.ts` 在本机校验。Chat、计划、审核、RSI、后台和委派任务无法应用变更。当前会话、运行所有权、中止信号、草稿基线、固定状态和存储版本都参与检查。切换会话取消未决提案，不会替用户确认。自动学习模式与 AI 提案审批彼此独立。

`ui_catalog` 无参数，只返回公开规格和例子。`ui_propose.changes` 是编码为字符串的 JSON 数组，限 12000 个字符、1 至 12 项。以下是编码前的值。

```json
[
  {"id":"sidebar","size":300},
  {"id":"preview","zone":"top","index":0},
  {"manifest":{"protocol":1,"id":"ai.delivery","version":"1.0.0","name":"交付进度","description":"在本机记录进度","zone":"bottom","permissions":[],"controls":[{"type":"check","label":"测试通过"},{"type":"counter","label":"检查次数"}]}}
]
```

`index` 是目标区域移除本实例后的零基下标。省略时放到末尾。`visible` 只改变入口。复用原有 `ai.*` ID 可替换控件定义，同位置且内容一致的控件保留值。移动已有实例另给 `zone`。预览会提示值重置。AI 不能获得 `theme.read`、取消固定、替换用户导入的区块或修改自适应设置。工具仅回传状态，例如 `applied`、`declined`、`cancelled`、`unavailable` 或 `invalid or restricted proposal`。不会回传现有布局、项目名、统计、控件值或本机错误。

## 开发、注册和调试

类型和校验入口是 `src/core/blocks/index.ts`。可在开发工具中调用 `new BlockRegistry().register(manifest)` 校验，`list` 和 `get` 用于发现，`unregister(id)` 仅移除该注册表中的扩展。实际安装走 **设置 → 界面与个性化 → 区块管理 → 导入区块**，选择 [最小示例](../../../examples/blocks/note.json) 或 [交互示例](../../../examples/blocks/checklist.json)。检查 ID、版本、来源、预览和权限后选择“授权并安装”。无需修改宿主。区块管理中选择区域、调序、展开详情、重置或卸载。卸载保留布局引用和控件值，重新安装同一兼容清单可恢复。明确移除引用后再安装会初始化值。若声明不兼容，检查提示后修正并重试。

| 字段 | v1 规则 |
|---|---|
| `protocol`、`version` | 协议必须为数字 1，组件版本为三段数字。更高协议先拒绝加载 |
| `id` | 单实例，类型与实例同 ID。两个以小写字母开头的段，中间一个点，每段支持小写字母、数字和连字符。`core.*` 和 `ai.*` 保留 |
| `name`、`description` | 最多 32 和 140 字符。按普通文本渲染 |
| `zone` | `top` 或 `bottom`。禁止嵌套、外链、脚本、HTML、命令和未知字段 |
| `controls` | 1 至 8 个控件。`label` 最多 100 字符。`text` 展示文字，`check` 保存 0/1，`counter` 保存 0 至 9999，`select` 有 2 至 8 个不重复的 `options`，保存零基下标 |
| `permissions` | 默认 `[]`。`status` 需要显式声明并经用户确认的 `theme.read`，只显示当前深浅色。无主进程、网络、文件、密钥、剪贴板、其他区块或命令访问 |

导入文件不超过 16 KiB，规范化清单不超过 4096 个 JS 字符。最多 16 个扩展位置。`context.ts` 把 `control.change` 的 `index` 和 `value` 限制在当前清单内。宿主在挂载时绑定，预览暂停，折叠、隐藏、版本更新和卸载释放旧绑定。主题通过宿主 Zustand 选择器更新，声明式组件没有自定义代码执行环境。渲染错误由局部 React 边界提供重试与停用。导入错误不执行清单。已安装清单不兼容时保留缺失位置，暂停学习。外部 DSH worker 的运行、兼容、审批仍走原链路。原生 worker 具备不同的代码执行边界，所以不把它加载进 UI。

## 区域清单与约束

| 主应用位置 | 依赖及状态 | v1 能力与限制 |
|---|---|---|
| `src/components/layout/Sidebar.tsx` 面板菜单 | `ui.store.ts` 的原始开关 | `terminal`、`background`、`subAgents`、`changed`、`review`、`preview`、`worktrees`、`remote`、`computer` 可在 `menu`、`top`、`bottom` 间移动、排序、隐藏、固定。只移动入口，权限和面板本体不变 |
| 侧栏上下扩展位 | `Controls.tsx` 和 `blocks.store.ts` | 声明式控件，可折叠、隐藏、移动和固定。高度由内容和滚动区限制 |
| `AppShell.tsx` 与 `panelLayout.ts` | `useSplitSizes.ts` 和旧 UI store | `sidebar` 200–480 px，`editor` 20–80%，`preview` 280–720 px，`terminal` 120–640 px。默认分别 260、50、480、280。小窗口按原分栏逻辑临时收缩，不覆盖保存值 |
| 对话、RSI、编辑器实例、终端会话 | `ChatView`、`RsiView`、`EditorPanel`、`TerminalPanel` 和各业务 store | 核心视图由宿主掌管。编辑布局只改草稿，保持组件树稳定，不重新创建输入区或更换业务状态 |
| 项目树、会话列表、模式选择、标题与窗口按钮、输入工具栏 | Sidebar、TitleBar、ChatInput 及工作区和对话状态 | 保持原位置、模式和快捷键，未开放替换。文件选择和未保存输入不进入布局 |
| 设置、审批、插件市场、更新、截图与电脑预览窗口 | `SettingsModal.tsx`、原有 IPC 和专用入口 | 系统必需。设置提供管理入口。安全与专用窗口不允许扩展替换 |

所有区域单实例。“设置 → 界面与个性化 → 编辑布局”使用临时列表，拖动手柄显示合法放置区域，或用 Tab、区域菜单、箭头按钮和滑块调整。最多保留 40 个草稿状态。完成后整批应用，取消或 Esc 丢弃。设置中直接调整则逐项保存。布局方案最多 8 套，可按当前主根目录的本地 SHA-256 摘要筛选。切换是显式操作，活动布局和学习仍是设备配置级。导出文件仅含布局结构和 ID，可能暴露扩展名称标识。导入上限 32 KiB，只允许 v1，不含清单、权限、控件值及统计，先预检再应用。

## 自适应与隐私

`adaptation.ts` 的 `policy` 集中定义阈值。仅聚合用户可信点击打开入口、手动调整、面板关闭或窗口失焦前的有限活跃时长和明确反馈。初始化、恢复、插件、AI 和算法操作不作为打开证据。不记录原始按键、路径、文本或文件，不新增传输通道。关闭或暂停停止采集和推断。按 UTC 日分桶，启动和写入时裁剪到 30 天，最近 7 天使用权重 1，其余 0.55。每次活跃时长最多计 60 秒。

频率、活跃日数、手动操作、时长分别按 10 次、5 天、4 次、180 秒归一并截顶，权重为 0.65、0.17、0.08、0.05。另加 0.1 乘以反馈比值，即接受数减拒绝数减两倍撤销数，除以总反馈数加一。最低 3 个活跃日、10 次打开、60 分，且领先上一入口至少 22 分。手动指定、固定、隐藏和排除项不参与。只交换相邻菜单入口。建议需要用户应用，自动模式只在主视图首次渲染前执行，每个 UTC 日一次，两端 7 天内不再调整。忽略或撤销冷却 30 天，稍后推迟一天。不再建议排序会持久关闭排序。记录页最多展示最近 20 项。

## 数据、恢复和回滚

`storage.ts` 保存 `conecode.blocks.v1`，包括模式版本、修订、时间、布局、设置、日桶、决策、命名方案、一步撤销和恢复前快照。主记录上限 320000 JS 字符。使用 Web Locks 串行写入，比较原始版本后按单键提交，无 Web Locks 时仅提供版本检查。独立 `.backup` 仅保留一份布局。统计合并 400 ms，拖动在抬起或 120 ms 停顿时写入。强制杀进程可能丢失尚未提交的最后变更。存储失败保持原界面，冲突时重新读取后再编辑。首次使用从已有 UI store 读取四个尺寸，不改写原键或历史数据库。迁移可重复。结构损坏按备份、内置默认顺序降级。

恢复默认界面保留学习历史、扩展及控件值并暂停学习，撤销恢复不会自动重新启用学习。清除学习删除统计和反馈；全部重置另清除布局方案与控件值，保留已安装清单。`Ctrl/Cmd+Shift+F10` 切换到 `conecode.blocks.classic`，恢复原有菜单和分栏存储。可在设置关闭原版模式。降级旧版将忽略新键。故障排查先用原版模式，再检查区块管理中的缺失项和存储错误。

## 验证

在仓库根按 [README](../../../README.md) 安装依赖并生产构建。`./node_modules/.bin/vitest run src/core/blocks src/stores/blocks.store.test.ts src/stores/agentloop.test.ts` 验证协议、存储、可控时钟及真实聊天工具分派。`node scripts/verify-blocks.mjs` 使用离线浏览器和本地模型替身，`node scripts/verify-blocks-electron.cjs` 使用临时用户目录加载原生主进程。测试输出写入 `coverage/blocks-*`。截图和时间数据应与当次构建一起审核。
