import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TASK_WORKFLOW_SETTINGS,
  buildTaskCompletionMarkdown,
  buildTaskExecutionPrompt,
  buildTaskFolderPath,
  buildTaskSkillDraft,
  normalizeTaskWorkflowSettings,
  optimizeTaskPromptDraft,
  runTaskAutoWorkflow,
  sanitizeFolderParent,
  type TaskRunProgress,
  type TaskWorkflowDeps,
} from './taskAutoRun';
import {
  appendTaskNote,
  loadEnterpriseState,
  setTaskWorkflow,
  type EnterpriseTask,
  type TaskStatus,
} from './enterpriseStore';

const task: EnterpriseTask = {
  id: 'task-abc123xyz',
  title: '补齐登录异常处理',
  prompt: '处理 token 过期和网络超时提示',
  note: '保持现有弹窗样式',
  assignee: '林默',
  functionName: '前端工程',
  priority: '高',
  status: 'todo',
  updatedAt: 1000,
};

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)); },
  };
}

function makeDeps(events: string[], overrides: Partial<TaskWorkflowDeps> = {}) {
  const deps: TaskWorkflowDeps = {
    rootPath: '/repo/project',
    git: {
      info: async () => ({ isRepo: true, branch: 'main', dirty: 0 }),
      localBranches: async () => ({ ok: true, current: 'main', originKey: 'origin-fp' }),
      pullProject: async (opts) => { events.push(`gitPull:${opts.branch}`); return { ok: true, message: 'Pulled branch main' }; },
      commitLocal: async () => { events.push('commitLocal'); return { ok: true, committed: true, message: 'Committed local changes.' }; },
      pushProject: async (opts) => { events.push(`pushProject:commitChanges=${opts.commitChanges}`); return { ok: true, message: 'Pushed branch main' }; },
    },
    fs: {
      createDir: async (dir) => { events.push(`createDir:${dir}`); return true; },
      writeFile: async () => { events.push('writeBrief'); return true; },
    },
    remoteConnected: true,
    pullRemoteBoard: async () => { events.push('pullBoard'); },
    pushRemoteBoard: async () => { events.push('pushBoard'); },
    refreshFiles: async () => { events.push('refreshFiles'); },
    getModel: () => ({ providerId: 'p1', id: 'm1' }),
    newConversation: async () => { events.push('newConversation'); return 'conv-task-1'; },
    sendMessage: async () => { events.push('sendMessage'); },
    ...overrides,
  };
  return deps;
}

function makeCallbacks() {
  const statuses: TaskStatus[] = [];
  const notes: string[] = [];
  const stages: string[] = [];
  return {
    statuses,
    notes,
    stages,
    callbacks: {
      onProgress: (p: TaskRunProgress) => { stages.push(p.stage); },
      onStatusChange: (_id: string, status: TaskStatus) => { statuses.push(status); },
      onAppendNote: (_id: string, body: string) => { notes.push(body); },
      now: (() => { let t = 1000; return () => ++t; })(),
    },
  };
}

describe('taskAutoRun settings and paths', () => {
  it('defaults to pull → folder → AI → auto commit and merges legacy saved state', () => {
    expect(DEFAULT_TASK_WORKFLOW_SETTINGS).toMatchObject({ autoPull: true, createFolder: true, autoCommit: true, autoReview: true });
    const storage = memoryStorage({
      'conecode.enterprise.workspace.v1': JSON.stringify({ version: 1, tasks: [], cloudTasks: [], autoPull: true }),
    });
    const loaded = loadEnterpriseState(storage, 1000);
    expect(loaded.taskWorkflow).toEqual(DEFAULT_TASK_WORKFLOW_SETTINGS);
    expect(setTaskWorkflow(loaded, { autoCommit: false }).taskWorkflow).toMatchObject({ autoCommit: false, autoPull: true, createFolder: true });
  });

  it('sanitizes parent paths so folders cannot escape the workspace root', () => {
    expect(sanitizeFolderParent('../../outside\\..\\nested:x')).toBe('outside/nestedx');
    const path = buildTaskFolderPath('/repo/root/', task, normalizeTaskWorkflowSettings({ folderParent: '../../escape' }));
    expect(path.startsWith('/repo/root/escape/')).toBe(true);
    expect(path).not.toContain('..');
    const win = buildTaskFolderPath('C:\\work\\repo\\', task, DEFAULT_TASK_WORKFLOW_SETTINGS);
    expect(win.startsWith('C:\\work\\repo\\features\\')).toBe(true);
  });

  it('appends notes without overwriting existing ones and bumps updatedAt', () => {
    const base = { version: 1 as const, tasks: [{ ...task, notes: [{ id: 'n1', body: 'first', createdAt: 10 }] }], cloudTasks: [], profile: { name: '我', email: '', role: '管理员' } } as never;
    const next = appendTaskNote(base, task.id, 'second', '我', 2000);
    expect(next.tasks[0].notes).toHaveLength(2);
    expect(next.tasks[0].notes?.[0].body).toBe('first');
    expect(next.tasks[0].updatedAt).toBeGreaterThan(task.updatedAt);
  });
});

describe('taskAutoRun prompt optimization', () => {
  it('structures rough prompts idempotently and preserves the original text', () => {
    const once = optimizeTaskPromptDraft({ title: task.title, prompt: '做一个登录过期弹窗', functionName: '前端工程' });
    const twice = optimizeTaskPromptDraft({ title: task.title, prompt: once, functionName: '前端工程' });
    expect(once).toContain('【任务目标】');
    expect(once).toContain('【验收标准】');
    expect(once).toContain('做一个登录过期弹窗');
    expect(twice).toBe(once);
  });

  it('includes the isolated folder and forbids the model from committing when autoCommit is on', () => {
    const folder = buildTaskFolderPath('/repo/project', task, DEFAULT_TASK_WORKFLOW_SETTINGS);
    const prompt = buildTaskExecutionPrompt(task, { rootPath: '/repo/project', folderPath: folder, workflow: DEFAULT_TASK_WORKFLOW_SETTINGS, pullSummary: '已拉取 main' });
    expect(prompt).toContain(folder);
    expect(prompt).toContain('你【不要】执行 git add、git commit 或 git push');
    expect(prompt).toContain('处理 token 过期和网络超时提示');
    expect(prompt).toContain('保持现有弹窗样式');
  });

  it('turns the complete task prompt into a reusable shared Skill without losing task text', () => {
    const draft = buildTaskSkillDraft(task);
    expect(draft.name).toBe(task.title);
    expect(draft.description).toContain(task.title);
    expect(draft.content).toContain(task.prompt);
    expect(draft.content).toContain(task.note!);
    expect(draft.content).toContain('先阅读现有代码');
    expect(draft.content).not.toMatch(/^\s*#/m);
    expect(draft.content).not.toMatch(/^\s*[-*+]\s/m);
  });

  it('builds a Markdown handoff with task context and execution evidence', () => {
    const markdown = buildTaskCompletionMarkdown({
      task,
      status: 'review',
      outcome: '执行完成：已本地提交',
      progress: {
        taskId: task.id,
        title: task.title,
        stage: 'done',
        detail: '执行完成',
        folderPath: '/repo/project/features/login',
        pullSummary: '已拉取 main',
        commitSummary: '已本地提交',
        conversationId: 'conv-task-1',
        warnings: ['未配置 origin'],
        startedAt: 1000,
        updatedAt: 2000,
      },
      conversation: [{ role: 'assistant', content: '已完成登录异常处理并通过测试。' }],
      now: 3000,
    });
    expect(markdown).toContain('# 任务完成摘要');
    expect(markdown).toContain('处理 token 过期和网络超时提示');
    expect(markdown).toContain('已拉取 main');
    expect(markdown).toContain('已本地提交');
    expect(markdown).toContain('已完成登录异常处理');
  });

});

describe('runTaskAutoWorkflow pipeline', () => {
  it('runs strictly pull → create folder → AI execution → auto commit & push, then review + note', async () => {
    const events: string[] = [];
    let promptSent = '';
    let conversationFolder: string | null | undefined;
    const deps = makeDeps(events, {
      newConversation: async (_providerId, _modelId, folderPath) => {
        conversationFolder = folderPath;
        events.push('newConversation');
        return 'conv-task-1';
      },
      sendMessage: async (content) => {
        // At AI send time: pull and folder creation must already have happened; commit must not have run yet.
        expect(events.some((e) => e.startsWith('gitPull'))).toBe(true);
        expect(events.some((e) => e.startsWith('createDir:'))).toBe(true);
        expect(events).not.toContain('commitLocal');
        promptSent = content;
        events.push('sendMessage');
      },
    });
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);

    expect(result.ok).toBe(true);
    const indexOf = (prefix: string) => events.findIndex((e) => e === prefix || e.startsWith(`${prefix}:`));
    expect(indexOf('pullBoard')).toBeLessThan(indexOf('gitPull'));
    expect(indexOf('gitPull')).toBeLessThan(indexOf('createDir'));
    expect(indexOf('createDir')).toBeLessThan(indexOf('writeBrief'));
    expect(indexOf('writeBrief')).toBeLessThan(indexOf('sendMessage'));
    expect(indexOf('sendMessage')).toBeLessThan(indexOf('commitLocal'));
    expect(indexOf('commitLocal')).toBeLessThan(indexOf('pushProject'));
    expect(events).toContain('pushProject:commitChanges=false');
    expect(promptSent).toContain(`features/`);
    expect(spy.statuses).toEqual(['doing', 'review']);
    expect(spy.notes).toHaveLength(1);
    expect(spy.notes[0]).toContain('已自动提交并推送到远端仓库');
    expect(result.progress.folderPath).toContain('/repo/project/features/');
    expect(conversationFolder).toBe(result.progress.folderPath);
    expect(spy.stages[spy.stages.length - 1]).toBe('done');
  });

  it('protects dirty worktrees when pull refuses and never stashes or resets', async () => {
    const events: string[] = [];
    const warningsSeen: string[] = [];
    const deps = makeDeps(events, {
      git: {
        ...makeDeps(events).git!,
        pullProject: async () => { events.push('gitPullDirtyRefused'); return { ok: false, message: 'Commit or stash local changes before pulling from GitHub.' }; },
      },
    });
    const spy = makeCallbacks();
    const origOnProgress = spy.callbacks.onProgress;
    spy.callbacks.onProgress = (p: TaskRunProgress) => { warningsSeen.push(...p.warnings); origOnProgress(p); };

    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);
    expect(result.ok).toBe(true);
    expect(events).toContain('gitPullDirtyRefused');
    expect(events.indexOf('sendMessage')).toBeLessThan(events.indexOf('commitLocal'));
    expect(warningsSeen.some((w) => w.includes('保护本地修改'))).toBe(true);
    expect(result.progress.commitSummary).toContain('已自动提交并推送');
  });

  it('skips git operations on non-Git workspaces while still creating the folder and running AI', async () => {
    const events: string[] = [];
    const baseGit = makeDeps(events).git!;
    const deps = makeDeps(events, {
      git: {
        ...baseGit,
        info: async () => ({ isRepo: false, branch: null, dirty: 0 }),
      },
    });
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);
    expect(result.ok).toBe(true);
    expect(events).toContain('createDir:/repo/project/features/' + result.progress.folderPath!.split('/').pop());
    expect(events).not.toContain('commitLocal');
    expect(events.some((e) => e.startsWith('gitPull'))).toBe(false);
    expect(events).not.toContain('pushProject:commitChanges=false');
    expect(spy.statuses).toEqual(['doing', 'review']);
  });

  it('skips auto-commit when the AI run reports an error', async () => {
    const events: string[] = [];
    const deps = makeDeps(events, { getConversationError: () => 'Provider quota exhausted' });
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);
    expect(result.ok).toBe(false);
    expect(events).toContain('sendMessage');
    expect(events).not.toContain('commitLocal');
    expect(result.progress.stage).toBe('error');
    expect(spy.notes[0]).toContain('已跳过自动提交');
  });

  it('stops before sending or committing when the dedicated AI conversation cannot be created', async () => {
    const events: string[] = [];
    const deps = makeDeps(events, {
      newConversation: async () => {
        events.push('newConversationFailed');
        throw new Error('conversation service unavailable');
      },
    });
    const spy = makeCallbacks();

    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);

    expect(result.ok).toBe(false);
    expect(result.progress.stage).toBe('error');
    expect(events).toContain('newConversationFailed');
    expect(events).not.toContain('sendMessage');
    expect(events).not.toContain('commitLocal');
    expect(spy.notes[0]).toContain('conversation service unavailable');
  });

  it('moves admin self-assigned tasks directly to done (skipping review) when completionStatus is done', async () => {
    const events: string[] = [];
    const deps = makeDeps(events, { completionStatus: 'done' });
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);
    expect(result.ok).toBe(true);
    expect(spy.statuses).toEqual(['doing', 'done']);
    expect(result.progress.detail).toContain('已直接移至已完成');
  });

  it('respects disabled workflow switches and keeps status when autoReview is off', async () => {
    const events: string[] = [];
    const settings = normalizeTaskWorkflowSettings({ autoPull: false, createFolder: false, autoCommit: false, autoReview: false });
    const deps = makeDeps(events);
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, settings, deps, spy.callbacks);
    expect(result.ok).toBe(true);
    expect(events.slice(0, 2)).toEqual(['newConversation', 'sendMessage']);
    for (const forbidden of ['pullBoard', 'gitPull', 'createDir', 'commitLocal', 'pushProject']) {
      expect(events.some((event) => event.startsWith(forbidden))).toBe(false);
    }
    expect(spy.statuses).toEqual(['doing']);
  });

  it('commits locally without origin push failure counting as fatal when remote has no origin', async () => {
    const events: string[] = [];
    const baseGit = makeDeps(events).git!;
    const deps = makeDeps(events, {
      git: {
        ...baseGit,
        pushProject: async () => ({ ok: false, message: 'The project has no origin remote. Select a GitHub repository first.' }),
      },
    });
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, deps, spy.callbacks);
    expect(result.ok).toBe(true);
    expect(events).toContain('commitLocal');
    expect(result.progress.commitSummary).toContain('已在本地自动提交');
    expect(result.progress.warnings).toHaveLength(0);
    expect(spy.stages[spy.stages.length - 1]).toBe('done');
  });

  it('publishes one terminal completion callback with the final Markdown inputs', async () => {
    const completed: Array<{ status: TaskStatus; stage: string; outcome: string }> = [];
    const spy = makeCallbacks();
    const result = await runTaskAutoWorkflow(task, DEFAULT_TASK_WORKFLOW_SETTINGS, makeDeps([]), {
      ...spy.callbacks,
      onCompletion: ({ status, progress, outcome }) => {
        completed.push({ status, stage: progress.stage, outcome });
      },
    });
    expect(result.ok).toBe(true);
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ status: 'review', stage: 'done' });
    expect(completed[0].outcome).toContain('执行完成');
  });
});
