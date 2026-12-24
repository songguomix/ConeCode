import type { CatalogSkill } from './builtin';

export const DESKTOP_SKILLS: CatalogSkill[] = [
  {
    id: 'electron-ipc',
    name: 'Electron IPC 全链路核对',
    description: 'IPC 通信。Use when wiring or diagnosing Electron renderer, preload and main-process channels.',
    tags: ['desktop', 'electron', 'ipc'],
    body: `# Electron IPC 全链路核对

1. 从调用端逐层核对类型声明、桥接方法、通道名、主进程处理器及返回值。分别列出请求响应和持续订阅。
2. 主进程校验调用来源、参数、工作区归属和权限。桥接只暴露必要能力，返回可结构化克隆的数据，避免透传底层事件与敏感错误。
3. 检查窗口重建、热重载、重复注册和取消订阅。清理函数应移除本次注册的监听器，不能连带删除其他窗口的订阅。
4. 用实际桥接签名验证正常调用、参数错误、处理器异常、窗口销毁后迟到回复。验证打包路径中预加载脚本确实可用。

交付通道对照表和断点位置，明确模拟验证与真实进程验证的范围。`,
  },
  {
    id: 'desktop-packaging',
    name: '桌面安装包排障',
    description: '打包排障。Use when an Electron installer, native module or packaged app differs from development.',
    tags: ['desktop', 'packaging'],
    body: `# 桌面安装包排障

1. 对照目标平台、CPU、Electron 版本、原生模块 ABI 和打包配置。定位失败在编译、归档、签名、安装还是首次启动。
2. 比较开发目录和实际包内文件清单。检查 ASAR 解包范围、额外资源、生产依赖、可执行位、动态库和运行时资源基准路径。
3. 使用项目已有的本地非发布构建入口。验证产物格式、目标架构和签名状态，不输出证书材料，不关闭系统保护绕过错误。
4. 在可用的匹配环境用干净用户目录检查冷启动、资源加载、原生功能与退出。保留首个失败栈，跨平台产物只检查元信息时注明。

交付缺失或不匹配项、复现方式与产物验证表。不自动发布或替换用户当前应用。`,
  },
  {
    id: 'update-compatibility',
    name: '客户端更新兼容校验',
    description: '自动更新。Use when validating version selection, update feeds or platform-specific installer fallback.',
    tags: ['desktop', 'updates'],
    body: `# 客户端更新兼容校验

1. 从本机实际系统、架构、渠道和当前版本出发，核对服务端协议和客户端选择顺序。保留脱敏响应样例。
2. 先识别明确的无更新结果。ConeCode 的 no_update 且 update_available 为 false 时允许缺失 latest。网络失败和非法响应应与无更新分开。
3. 检查候选平台及安装格式。ConeCode 的 latest 平台不符时从 all_platforms 选择本机候选，版本与下载地址取自同项，无匹配则无更新。
4. 用项目版本规则覆盖同版、降级、预发布、异平台回退、架构不兼容与缺失链接。断言界面状态和实际选中的下载目标一致。

交付输入、决策、目标产物对照表。以固定响应验证，不触发真实安装。`,
  },
  {
    id: 'portable-paths',
    name: '跨平台文件路径',
    description: '路径兼容。Use when spaces, Unicode, file URLs, symlinks or Windows paths break file operations.',
    tags: ['desktop', 'filesystem'],
    body: `# 跨平台文件路径

1. 标出每个边界接受的是文件 URL、原生路径、相对路径还是命令参数。记录基准目录与首次错误转换，避免重复解码。
2. Node 中用 fileURLToPath 和 pathToFileURL 处理文件 URL，用路径库组合原生路径。启动子进程时单独传参数，保留空格和字面百分号。
3. 涉及受限根目录时核对真实路径、符号链接和路径分隔边界。不要用字符串前缀或统一转小写代替文件系统语义。
4. 在临时目录实际读写带空格、中文、#、% 的文件，验证往返与启动脚本。另测盘符与 UNC，模拟路径解析不能代表真实 Windows 运行。

交付首个错误边界、最小文件名和已验证平台矩阵。`,
  },
  {
    id: 'window-lifecycle',
    name: '桌面窗口生命周期',
    description: '窗口管理。Use when startup, tray behavior, second instances, deep links or application shutdown misbehave.',
    tags: ['desktop', 'lifecycle'],
    body: `# 桌面窗口生命周期

1. 画出进程启动、就绪、创建、隐藏、销毁、激活、退出事件的真实顺序。区分关闭最后窗口、驻留托盘和显式退出。
2. 定义单实例锁与窗口引用的所有者。深链或第二实例事件早于界面就绪时暂存并去重，确认目标窗口存在且消息已送达后再移除。
3. 退出时先停止接收新工作，再有界等待保存与子进程清理。检查关闭拦截器是否递归或阻止系统退出，保护未保存内容。
4. 覆盖冷启动深链、连续激活、最小化后唤起、关闭重开和后台工作中退出。核对窗口数量与每个事件的消费次数。

交付逐平台事件序列、资源归属和未实测的系统行为。`,
  },
  {
    id: 'process-runner',
    name: '子进程与命令执行',
    description: '子进程管理。Use when integrating a CLI with streamed output, cancellation, timeouts and exit handling.',
    tags: ['desktop', 'process'],
    body: `# 子进程与命令执行

1. 核实可执行文件来源、参数数组、工作目录、环境继承和权限范围。优先直接启动可执行文件，避免把外部输入拼成 shell 脚本。
2. 分别消费 stdout 和 stderr，流式解码跨块字符，限制保留字节并标明截断。处理缺失程序、非零退出和信号终止，等待输出关闭。
3. 将用户取消、超时和自然完成汇入一次性收尾。回收计时器、管道与本次拥有的进程树，避免按名称终止其他任务。
4. 用短时本地夹具测试分块中文、大量输出、延迟退出、错误码和取消竞态。检查没有重复回调或遗留句柄。

交付退出语义表、脱敏错误样例与各平台清理证据。`,
  },
  {
    id: 'heap-retention',
    name: '内存泄漏定位',
    description: '内存泄漏。Use when retained objects, listeners or native resources grow across repeated operations.',
    tags: ['desktop', 'memory'],
    body: `# 内存泄漏定位

1. 确认目标进程。检查 ConeCode 本身时先调用 perf_snapshot，分开记录渲染堆、主进程、RSS 和外部缓冲区。单次高值不足以判定泄漏。
2. 选一个可返回相同起点的操作，如反复打开和关闭面板。预热后分批重复，在相同空闲条件下记录各批基线与对象数量。
3. 沿保留路径找仍持有对象的订阅、计时器、缓存、DOM 或原生资源。用关闭单一路径的对照实验验证归属，避免公开包含隐私的堆文件。
4. 修复获授权时把释放动作放到资源所有者的退出路径，复测相同次数并检查功能仍有效。

交付增长趋势、保留链及证据强度。区分有界预热、延迟回收与持续增长。`,
  },
  {
    id: 'react-effects',
    name: 'React 副作用与订阅',
    description: 'React 副作用。Use when effects fire twice, closures go stale or store subscriptions drift after remount.',
    tags: ['frontend', 'react'],
    body: `# React 副作用与订阅

1. 标注每个副作用同步的外部资源、创建时机、依赖和清理函数。将可直接从 props 或选择器计算的派生数据与外部同步区分开。
2. 记录挂载、清理、再次挂载和依赖变化时的调用序列。核对闭包捕获值、对象引用稳定性与订阅选择器返回值。
3. 让每次建立的资源由对应清理函数释放。异步结果按请求归属提交，不用全局「只运行一次」标志或禁用依赖检查掩盖重复执行。
4. 在严格模式下验证重挂载、快速切换输入、卸载后响应和双实例共存。断言有效订阅数及用户可见结果。

交付错误序列、依赖依据与清理后剩余监听器数量。`,
  },
  {
    id: 'local-persistence',
    name: '本地状态持久化',
    description: '本地存储。Use when preferences, drafts or persisted store state vanish, corrupt or hydrate incorrectly.',
    tags: ['desktop', 'storage'],
    body: `# 本地状态持久化

1. 沿写入、序列化、文件或存储键、反序列化、界面恢复追踪同一字段，确认用户、工作区和会话的隔离边界。
2. 对比默认值、旧版本、损坏内容和恢复期间用户新输入的优先级。防止空初始状态先写回，避免迟到恢复覆盖更新的编辑。
3. 按存储能力采用版本化迁移、事务或同目录临时文件替换。写失败时保留最后有效副本，敏感字段遵循项目安全存储策略。
4. 用隔离目录测试首次启动、旧版升级、连续保存、写入中断、磁盘不可写和重启恢复。校验实际重新读取的对象。

交付字段归属、恢复规则与失败时数据保留证据。不直接重置真实用户配置。`,
  },
  {
    id: 'async-races',
    name: '异步竞态与取消',
    description: '异步竞态。Use when stale responses overwrite newer work or cancellation races with completion.',
    tags: ['frontend', 'concurrency'],
    body: `# 异步竞态与取消

1. 按操作 ID 记录开始、等待、恢复、提交和清理。列出每个等待点后可能改变的对象、页面、版本和所有者。
2. 用可控 Promise 让 A 先发、B 后发、B 先完成、A 最后返回。先确认语义应为最后请求胜出、排队执行还是互相独立。
3. 按语义在提交与 finally 清理时核对身份。允许取消时向下传递信号，同时保护不响应取消的依赖，防止旧任务清掉新任务的忙碌状态。
4. 分别测试旧成功、新失败、取消与完成同一时刻、组件销毁及再次进入。断言副作用次数、最终值和资源归还。

交付最短反例时序、合法提交条件及确定性回归用例。`,
  },
];
