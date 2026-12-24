import type { CatalogSkill } from './builtin';

export const DATA_SKILLS: CatalogSkill[] = [
  {
    id: 'schema-migration',
    name: '数据库结构迁移',
    description: '数据库迁移。Use when changing tables, constraints or persisted schemas across application versions.',
    tags: ['data', 'migration'],
    body: `# 数据库结构迁移

1. 查迁移历史、数据库版本、实际读写方、表规模和 DDL 锁行为。统计空值、重复值和旧枚举，评估新约束能否成立。
2. 先增加兼容字段，再部署兼容读写。按稳定键分批回填并存检查点，明确并发写入时哪一侧为准，避免覆盖新值。
3. 比对行数、业务总量和异常样本，验证旧版与新版均可读。切读后保留观察期，将删除旧列拆为单独的后续动作。
4. 在隔离副本演练全新安装、旧版升级、半途失败后续跑和回退。区分可逆结构与需要备份恢复的数据损失。

交付迁移顺序、校验查询和停止条件。不得将演练直接应用于生产数据。`,
  },
  {
    id: 'query-plan',
    name: 'SQL 查询与索引优化',
    description: '慢 SQL。Use when diagnosing query plans, N+1 reads, missing indexes or costly pagination.',
    tags: ['data', 'sql', 'performance'],
    body: `# SQL 查询与索引优化

1. 捕获脱敏参数类型、查询次数、数据分布、现有索引和耗时。先区分连接等待、锁等待、往返次数与单条执行成本。
2. 在代表性数据上读执行计划，对比估算行数、实际行数、扫描和临时排序。带执行的分析可能产生写入，仅在安全副本使用。
3. 根据过滤、连接、排序和选择性设计一个候选改动。对 N+1 先尝试批量读取，对深分页评估唯一排序键与游标。
4. 对稀疏和高频参数分别复测冷暖样本。逐行比较结果、顺序、重复与空值语义，评估新增索引的空间和写入成本。

报告计划差异、样本数、耗时分布和退化条件。没有数据时只给候选与验证查询。`,
  },
  {
    id: 'transaction-consistency',
    name: '事务与并发一致性',
    description: '事务一致性。Use when concurrent writes risk lost updates, double allocation, partial commits or deadlocks.',
    tags: ['data', 'concurrency'],
    body: `# 事务与并发一致性

1. 用一句话定义不可违反的业务条件，例如库存不能为负。标出读、检查、写、提交、通知分别发生在哪个连接上。
2. 画出两个事务交错执行的最短反例，核实数据库实际隔离级别、锁粒度和唯一约束。区分进程内互斥与跨实例保护。
3. 优先比较条件更新、唯一约束、版本号与显式锁。统一加锁顺序，检查受影响行数。外部副作用安排在可恢复的提交边界。
4. 用两个独立连接和同步屏障复现冲突，注入提交前失败及提交后断连。只对可安全重试的事务做有界重试。

交付时序、最终数据断言和失败恢复路径。仅有串行测试时明确并发性质尚未证实。`,
  },
  {
    id: 'cache-invalidation',
    name: '缓存一致性与失效',
    description: '缓存失效。Use when stale reads, cache stampedes, eviction or incorrect cache keys affect correctness.',
    tags: ['backend', 'cache'],
    body: `# 缓存一致性与失效

1. 画出从源数据到进程、共享缓存、客户端的读取层次。为每层记录键、作用域、有效期、写入者和允许的陈旧时间。
2. 检查键是否包含租户、权限、语言、过滤条件与格式版本。区分未命中、空结果、依赖出错，避免把临时错误长期缓存。
3. 推演旧请求迟到覆盖新值的顺序，选择版本校验、提交后失效或单键合并请求。并发刷新失败时也要释放占位。
4. 用可控时钟测试到期前后、并发冷启动、源更新、权限切换和缓存不可用。断言返回版本与源访问次数。

交付失效矩阵、过期上界和命中率测法。排查时不用全量清空共享缓存掩盖原因。`,
  },
  {
    id: 'resilient-http',
    name: 'HTTP 超时与重试',
    description: '网络重试。Use when an HTTP client needs deadlines, cancellation, backoff or rate-limit handling.',
    tags: ['backend', 'network'],
    body: `# HTTP 超时与重试

1. 找出 SDK、代理和业务层已有的超时与重试，算出嵌套后的最大请求次数。定义总时限并把剩余预算传给每次尝试。
2. 按接口语义划分可重试错误。写请求已发出但结果未知时先查状态或复用服务端认可的幂等键，禁止盲重发。
3. 对暂时性错误使用带抖动的有界退避。解析 Retry-After 的秒数与日期，若等待会超预算则返回可恢复状态。取消信号应中断等待与请求。
4. 用假时钟和模拟响应测试 429 后成功、持续 503、永久错误、断连和等待中取消。断言请求次数、总耗时和清理。

交付错误分类、预算计算和最终用户可见结果。`,
  },
  {
    id: 'job-queue',
    name: '后台任务与可靠队列',
    description: '后台队列。Use when designing durable workers, job leases, retries, dead letters or crash recovery.',
    tags: ['backend', 'queue'],
    body: `# 后台任务与可靠队列

1. 明确投递语义、任务唯一键、顺序边界和并发额度。记录入队、领取、续租、完成确认及失败转移的持久化时点。
2. 使用原子领取和租约所有者校验，阻止过期工作者覆盖新结果。副作用用业务幂等键去重，不能仅依赖消息确认。
3. 将暂时错误与永久错误分开。设置重试上限和隔离队列，限制单个坏任务对其他租户的阻塞，保留可追踪的失败原因。
4. 在隔离任务中模拟领取后退出、副作用成功但确认前退出、重复投递和取消。核对最终记录、执行次数及积压是否恢复。

交付状态表、重放前置条件及队列最老任务年龄等监测项。未授权不重放真实任务。`,
  },
  {
    id: 'webhook-delivery',
    name: 'Webhook 事件接收',
    description: 'Webhook 对接。Use when implementing inbound event verification, deduplication and out-of-order delivery.',
    tags: ['backend', 'integration'],
    body: `# Webhook 事件接收

1. 核对提供方对应版本的事件格式、确认期限、重投策略与测试样例。标记原始请求体何时被框架解析或改写。
2. 用官方库按规范在原始字节上验证签名与时效，再校验事件类型、来源账号和资源归属。密钥仅来自现有安全配置。
3. 用来源作用域和事件 ID 持久去重，可靠接收后按协议确认。对乱序更新比较资源版本或回查权威状态，避免旧事件回滚新值。
4. 用本地固定样例验证有效、无效、过期、重复、反序和入库失败，断言响应及业务副作用次数。禁止向真实订阅端发送测试消息。

交付事件映射、响应策略及脱敏排障字段。`,
  },
  {
    id: 'data-import-export',
    name: '批量导入与导出',
    description: '数据导入导出。Use when moving CSV, JSON or spreadsheet records with validation and reconciliation.',
    tags: ['data', 'files'],
    body: `# 批量导入与导出

1. 只读抽样首尾与异常行，识别编码、分隔符、表头、时区和字段精度。为编号、金额、空字符串和缺失值写出转换规则。
2. 构造源列到目标字段的映射，明确重复键保留策略和错误行处置。使用标准解析器处理带引号换行、大整数与前导零。
3. 先在副本预演，分批处理并记录原始行号。导出到电子表格时按目标格式防止文本被解释为公式，原文件保持不变。
4. 核对输入记录数等于新增、更新、跳过、拒绝之和。重读输出，对照业务合计并抽查边界行，再验证重复导入行为。

交付映射、对账结果和脱敏拒绝原因。区分逻辑记录与物理行号。`,
  },
  {
    id: 'offline-sync',
    name: '离线同步与冲突处理',
    description: '离线同步。Use when reconciling local edits with remote revisions after reconnects or device changes.',
    tags: ['data', 'sync'],
    body: `# 离线同步与冲突处理

1. 定义稳定对象 ID、操作 ID、基础版本、同步游标与删除标记。明确服务端和本地分别对哪些字段有最终决定权。
2. 本地修改与待发记录保持原子性。服务端按操作去重，拉取结果成功落地后才推进游标。重连时隔离不同账号的队列。
3. 比较共同基线、本地与远端三份值。自动合并独立字段，同字段冲突保留可恢复副本。不要只用设备时间覆盖删除或编辑。
4. 模拟两端离线编辑、删除对编辑、确认丢失、分页中断和切换账号。重放至稳定，核对双方数据与剩余冲突数。

交付冲突决策表和收敛证据，列出需要保留历史版本的情形。`,
  },
  {
    id: 'backup-restore',
    name: '备份恢复演练',
    description: '恢复演练。Use when checking backup completeness, restore procedures or recovery objectives in isolation.',
    tags: ['data', 'operations'],
    body: `# 备份恢复演练

1. 列清需一起恢复的数据库、附件、配置、版本与密钥引用，确认快照一致性时间点和依赖顺序。报告中不写凭据或原始用户数据。
2. 只读验证备份清单、校验值和工具版本。建立独立空目标，检查连接地址、路径和外部通知均已隔离，不覆盖运行中的实例。
3. 获得演练授权后按依赖顺序恢复，记录各阶段耗时与所需空间。校验约束、记录数量、附件引用与代表性业务读取。
4. 用恢复点距模拟事故的间隔评估数据损失，用恢复至可用的耗时评估恢复时间。与目标分别比较，列出缺失材料。

交付可复现步骤、实测时间与失败点。仅检查清单时明确标为未实际恢复。`,
  },
];
