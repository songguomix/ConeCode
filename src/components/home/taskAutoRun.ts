import type { EnterpriseTask, TaskStatus } from './enterpriseStore';
import { normalizePlainTextPrompt } from '../../core/agenda/projectBrief';

export interface TaskWorkflowSettings {
  /** Pull latest team board + Git branch before starting AI work. */
  autoPull: boolean;
  /** Create an isolated task folder inside the workspace before running. */
  createFolder: boolean;
  /** Relative parent folder for task folders, e.g. "features". */
  folderParent: string;
  /** Commit locally (and push when a remote is available) after AI finishes. */
  autoCommit: boolean;
  /** Move the task to review once the AI run finishes. */
  autoReview: boolean;
}

export const DEFAULT_TASK_WORKFLOW_SETTINGS: TaskWorkflowSettings = {
  autoPull: true,
  createFolder: true,
  folderParent: 'features',
  autoCommit: true,
  autoReview: true,
};

export function sanitizeFolderParent(raw: string | undefined | null): string {
  const segments = String(raw || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim().replace(/[:*?"<>|\u0000]/g, ''))
    .filter((segment) => segment && segment !== '.' && segment !== '..');
  const joined = segments.join('/').slice(0, 80).replace(/\/+$/g, '');
  return joined || DEFAULT_TASK_WORKFLOW_SETTINGS.folderParent;
}

export function normalizeTaskWorkflowSettings(input?: Partial<TaskWorkflowSettings> | null): TaskWorkflowSettings {
  const base = DEFAULT_TASK_WORKFLOW_SETTINGS;
  return {
    autoPull: typeof input?.autoPull === 'boolean' ? input.autoPull : base.autoPull,
    createFolder: typeof input?.createFolder === 'boolean' ? input.createFolder : base.createFolder,
    folderParent: sanitizeFolderParent(input?.folderParent ?? base.folderParent),
    autoCommit: typeof input?.autoCommit === 'boolean' ? input.autoCommit : base.autoCommit,
    autoReview: typeof input?.autoReview === 'boolean' ? input.autoReview : base.autoReview,
  };
}

export function taskFolderSlug(title: string, id: string): string {
  const base = (title || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '') || 'task';
  const suffix = id.replace(/[^a-zA-Z0-9]/g, '').slice(-5).toLowerCase() || 'team';
  return `${base}-${suffix}`;
}

export function buildTaskFolderRelativePath(task: Pick<EnterpriseTask, 'id' | 'title'>, settings: TaskWorkflowSettings): string {
  return `${sanitizeFolderParent(settings.folderParent)}/${taskFolderSlug(task.title, task.id)}`;
}

export function buildTaskFolderPath(rootPath: string, task: Pick<EnterpriseTask, 'id' | 'title'>, settings: TaskWorkflowSettings): string {
  const sep = rootPath.includes('\\') && !rootPath.includes('/') ? '\\' : '/';
  const trimmedRoot = rootPath.replace(/[\\/]+$/, '');
  return `${trimmedRoot}${sep}${buildTaskFolderRelativePath(task, settings).replace(/\//g, sep)}`;
}

export function describeTaskWorkflowFlow(settings: TaskWorkflowSettings, task?: Pick<EnterpriseTask, 'id' | 'title'>): string {
  const steps: string[] = [];
  if (settings.autoPull) steps.push('先拉取最新');
  if (settings.createFolder) steps.push(task ? `新建文件夹 ${buildTaskFolderRelativePath(task, settings)}` : `新建 ${sanitizeFolderParent(settings.folderParent)}/… 文件夹`);
  steps.push('AI 执行');
  if (settings.autoCommit) steps.push('完成后自动提交');
  if (settings.autoReview) steps.push('移至待审核');
  return steps.join(' → ');
}

export interface PromptDraftInput {
  title: string;
  prompt: string;
  functionName?: string;
}

/** Portable payload used when a complete team task is published as a Skill. */
export interface TaskSkillDraft {
  name: string;
  description: string;
  content: string;
}

/**
 * Convert the task brief into reusable instructions without rewriting the
 * user's prompt. The title and notes provide context while the shared rules
 * keep execution consistent for every member of the group.
 */
export function buildTaskSkillDraft(
  task: Pick<EnterpriseTask, 'title' | 'prompt' | 'note' | 'functionName' | 'priority'>,
): TaskSkillDraft {
  const title = task.title.trim() || '团队任务 Skill';
  const prompt = task.prompt.trim() || '请补充这项任务的目标、约束和验收标准。';
  const content = normalizePlainTextPrompt([
    `团队任务 Skill：${title}`,
    '',
    `功能领域是${task.functionName?.trim() || '通用研发'}。`,
    `优先级是${task.priority || '中'}。`,
    '',
    '任务目标与执行提示词。',
    '',
    prompt,
    ...(task.note?.trim() ? ['', '补充背景。', task.note.trim()] : []),
    '',
    '使用要求。',
    '',
    '1. 先阅读现有代码与相关上下文，再按项目既有规范执行。',
    '2. 保持改动聚焦，完成后检查关键流程并报告验证结果。',
  ].join('\n'));
  return {
    name: title,
    description: `用于执行「${title}」的团队任务提示词。`,
    content,
  };
}

/** Turn a rough one-line idea into a structured execution brief without losing
 * the original wording. Idempotent: running it twice keeps the same text. */
export function optimizeTaskPromptDraft(input: PromptDraftInput): string {
  const original = (input.prompt || '').trim();
  if (original.includes('【任务目标】') && original.includes('【验收标准】')) return original;
  const title = (input.title || '').trim() || '当前任务';
  const fn = (input.functionName || '').trim() || '通用研发';
  return normalizePlainTextPrompt([
    '【任务目标】',
    original || `实现「${title}」的核心功能。`,
    '',
    '【交付物与落点】',
    `围绕「${title}」（${fn}）交付完整、可运行的实现。新增独立模块、脚本或文档优先放入应用创建的独立任务文件夹。`,
    '如需接通既有页面、路由或共享模块，可同步最小幅度修改工作区内关联文件。',
    '',
    '【实现要求】',
    '1. 先阅读相关现有代码，遵循项目既有架构、命名、类型与用户界面规范，避免重复造轮子。',
    '2. 改动保持聚焦，不破坏无关功能，不覆盖或回退他人未提交的修改。',
    '',
    '【验收标准】',
    '1. 主流程与关键异常分支均可用，补充或更新对应测试。',
    '2. 运行相关类型检查、单元测试或构建检查并修复本次引入的问题。最终列出变更文件与验证结果。',
  ].join('\n'));
}

export function buildTaskBriefMarkdown(task: EnterpriseTask, folderRelative: string, now = Date.now()): string {
  return [
    `# ${task.title}`,
    '',
    `- 功能领域：${task.functionName || '未分类'}`,
    `- 优先级：${task.priority}`,
    `- 负责人：${task.assignee}`,
    `- 任务目录：${folderRelative}`,
    `- 创建时间：${new Date(now).toISOString()}`,
    '',
    '## 执行提示词',
    '',
    task.prompt.trim(),
    ...(task.note?.trim() ? ['', '## 备注', '', task.note.trim()] : []),
    '',
    '---',
    '本目录由 ConeCode 团队工作台自动流水线创建；任务完成后改动会自动提交。',
    '',
  ].join('\n');
}

export function buildTaskCommitMessage(task: Pick<EnterpriseTask, 'title'>): string {
  const line = (task.title || '').replace(/\s+/g, ' ').trim() || 'team task update';
  return `feat: ${line.length > 72 ? `${line.slice(0, 72)}…` : line}`;
}

export interface ExecutionPromptContext {
  rootPath: string | null;
  folderPath: string | null;
  workflow: TaskWorkflowSettings;
  pullSummary?: string;
}

export function buildTaskExecutionPrompt(task: EnterpriseTask, ctx: ExecutionPromptContext): string {
  const folderRelative = ctx.rootPath && ctx.folderPath
    ? ctx.folderPath.startsWith(ctx.rootPath.replace(/[\\/]+$/, '') + '/') || ctx.folderPath.startsWith(ctx.rootPath.replace(/[\\/]+$/, '') + '\\')
      ? ctx.folderPath.slice(ctx.rootPath.replace(/[\\/]+$/, '').length + 1)
      : buildTaskFolderRelativePath(task, ctx.workflow)
    : ctx.folderPath ? buildTaskFolderRelativePath(task, ctx.workflow) : null;

  const directoryRules = ctx.folderPath
    ? [
        `- 本次任务的专属文件夹已创建：${ctx.folderPath}${folderRelative ? `（相对路径 ${folderRelative}）` : ''}。`,
        '- 新增的独立模块、页面组件、脚本、样式或说明文档默认放进该任务文件夹；为接通现有功能必须改动的共享文件可保持最小修改。',
        '- 不要在工作区根目录随意散落临时文件，不要修改 `.git` 目录。',
      ]
    : ['- 在当前工作区内按项目现有目录结构合理组织文件，不要散落无关临时文件。'];

  return normalizePlainTextPrompt([
    `团队任务：${task.title}`,
    '',
    '基本信息。',
    `功能或领域是${task.functionName || '未分类'}。`,
    `优先级是${task.priority}。`,
    `负责人是${task.assignee}。`,
    `工作区根目录是${ctx.rootPath || '当前会话工作目录'}。`,
    `前置同步结果是${ctx.pullSummary || '未记录'}。`,
    '',
    '需求与目标。',
    task.prompt.trim(),
    ...(task.note?.trim() ? ['', '补充背景。', task.note.trim()] : []),
    '',
    '目录与改动范围。',
    ...directoryRules,
    '',
    '质量与协作要求。',
    '1. 先阅读相关现有代码再动手，遵循项目架构、命名、类型与用户界面组件规范，优先完成最小而完整的实现。',
    '2. 不修改无关文件，不撤销或覆盖他人未提交的改动。严禁执行 git reset、git checkout 或 git clean 等破坏性命令。',
    '3. 补充或更新必要测试，并运行与本次改动相关的类型检查、单元测试或构建验证。',
    '',
    'Git 提交约定。',
    ctx.workflow.autoCommit
      ? '你【不要】执行 `git add`、`git commit` 或 `git push`。应用已开启完成后自动提交，会在本轮执行结束后统一完成本地提交与推送。'
      : '完成后不要自动执行 git push，保留工作区改动供用户审阅，由用户决定是否提交。',
    '',
    '完成后请用以下四项普通文本回复。第一项是完成内容。第二项是变更文件，按路径列出新增和修改文件。第三项是验证结果，写出运行的命令与通过情况，未运行时说明原因。第四项是待确认项，写出遗留风险或需要人工确认的点，没有则写无。',
  ].join('\n'));
}

function shortGitMessage(message: string, max = 140): string {
  const single = message.replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max)}…` : single;
}

function isNoOriginError(message: string): boolean {
  return /no origin remote|has no origin/i.test(message);
}

function isDirtyPullBlock(message: string): boolean {
  return /commit or stash local changes before pulling/i.test(message);
}

export type TaskRunStage = 'pull' | 'folder' | 'running' | 'commit' | 'done' | 'error';

export interface TaskRunProgress {
  taskId: string;
  title: string;
  stage: TaskRunStage;
  detail: string;
  folderPath: string | null;
  pullSummary: string;
  commitSummary: string;
  conversationId: string | null;
  warnings: string[];
  startedAt: number;
  updatedAt: number;
}

const TASK_STATUS_MARKDOWN_LABEL: Record<TaskStatus, string> = {
  todo: '待开始',
  doing: '进行中',
  review: '待审核',
  done: '已完成',
};

export interface TaskCompletionMarkdownInput {
  task: EnterpriseTask;
  progress: TaskRunProgress;
  status: TaskStatus;
  outcome: string;
  conversation?: Array<{ role: 'user' | 'assistant'; content: string }>;
  now?: number;
}

/** Build the Markdown handoff stored in the task thread and group chat. */
export function buildTaskCompletionMarkdown(input: TaskCompletionMarkdownInput): string {
  const { task, progress } = input;
  const timestamp = new Date(input.now ?? Date.now()).toISOString();
  const turns = (input.conversation || [])
    .filter((turn) => turn.content.trim())
    .slice(-8)
    .map((turn) => `### ${turn.role === 'assistant' ? 'AI' : '用户'}\n\n${turn.content.trim().slice(0, 1600)}`);
  return [
    '# 任务完成摘要',
    '',
    `- 任务：${task.title || '未命名任务'}`,
    `- 任务 ID：${task.id}`,
    `- 状态：${TASK_STATUS_MARKDOWN_LABEL[input.status] || input.status}`,
    `- 负责人：${task.assignee || '未指定'}`,
    `- 功能领域：${task.functionName || '未分类'}`,
    `- 优先级：${task.priority || '未记录'}`,
    `- 群组：${task.workspaceId || '本地工作区'}`,
    `- 更新时间：${timestamp}`,
    ...(progress.folderPath ? [`- 任务目录：${progress.folderPath}`] : []),
    ...(progress.conversationId ? [`- 会话：${progress.conversationId}`] : []),
    '',
    '## 执行结果',
    '',
    input.outcome.trim() || progress.detail.trim() || '任务流程已结束。',
    '',
    '## 执行上下文',
    '',
    `- 前置同步：${progress.pullSummary || '未记录'}`,
    `- 提交结果：${progress.commitSummary || '未执行或无变更'}`,
    `- 最后阶段：${progress.stage}`,
    `- 开始时间：${new Date(progress.startedAt).toISOString()}`,
    `- 结束时间：${new Date(progress.updatedAt).toISOString()}`,
    ...(progress.warnings.length ? ['', '### 提示', '', ...progress.warnings.map((warning) => `- ${warning}`)] : ['', '### 提示', '', '- 无']),
    '',
    '## 原始需求',
    '',
    task.prompt.trim() || '未提供原始需求。',
    ...(task.note?.trim() ? ['', '## 备注', '', task.note.trim()] : []),
    ...(turns.length ? ['', '## 会话上下文', '', ...turns] : []),
    '',
    '---',
    '该摘要由 ConeCode 在任务结束时生成，可在待审核任务和群聊中查看。',
  ].join('\n');
}

export interface TaskWorkflowModel {
  providerId: string;
  id: string;
}

export interface TaskWorkflowDeps {
  rootPath: string | null;
  git: {
    info: (cwd?: string) => Promise<{ isRepo: boolean; branch: string | null; dirty: number }>;
    localBranches: (cwd: string) => Promise<{ ok: boolean; current?: string | null; originKey?: string }>;
    pullProject: (opts: { cwd: string; branch?: string; originKey?: string; repo?: string }) => Promise<{ ok: boolean; message: string }>;
    commitLocal: (opts: { cwd: string; message?: string }) => Promise<{ ok: boolean; committed: boolean; message: string }>;
    pushProject: (opts: { cwd: string; message?: string; commitChanges?: boolean; repo?: string }) => Promise<{ ok: boolean; message: string }>;
  } | null;
  fs: {
    createDir: (dirPath: string) => Promise<boolean>;
    writeFile: (filePath: string, content: string) => Promise<boolean>;
  } | null;
  remoteConnected: boolean;
  githubRepo?: string;
  githubBranch?: string;
  pullRemoteBoard: () => Promise<unknown>;
  pushRemoteBoard: () => Promise<unknown>;
  refreshFiles?: () => Promise<unknown> | void;
  getModel: () => TaskWorkflowModel | null;
  newConversation?: (providerId: string, modelId: string, folderPath?: string | null) => Promise<string>;
  sendMessage: (content: string, providerId: string, modelId: string) => Promise<void>;
  getConversationError?: (conversationId: string) => string | null;
  /** Override the post-run column: 'done' skips review directly, null keeps current status. */
  completionStatus?: 'review' | 'done' | null;
}

export interface TaskWorkflowCallbacks {
  onProgress: (progress: TaskRunProgress) => void;
  onStatusChange: (taskId: string, status: TaskStatus) => void;
  onAppendNote: (taskId: string, body: string) => void;
  onCompletion?: (input: { taskId: string; progress: TaskRunProgress; status: TaskStatus; outcome: string }) => unknown | Promise<unknown>;
  now?: () => number;
}

export interface TaskWorkflowResult {
  ok: boolean;
  progress: TaskRunProgress;
}

/**
 * End-to-end team task pipeline:
 *   1. auto pull (team board + fast-forward-only Git pull; never stashes/resets dirty work)
 *   2. create an isolated task folder + TASK.md brief inside the workspace
 *   3. run AI in a dedicated conversation rooted at the workspace
 *   4. auto commit locally and push when a remote exists, append note & sync board
 */
export async function runTaskAutoWorkflow(
  task: EnterpriseTask,
  rawSettings: TaskWorkflowSettings,
  deps: TaskWorkflowDeps,
  callbacks: TaskWorkflowCallbacks,
): Promise<TaskWorkflowResult> {
  const settings = normalizeTaskWorkflowSettings(rawSettings);
  const clock = callbacks.now || (() => Date.now());
  const startedAt = clock();
  const warnings: string[] = [];
  let progress: TaskRunProgress = {
    taskId: task.id,
    title: task.title,
    stage: 'pull',
    detail: '准备执行流水线…',
    folderPath: null,
    pullSummary: '',
    commitSummary: '',
    conversationId: null,
    warnings,
    startedAt,
    updatedAt: startedAt,
  };

  const notifyCompletion = async (status: TaskStatus, outcome: string) => {
    try {
      await callbacks.onCompletion?.({ taskId: task.id, progress, status, outcome });
    } catch {
      // Handoff publishing is best-effort and must not change the workflow result.
    }
  };

  const emit = (patch: Partial<TaskRunProgress>) => {
    progress = { ...progress, ...patch, updatedAt: clock() };
    callbacks.onProgress(progress);
  };

  const safeRefreshFiles = async () => {
    try { await deps.refreshFiles?.(); } catch { /* file tree refresh is non-fatal */ }
  };

  try {
    // ── 1. Auto pull first ────────────────────────────────────────────────
    emit({ stage: 'pull', detail: settings.autoPull ? '正在拉取团队任务与最新代码…' : '已关闭执行前自动拉取，直接进入下一步…' });
    if (settings.autoPull) {
      let boardNote = '';
      if (deps.remoteConnected) {
        try {
          await deps.pullRemoteBoard();
          boardNote = '已拉取团队云端任务看板';
        } catch (error) {
          warnings.push('云端看板拉取失败：' + (error instanceof Error ? error.message : '网络异常'));
          boardNote = '云端看板拉取失败（继续执行）';
        }
      }
      let gitNote = '';
      if (deps.git && deps.rootPath) {
        try {
          const info = await deps.git.info(deps.rootPath);
          if (info.isRepo) {
            const branches = await deps.git.localBranches(deps.rootPath).catch(() => ({ ok: false as const, current: info.branch, originKey: undefined as string | undefined }));
            const branch = deps.githubBranch || branches.current || info.branch || undefined;
            const pull = await deps.git.pullProject({
              cwd: deps.rootPath,
              ...(branch ? { branch } : {}),
              ...(branches.originKey && !deps.githubRepo ? { originKey: branches.originKey } : {}),
              ...(deps.githubRepo ? { repo: deps.githubRepo } : {}),
            });
            if (pull.ok) {
              gitNote = `已拉取分支 ${branch || 'main'} 最新代码`;
              await safeRefreshFiles();
            } else if (isDirtyPullBlock(pull.message)) {
              gitNote = '工作区有未提交改动，已保护本地修改并跳过 Git 拉取';
              warnings.push(gitNote);
            } else if (isNoOriginError(pull.message)) {
              gitNote = '未配置 origin 远端仓库，跳过 Git 拉取';
            } else {
              gitNote = `Git 拉取未完成（继续基于当前代码执行）：${shortGitMessage(pull.message, 90)}`;
              warnings.push(gitNote);
            }
          } else {
            gitNote = '当前目录不是 Git 仓库，跳过 Git 拉取';
          }
        } catch (error) {
          gitNote = `拉取异常已跳过：${shortGitMessage(error instanceof Error ? error.message : String(error), 90)}`;
          warnings.push(gitNote);
        }
      } else {
        gitNote = !deps.rootPath ? '未打开本地工作区目录，跳过 Git 拉取' : '当前环境无 Git 桥接，仅同步任务看板';
      }
      const pullSummary = [boardNote, gitNote].filter(Boolean).join('；') || '已完成拉取检查';
      emit({ pullSummary, detail: pullSummary });
    } else {
      emit({ pullSummary: '已关闭执行前自动拉取', detail: '已关闭执行前自动拉取' });
    }

    // ── 2. Create task folder ─────────────────────────────────────────────
    let folderPath: string | null = null;
    if (settings.createFolder) {
      if (deps.fs && deps.rootPath) {
        const candidate = buildTaskFolderPath(deps.rootPath, task, settings);
        emit({ stage: 'folder', detail: `正在新建任务文件夹 ${candidate} …` });
        try {
          const created = await deps.fs.createDir(candidate);
          if (created) {
            folderPath = candidate;
            const rel = buildTaskFolderRelativePath(task, settings);
            await deps.fs.writeFile(`${candidate.replace(/[\\/]$/, '')}/TASK.md`, buildTaskBriefMarkdown(task, rel, clock())).catch(() => false);
            await safeRefreshFiles();
          } else {
            warnings.push('任务文件夹创建失败，已改为在当前工作区执行');
          }
        } catch (error) {
          warnings.push('任务文件夹创建异常，已继续执行：' + (error instanceof Error ? error.message : String(error)));
        }
      } else {
        warnings.push(!deps.rootPath ? '未打开本地工作区目录，无法新建任务文件夹' : '当前环境不支持创建目录');
      }
    }
    emit({
      stage: 'running',
      folderPath,
      detail: folderPath ? `已就绪目录 ${folderPath}，正在启动 AI 执行…` : '正在启动 AI 执行任务…',
    });

    // ── 3. Run AI in a dedicated conversation ─────────────────────────────
    const model = deps.getModel();
    if (!model) throw new Error('请先选择一个模型再执行任务');
    callbacks.onStatusChange(task.id, 'doing');

    let conversationId: string | null = null;
    if (deps.newConversation) {
      // Keep the AI session inside the isolated task folder when one was
      // created. Falling back to the workspace root preserves the existing
      // behavior when folder creation is disabled or unavailable. If creating
      // the dedicated session fails, stop here instead of sending the task to
      // whatever conversation happens to be active in the UI.
      conversationId = await deps.newConversation(model.providerId, model.id, folderPath || deps.rootPath || null);
    }
    emit({ stage: 'running', conversationId, detail: folderPath ? `AI 正在「${folderPath}」及关联模块中执行任务…` : 'AI 正在执行任务…' });

    const promptText = buildTaskExecutionPrompt(task, {
      rootPath: deps.rootPath,
      folderPath,
      workflow: settings,
      pullSummary: progress.pullSummary,
    });
    await deps.sendMessage(promptText, model.providerId, model.id);

    const runError = conversationId && deps.getConversationError ? deps.getConversationError(conversationId) : null;
    if (runError) {
      const summary = `AI 执行报错，已跳过自动提交：${shortGitMessage(runError, 120)}`;
      warnings.push(summary);
      callbacks.onAppendNote(task.id, formatRunNote(progress, summary, clock()));
      emit({ stage: 'error', commitSummary: '执行报错，未自动提交', detail: summary });
      try { await deps.pushRemoteBoard(); } catch { /* best-effort */ }
      await notifyCompletion('doing', summary);
      return { ok: false, progress };
    }

    // ── 4. Auto commit (+ push when remote exists) ────────────────────────
    let commitSummary = settings.autoCommit ? '' : '已关闭自动提交，改动保留在工作区';
    if (settings.autoCommit) {
      emit({ stage: 'commit', detail: 'AI 已完成，正在自动提交代码…' });
      if (!deps.git || !deps.rootPath) {
        commitSummary = '未打开本地工作区或无 Git 桥接，跳过自动提交';
        warnings.push(commitSummary);
      } else {
        try {
          const info = await deps.git.info(deps.rootPath);
          if (!info.isRepo) {
            commitSummary = '当前工作区不是 Git 仓库，已跳过自动提交';
            warnings.push(commitSummary);
          } else {
            const message = buildTaskCommitMessage(task);
            const local = await deps.git.commitLocal({ cwd: deps.rootPath, message });
            if (!local.ok) {
              commitSummary = `自动本地提交失败：${shortGitMessage(local.message)}`;
              warnings.push(commitSummary);
            } else {
              const pushed = await deps.git.pushProject({
                cwd: deps.rootPath,
                commitChanges: false,
                message,
                ...(deps.githubRepo ? { repo: deps.githubRepo } : {}),
              }).catch((error) => ({ ok: false, message: error instanceof Error ? error.message : String(error) }));
              if (pushed.ok) {
                commitSummary = local.committed ? '已自动提交并推送到远端仓库' : '本地改动已是最新提交状态，已同步远端仓库';
              } else if (isNoOriginError(pushed.message)) {
                commitSummary = local.committed ? '已在本地自动提交（未配置远端仓库，未推送）' : '本地无新增待提交改动（未配置远端仓库）';
              } else {
                commitSummary = local.committed
                  ? `已在本地提交，推送远端失败（commit 已保留）：${shortGitMessage(pushed.message, 100)}`
                  : `本地提交或同步未完成：${shortGitMessage(pushed.message, 100)}`;
                warnings.push('推送远端未成功：' + shortGitMessage(pushed.message, 90));
              }
            }
            await safeRefreshFiles();
          }
        } catch (error) {
          commitSummary = '自动提交异常：' + (error instanceof Error ? error.message : String(error));
          warnings.push(commitSummary);
        }
      }
    }

    const completionTarget = deps.completionStatus !== undefined
      ? deps.completionStatus
      : (settings.autoReview ? 'review' : null);
    if (completionTarget) callbacks.onStatusChange(task.id, completionTarget);
    callbacks.onAppendNote(task.id, formatRunNote(progress, commitSummary, clock()));
    try { await deps.pushRemoteBoard(); } catch { /* board sync is best-effort */ }

    const completionNote = completionTarget === 'done' ? '，已直接移至已完成' : completionTarget === 'review' ? '，已移至待审核' : '';
    const doneDetail = warnings.length
      ? `执行完成（有 ${warnings.length} 项提示）：${commitSummary}`
      : `执行完成：${commitSummary}${completionNote}`;
    emit({ stage: 'done', commitSummary, detail: doneDetail });
    await notifyCompletion(completionTarget || 'doing', doneDetail);
    return { ok: true, progress };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = `流水线中断：${message}`;
    callbacks.onAppendNote(task.id, formatRunNote(progress, detail, clock()));
    emit({ stage: 'error', detail });
    await notifyCompletion('doing', detail);
    return { ok: false, progress };
  }
}

function formatRunNote(progress: TaskRunProgress, outcome: string, now: number): string {
  const lines = [
    `【自动执行记录 · ${new Date(now).toLocaleString()}】${outcome}`,
    `- 前置同步：${progress.pullSummary || '—'}`,
  ];
  if (progress.folderPath) lines.push(`- 任务文件夹：${progress.folderPath}`);
  if (progress.warnings.length) lines.push(`- 提示：${progress.warnings.join('；')}`);
  return lines.join('\n');
}
