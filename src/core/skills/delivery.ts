import type { CatalogSkill } from './builtin';

export const DELIVERY_SKILLS: CatalogSkill[] = [
  {
    id: 'flaky-test',
    name: '偶发测试失败定位',
    description: '不稳定测试。Use when a test fails intermittently, in parallel, or only in a particular suite order.',
    tags: ['testing', 'diagnostics'],
    body: `# 偶发测试失败定位

1. 保存失败时的随机种子、执行顺序、并发度、时区、耗时和首个断言。用相同输入建立失败次数与总次数基线。
2. 对照单例、整组串行与并行。顺序相关时二分前置用例，排查未复原的全局变量、模拟时钟、端口、文件和订阅。
3. 用显式事件或可控屏障固定可疑时序，确认旧逻辑可稳定失败。定位到产品竞态时修复产品逻辑，保持断言强度。
4. 用原种子、反序和默认并发复跑，报告实际样本数。不要通过延长休眠、增加重试或跳过用例掩盖问题。

交付最小触发组合、泄漏来源与前后失败率。连续通过仍要说明样本限制。`,
  },
  {
    id: 'browser-journey',
    name: '浏览器端到端验收',
    description: '浏览器 E2E。Use when proving a web user journey through real interactions, persistence and recovery.',
    tags: ['testing', 'browser'],
    body: `# 浏览器端到端验收

1. 从用户目标写出起始数据、可见动作和可验证终点，选用本地或获准的测试环境。涉及付费、通知或真实数据变更时改用隔离替身。
2. 沿用项目现有浏览器测试框架。手工使用 ConeCode 浏览器时先导航和读取页面结构，再按最新引用点击或填写，重绘后重新取引用。
3. 优先按角色和名称定位，等待业务状态。检查成功路径、服务失败后重试、刷新或返回后的持久化，避免固定等待和直接篡改状态。
4. 失败时保存首个偏差、控制台错误和脱敏请求结果。用新上下文复跑，确认用例不依赖上一轮数据。

交付操作、预期、实际结果对照表。区分真实服务与模拟边界，不把页面加载当成功。`,
  },
  {
    id: 'contract-tests',
    name: '接口契约回归',
    description: '契约测试。Use when proving client and provider compatibility across payload or protocol versions.',
    tags: ['testing', 'contract'],
    body: `# 接口契约回归

1. 对照生产者序列化代码、消费者解析代码和已脱敏的真实样例。标注必需、可选、可空、默认值和错误信封。
2. 形成旧生产者与新消费者、新生产者与旧消费者的组合表。把未知枚举、额外字段、空列表和成功但无主体列为独立样例。
3. 调用实际编码与解析入口，使用独立的固定预期。既验证结构也验证业务决定，例如无更新响应缺少版本时不应触发下载。
4. 用一个故意缺少必填字段的反例确认测试能够拒绝不兼容变化。把预期不支持的组合与意外失败分开。

交付版本矩阵、最小请求响应样例和失败所在的字段路径。`,
  },
  {
    id: 'property-tests',
    name: '性质测试与边界生成',
    description: '性质测试。Use when parsers, transforms or algorithms need generated inputs, invariants and shrinking.',
    tags: ['testing', 'properties'],
    body: `# 性质测试与边界生成

1. 先定义独立于实现的性质，如规范化幂等、可逆范围内读写往返、排序后元素多重集合不变。写清有损转换的例外。
2. 根据输入约束构造生成器，混入空值、重复值、极值、组合字符与截断数据。合法和非法域分别断言，避免大量过滤使测试空转。
3. 优先用现有框架，记录种子、规模和运行次数。没有专用库时以确定性枚举覆盖小域，配合简单参考实现交叉校验。
4. 失败后在保持前提的情况下缩短输入，保存最小反例为独立回归用例。复跑原种子与其他种子。

交付性质、覆盖范围、最小反例及未探索的输入域。`,
  },
  {
    id: 'load-benchmark',
    name: '负载与容量基准',
    description: '容量压测。Use when measuring throughput, saturation, tail latency or a capacity limit in a test environment.',
    tags: ['testing', 'performance'],
    body: `# 负载与容量基准

1. 指定获准的隔离目标、流量上限和停止条件。记录硬件、数据量、请求比例、并发模型及成功标准，不对未知或生产地址施压。
2. 小样本先核对响应内容。分离预热、稳态、阶梯加压与恢复阶段，保持前后版本输入一致，排除负载生成端先饱和。
3. 同时记录到达率、完成率、失败与超时、延迟分位数、队列和资源占用。超时不能从总请求数中消失，低样本不夸大尾部精度。
4. 重复关键负载点，找出首次持续违背目标的区间，降载后观察积压能否消退。区分排队时间与执行时间。

交付条件、数据表、瓶颈证据和可信容量区间。只测单函数时不推断系统吞吐。`,
  },
  {
    id: 'ci-failure',
    name: 'CI 流水线排障',
    description: 'CI 失败。Use when a pipeline breaks in checkout, install, build, test or artifact transfer.',
    tags: ['delivery', 'ci'],
    body: `# CI 流水线排障

1. 锁定失败提交、事件、作业矩阵和首个非零步骤。把后续取消、缺失制品与清理错误从首因中分离。
2. 追踪复用工作流、默认工作目录、运行器镜像、版本固定、缓存键和制品名称。对比最近成功运行，敏感变量只检查可用性。
3. 在干净的隔离环境复现最小失败步骤，分别验证无缓存与命中缓存。区分权限边界、外部不可用与代码错误。
4. 如需修改，保持必要检查和最小权限。验证脚本退出码能传出管道，检查矩阵依赖及制品消费方。不要为通过 CI 关闭失败检查。

交付失败节点、日志证据、本地复现和远端确认状态。未实际重跑远端时明确注明。`,
  },
  {
    id: 'container-build',
    name: '容器构建与运行验证',
    description: '容器化。Use when writing or fixing a Dockerfile, multi-stage image or container startup process.',
    tags: ['delivery', 'container'],
    body: `# 容器构建与运行验证

1. 从项目清单识别构建工具、运行时依赖、目标架构、监听地址、可写路径和健康检查。检查构建上下文是否包含凭据或本机产物。
2. 按锁文件安装并分离构建与运行阶段。复制实际运行必需的文件，核对原生库 ABI、证书与文件所有权。敏感值不进入层或构建参数。
3. 使用非特权用户和能接收终止信号的入口。在授权的本地环境做干净构建，验证默认命令、就绪状态、只读目录和停止行为。
4. 对照冷构建与仅源码变化时的缓存命中，记录镜像大小、平台、启动结果。未实际运行的平台单列。

交付本地构建与验证方法，禁止擅自推送镜像或部署。`,
  },
  {
    id: 'observability',
    name: '日志指标与链路追踪',
    description: '可观测性。Use when instrumenting structured logs, metrics, spans or actionable alerts.',
    tags: ['operations', 'telemetry'],
    body: `# 日志指标与链路追踪

1. 从待回答的运维问题倒推测量边界，例如请求慢在排队、依赖还是渲染。查项目现有日志器、指标库和采样规则。
2. 让关联 ID 穿过异步边界并在必要位置建立父子跨度。指标标签只用有限类别，用户 ID、完整地址、原始提示词和凭据不得作为标签。
3. 为成功、失败、超时、取消分别记一次终态。给计数器明确分母、直方图明确单位，区分重试次数与用户操作次数。
4. 用本地收集器或内存替身跑已知数量的请求，核对计数、跨度闭合、脱敏和采集失败对主流程的影响。

交付事件字段表、示例查询与告警对应的排查动作。未获授权不接入外部采集端。`,
  },
  {
    id: 'config-precedence',
    name: '配置合并与启动校验',
    description: '配置优先级。Use when defaults, files, environment variables and user overrides disagree or need validation.',
    tags: ['delivery', 'config'],
    body: `# 配置合并与启动校验

1. 沿加载顺序追踪默认值、配置文件、环境变量、命令行及界面覆盖。标注生效时点、作用域和最终读取位置。
2. 给每个关键字段明确缺失、空串、零、false、null 与非法值语义。检查深合并时数组替换规则、废弃别名和旧配置迁移。
3. 在入口解析和校验，错误应指向字段与来源。敏感项仅显示来源和是否配置，避免输出原值。必需依赖与可选功能分别处理。
4. 用隔离配置覆盖默认启动、两源冲突、无效输入、修改后重载及重启。断言消费者读取的值，避免仅验证解析对象。

交付优先级表、有效来源和是否需要重启。诊断时保留用户原有设置。`,
  },
  {
    id: 'release-notes',
    name: '版本更新说明',
    description: '版本说明。Use when writing a user-facing changelog, upgrade notes or migration guide between releases.',
    tags: ['delivery', 'release'],
    body: `# 版本更新说明

1. 确认目标版本、比较基线和实际包含的变更。检查合并记录、回退、开关默认值与产物平台，排除未纳入版本的工作区改动。
2. 按用户能观察到的结果合并重复提交，组织为新增、修复、兼容变化、已知限制。每条说明影响对象和必要动作。
3. 破坏性变化单独列出旧行为、新行为、迁移顺序与回退前提。性能数字附测量环境，没有证据时不写百分比。
4. 对照最终差异核实版本号、路径和链接。区分已构建、已验证、已发布，内部敏感信息不得进入对外文案。

输出可直接使用的 Markdown 草稿与独立的待核实项。撰写说明不执行发布、打标签或推送。`,
  },
];
