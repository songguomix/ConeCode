import type { CatalogSkill } from './builtin';

export const PLANNING_SKILLS: CatalogSkill[] = [
  {
    id: 'acceptance-criteria',
    name: '需求与验收标准',
    description: '需求梳理。Use when turning a feature idea into a specification and measurable acceptance criteria.',
    tags: ['planning', 'requirements'],
    body: `# 需求与验收标准

1. 提取使用者、触发动作、目标结果和明确限制。对照现有入口，把已支持的行为、缺失行为和推测分开。
2. 按用户能独立完成的任务拆分。每条标准写成「给定初始状态，执行动作，观察结果」，加一条失败或取消路径。
3. 将「快、稳定、好用」换成可复测的指标和测量条件。缺失的阈值标为建议，不能冒充用户要求。
4. 检查标准是否冲突，尤其是离线与同步、撤销与永久操作。用风险最小的可逆假设填补一般空白。

交付一张编号表，列出场景、预期、验证方式和依据。例如「队列有两条消息，取消第一条后仅第二条可发送」。仅要求规格时不实施。`,
  },
  {
    id: 'implementation-plan',
    name: '实施拆解与依赖排序',
    description: '实施计划。Use when a multi-module change needs ordered milestones, dependencies and checkpoints.',
    tags: ['planning', 'delivery'],
    body: `# 实施拆解与依赖排序

1. 从目标行为反查入口、接口、状态、存储和现有测试。只引用实际找到的路径，明确不可改范围。
2. 先验证最可能推翻方案的假设。给每个工作项标注前置项、写入文件、可观察结果和验收命令。
3. 按可独立验收的纵向功能切片。共享同一接口或锁文件的工作先定契约再合并，只有互不写入才并行。
4. 推演任一中间步骤失败时是否仍可运行。对跨版本变化安排兼容窗口，并保留最小回退点。

输出依赖顺序、可并行项和首个可运行里程碑。分清计划与实际执行结果，不把未来的测试写成已通过。`,
  },
  {
    id: 'architecture-decision',
    name: '架构选型与决策记录',
    description: '架构选型。Use when comparing technical approaches or writing an architecture decision record (ADR).',
    tags: ['planning', 'architecture'],
    body: `# 架构选型与决策记录

1. 写清待决问题、现有依赖方向、数据归属、团队约束和必须维持的性质。区分硬限制与偏好。
2. 至少比较维持现状和一个可行变体。用相同业务量评估延迟、失败隔离、部署难度、维护负担及迁出成本。
3. 对决定胜负但证据薄弱的一项设计最小实验。记录输入规模、测法和反例，不能测时保留不确定性。
4. 选出推荐项，说明它牺牲了什么、何时应重评。例如单机方案在必须多实例并发写入时重新评估。

交付短 ADR，含背景、候选、证据、决策、后果与复审条件。未正式采纳时标为提案。`,
  },
  {
    id: 'change-impact',
    name: '变更影响分析',
    description: '改动影响面。Use when tracing the blast radius of a symbol, schema, setting or behavior before changing it.',
    tags: ['planning', 'dependencies'],
    body: `# 变更影响分析

1. 锁定变更对象的声明、导出别名和真实值。分别沿调用链向上找入口，向下找副作用与持久化。
2. 补查静态引用漏掉的字符串注册、事件名、配置键、动态导入、生成文件来源和外部消费者。
3. 用旧调用方读新值、新调用方读旧值各推演一次。标注编译期可发现、运行时才暴露和未知的风险。
4. 将每个高风险点映射到一个可观测场景。例如重命名键后，用旧偏好文件启动，看原值能否继续生效。

只做分析时保持只读。交付「位置、消费者、破坏条件、验证方式」清单，未覆盖的仓库或下游明确标出。`,
  },
  {
    id: 'state-machine',
    name: '业务状态机建模',
    description: '状态流转。Use when overlapping flags or lifecycle events need explicit transitions and invariants.',
    tags: ['architecture', 'state'],
    body: `# 业务状态机建模

1. 收集产生和消费状态的全部事件，区分互斥阶段与独立属性。不要把权限、网络状态都塞进同一个枚举。
2. 列出「当前阶段、事件、守卫、下一阶段、副作用」。为重复开始、取消后成功、失败后重试明确处理规则。
3. 让状态转换可以独立计算，异步工作在边界执行，返回事件携带所属实例标识。终态不能被旧事件复活。
4. 从初始态遍历迁移表，检查不可达状态和非预期死路。测试每个合法边与至少一个非法事件，断言副作用次数。

交付转换表、必须成立的约束与一个原先会出错的事件序列。实施时保留旧持久化状态的读取路径。`,
  },
  {
    id: 'dependency-upgrade',
    name: '依赖升级与兼容迁移',
    description: '依赖升级。Use when migrating a package or runtime across versions and reconciling compatibility changes.',
    tags: ['maintenance', 'dependencies'],
    body: `# 依赖升级与兼容迁移

1. 从清单、锁文件、CI 和运行环境确认包管理器、当前解析版本、目标范围及直接或传递依赖关系。
2. 查对应版本的官方变更记录。逐项映射已用 API、对等依赖、引擎、原生 ABI 和模块格式的变化。
3. 按授权范围用原工具更新最小依赖集合，保留锁文件。检查新增生命周期脚本与无关版本漂移，不能靠强制忽略冲突交付。
4. 在隔离环境按锁文件重装，运行受影响调用点、类型检查及产物导入。若有原生模块，额外核实目标运行时加载。

交付版本前后表、必要代码迁移、已测环境和回退所需的成对清单与锁文件。`,
  },
  {
    id: 'environment-doctor',
    name: '开发环境诊断',
    description: '环境排障。Use when local setup fails or a project works on one machine but not another.',
    tags: ['diagnostics', 'environment'],
    body: `# 开发环境诊断

1. 从项目固定版本、CI 镜像和安装说明提取基线，记录操作系统、CPU、实际二进制路径、运行时与包管理器版本。
2. 比较交互终端、构建进程和 GUI 启动的工作目录、PATH 查找结果与环境变量是否存在。禁止倾倒全量环境或密钥。
3. 找到首次失败的最小命令，逐项排除架构不符、大小写、权限、代理、缓存和工作区依赖提升。一次只改变一个条件。
4. 优先使用项目现有版本管理与隔离环境。诊断时不删除缓存、不改全局配置。修复获授权后在新进程重跑最小命令与原命令。

交付差异表、首个有因果证据的偏差和可重复的验证步骤。`,
  },
  {
    id: 'merge-conflicts',
    name: 'Git 冲突合并',
    description: '合并冲突。Use when resolving Git merge, cherry-pick or rebase conflicts while preserving both intents.',
    tags: ['git', 'maintenance'],
    body: `# Git 冲突合并

1. 用 git status 和 git ls-files -u 确认进行中的操作、冲突路径与已有用户改动。核对基线和两侧提交，rebase 时不要按分支名称猜 ours 和 theirs。
2. 对每处冲突分别还原双方意图，检查一方重命名而另一方修改、删除与修改、二进制和生成文件等特殊情况。
3. 获准解决时只编辑冲突范围，保留双方有效行为。锁文件先合并清单，再用匹配版本的包管理器重建并检查漂移。
4. 检查残留冲突标记、git diff --check 和双方相关测试。分别报告内容已解决与索引仍未合并的路径。

不擅自暂存、继续变基、提交、重置或推送。无法合并的互斥语义列出具体影响。`,
  },
  {
    id: 'feature-rollout',
    name: '功能开关与灰度方案',
    description: '灰度开关。Use when designing a feature flag, staged rollout, kill switch or flag removal.',
    tags: ['planning', 'rollout'],
    body: `# 功能开关与灰度方案

1. 定义开关负责人、默认值、生效范围与清理条件。区分用户偏好、实验分组和访问权限，权限仍由可信端判断。
2. 明确配置优先级、过期策略和离线行为。用稳定分组键保持同一对象跨请求一致，验证比例边界和显式覆盖。
3. 对开、关、配置缺失、旧客户端分别走读写路径。若新格式已写入，验证关闭后旧路径仍能读取或设计迁移。
4. 选择成功指标和保护指标，说明分母、观察周期、暂停条件与恢复动作。阈值未定时给建议并注明依据。

交付分阶段计划、回退演练与清理清单。未经发布授权不改变线上流量。`,
  },
  {
    id: 'incident-postmortem',
    name: '故障复盘与整改',
    description: '事故复盘。Use when reconstructing an incident timeline, impact, contributing causes and follow-up actions.',
    tags: ['operations', 'incident'],
    body: `# 故障复盘与整改

1. 只读收集脱敏告警、日志、变更和恢复记录。统一时区，标注时钟偏差以及首次异常、发现、缓解、完全恢复时刻。
2. 估算受影响对象与时间窗，说明分母和缺失样本。将用户可见影响与内部噪声分开。
3. 用证据连接触发因素、放大机制和未及时发现的原因。对每个假设写出能推翻它的观测，不能把时间相邻当作因果。
4. 分别提出预防、检测和恢复措施，给每项安排可复测的验收条件。例如演练依赖超时后队列能否清空。

输出无责时间线、证据链接、未解问题与按影响排序的措施。负责人和日期缺失时标待定。`,
  },
];
