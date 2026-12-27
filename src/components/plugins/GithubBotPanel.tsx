import { useState } from 'react';
import {
  FiAlertTriangle,
  FiCheckCircle,
  FiExternalLink,
  FiGitPullRequest,
  FiInbox,
  FiMessageSquare,
  FiPlay,
  FiRefreshCw,
  FiSquare,
  FiZap,
} from 'react-icons/fi';
import type { PrCheckSummary } from '../../types/githubReply.types';
import type { GithubBotTask } from '../../core/githubBot/botTasks';
import { useGithubBotStore } from '../../stores/githubBot.store';
import { useGithubFollowStore } from '../../stores/githubFollow.store';
import { useBackgroundStore } from '../../stores/background.store';
import { useLanguageStore } from '../../stores/language.store';
import { useMarketStore } from '../../stores/market.store';
import { useChatStore, useUIStore } from '../../stores';

const LABELS = {
  zh: {
    title: 'GitHub 自动 Bot',
    subtitle: '在同一个 GitHub 插件内自动检查 PR、拉取任务并自动回复。无需单独部署 webhook 服务。',
    running: 'Bot 运行中',
    stopped: 'Bot 已停止',
    start: '启动 Bot',
    stop: '停止 Bot',
    runNow: '立即执行一轮',
    runningCycle: '正在执行…',
    repo: 'Bot 仓库',
    interval: '轮询间隔',
    seconds: '秒',
    prTitle: '自动检查 PR',
    prDesc: '定时读取开放 PR 的 CI Checks 与合并冲突状态，对通过检查的 PR 一键合并。',
    merge: '一键合并代码',
    merging: '合并中…',
    prCheckNow: '立即检查 PR',
    prEmpty: '还没有 PR 检查结果。点击「立即检查 PR」或开启 Bot。',
    prPassed: 'CI 通过',
    prFailed: 'CI 失败',
    prPending: 'CI 运行中',
    prNone: '无 CI',
    conflict: '有冲突',
    mergeable: '可合并',
    draft: '草稿',
    lastPrCheck: '上次检查',
    taskTitle: '自动拉取任务',
    taskDesc: '把仓库中的开放 Issue（可选含 PR）拉进下方任务队列，可手动执行或自动交给后台 Agent。',
    labels: '标签过滤（逗号分隔，命中任一；留空拉取全部）',
    assignee: '负责人 login（可选）',
    includePrs: '包含 PR',
    autoRun: '自动启动后台 Agent 执行任务',
    pullNow: '立即拉取任务',
    pulling: '正在拉取…',
    cleanTasks: '清理已结束',
    taskEmpty: '队列为空。拉取任务后会显示在这里。',
    runTask: '后台执行',
    retryQueue: '重新排队',
    dismiss: '忽略',
    openChat: '打开对话',
    taskPending: '待处理',
    taskRunning: '执行中',
    taskDone: '已完成',
    taskDismissed: '已忽略',
    replyTitle: '自动回复',
    replyDesc: '自动回复有新动态或尚未处理过的开放 PR / Issue。不会回复自己，同一条评论不会重复回复。',
    replyAi: 'AI 生成回复',
    replyIssues: '包含 Issue',
    replyLang: '回复语言',
    replyNow: '立即回复一轮',
    replyTotal: '累计回复',
    lastReplyLogs: '最近回复记录',
    viewGithub: '在 GitHub 打开',
  },
  en: {
    title: 'GitHub Auto Bot',
    subtitle: 'Built into the GitHub plugin: automatically checks PRs, pulls tasks, and replies. No separate webhook service required.',
    running: 'Bot running',
    stopped: 'Bot stopped',
    start: 'Start Bot',
    stop: 'Stop Bot',
    runNow: 'Run cycle now',
    runningCycle: 'Running…',
    repo: 'Bot repository',
    interval: 'Interval',
    seconds: 's',
    prTitle: 'Auto-check PRs',
    prDesc: 'Periodically reads CI check runs and merge conflicts on open PRs, with one-click merging for ready PRs.',
    merge: 'Merge code',
    merging: 'Merging…',
    prCheckNow: 'Check PRs now',
    prEmpty: 'No PR results yet. Click "Check PRs now" or start the Bot.',
    prPassed: 'CI passed',
    prFailed: 'CI failed',
    prPending: 'CI pending',
    prNone: 'No CI',
    conflict: 'Conflict',
    mergeable: 'Mergeable',
    draft: 'Draft',
    lastPrCheck: 'Last checked',
    taskTitle: 'Auto-pull tasks',
    taskDesc: 'Pulls open issues (and optionally PRs) into the queue below. Run them manually or hand them to background agents.',
    labels: 'Label filter (comma-separated, match any; empty = all)',
    assignee: 'Assignee login (optional)',
    includePrs: 'Include PRs',
    autoRun: 'Auto-launch background agents for pulled tasks',
    pullNow: 'Pull tasks now',
    pulling: 'Pulling…',
    cleanTasks: 'Clear finished',
    taskEmpty: 'Queue is empty. Pulled tasks appear here.',
    runTask: 'Run in background',
    retryQueue: 'Requeue',
    dismiss: 'Dismiss',
    openChat: 'Open chat',
    taskPending: 'Pending',
    taskRunning: 'Running',
    taskDone: 'Done',
    taskDismissed: 'Dismissed',
    replyTitle: 'Auto-reply',
    replyDesc: 'Replies to open PRs/issues with new activity or that have not been handled yet. Never replies to itself or repeats a reply.',
    replyAi: 'AI-written replies',
    replyIssues: 'Include issues',
    replyLang: 'Reply language',
    replyNow: 'Reply round now',
    replyTotal: 'Replied total',
    lastReplyLogs: 'Recent reply activity',
    viewGithub: 'View on GitHub',
  },
};

const inputClass = 'min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg-0)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]';

function CiBadge({ pr, L }: { pr: PrCheckSummary; L: (typeof LABELS)['zh'] }) {
  const cls = pr.checkState === 'failure'
    ? 'bg-[color-mix(in_srgb,var(--error)_14%,transparent)] text-[var(--error)]'
    : pr.checkState === 'success'
      ? 'bg-[color-mix(in_srgb,var(--success)_14%,transparent)] text-[var(--success)]'
      : 'bg-[var(--bg-3)] text-[var(--text-secondary)]';
  const label = pr.checkState === 'failure' ? L.prFailed : pr.checkState === 'pending' ? L.prPending : pr.checkState === 'success' ? L.prPassed : L.prNone;
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${cls}`}>{label}</span>;
}

export default function GithubBotPanel() {
  const locale = useLanguageStore((s) => s.locale);
  const L = locale === 'zh' || locale === 'zhHant' ? LABELS.zh : LABELS.en;
  const pluginRepo = useMarketStore((s) => s.repo);
  const bot = useGithubBotStore();
  const { config, running, checking, prChecking, taskPulling, lastCheckAt, prCheckedAt, lastError, prError, taskError, prChecks, tasks, logs, stats } = bot;
  const followStats = useGithubFollowStore((s) => s.stats);
  const followChecking = useGithubFollowStore((s) => s.checking);
  const followLogs = useGithubFollowStore((s) => s.logs);
  const [note, setNote] = useState<string | null>(null);
  const [mergingPr, setMergingPr] = useState<number | null>(null);
  const [labelsDraft, setLabelsDraft] = useState(config.taskLabels.join(', '));

  const effectiveRepo = config.repo.trim() || pluginRepo;
  const failedPrs = prChecks.filter((pr) => pr.checkState === 'failure').length;
  const conflictPrs = prChecks.filter((pr) => pr.mergeable === false || pr.mergeableState === 'dirty').length;
  const pendingTasks = tasks.filter((task) => task.status === 'pending').length;

  const openTaskChat = (task: GithubBotTask) => {
    if (!task.conversationId) return;
    useBackgroundStore.getState().markSeen(task.conversationId);
    useUIStore.setState({ settingsOpen: false });
    void useChatStore.getState().setActiveConversation(task.conversationId);
  };

  const taskStatusLabel = (status: GithubBotTask['status']) => status === 'running' ? L.taskRunning : status === 'done' ? L.taskDone : status === 'dismissed' ? L.taskDismissed : L.taskPending;

  return (
    <div className="space-y-3 pb-3">
      <section className="rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <FiZap size={13} className="text-[var(--accent)]" />{L.title}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">{L.subtitle}</p>
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${running ? 'bg-[color-mix(in_srgb,var(--success)_14%,transparent)] text-[var(--success)]' : 'bg-[var(--bg-3)] text-[var(--text-muted)]'}`}>
            {running ? L.running : L.stopped}
          </span>
        </div>

        <div className="mt-2.5 space-y-2">
          <div className="grid gap-2 min-[480px]:grid-cols-[1fr_auto]">
            <label className="block text-[11px] text-[var(--text-muted)]">
              {L.repo}
              <input
                value={config.repo}
                onChange={(e) => bot.setConfig({ repo: e.target.value })}
                placeholder={pluginRepo || 'owner/repo'}
                aria-label={L.repo}
                className={`${inputClass} mt-1 block w-full font-mono`}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="block text-[11px] text-[var(--text-muted)]">
              {L.interval}
              <select
                value={config.intervalSec}
                onChange={(e) => bot.setConfig({ intervalSec: Number(e.target.value) })}
                className={`${inputClass} mt-1 block`}
              >
                {[30, 60, 120, 300, 600].map((sec) => <option key={sec} value={sec}>{sec} {L.seconds}</option>)}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {running ? (
              <button type="button" onClick={bot.stop}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--bg-3)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-4)]">
                <FiSquare size={11} />{L.stop}
              </button>
            ) : (
              <button type="button" disabled={!effectiveRepo || checking} onClick={() => { setNote(null); void bot.start({ repo: config.repo }); }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-medium text-on-solid hover:bg-[var(--accent-hover)] disabled:opacity-40">
                <FiPlay size={11} />{L.start}
              </button>
            )}
            <button type="button" disabled={!effectiveRepo || checking} onClick={() => { setNote(null); void bot.runOnce().then((s) => setNote(s.text)); }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40">
              <FiRefreshCw size={11} className={checking ? 'animate-spin' : ''} />{checking ? L.runningCycle : L.runNow}
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 pt-1 text-center">
            <div className="rounded-lg bg-[var(--bg-0)] px-2 py-1.5">
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">{prChecks.length}</p>
              <p className="text-[10px] text-[var(--text-muted)]">{L.prTitle}</p>
            </div>
            <div className="rounded-lg bg-[var(--bg-0)] px-2 py-1.5">
              <p className={`text-[13px] font-semibold ${failedPrs + conflictPrs ? 'text-[var(--error)]' : 'text-[var(--text-primary)]'}`}>{failedPrs + conflictPrs}</p>
              <p className="text-[10px] text-[var(--text-muted)]">{L.prFailed} {failedPrs} · {L.conflict} {conflictPrs}</p>
            </div>
            <div className="rounded-lg bg-[var(--bg-0)] px-2 py-1.5">
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">{pendingTasks}</p>
              <p className="text-[10px] text-[var(--text-muted)]">{L.taskPending} · {stats.tasksLaunched}</p>
            </div>
          </div>

          {lastCheckAt && <p className="text-[10.5px] text-[var(--text-muted)]">{L.lastPrCheck}: {new Date(lastCheckAt).toLocaleString()}</p>}
          {note && <p role="status" className="break-words text-[11px] text-[var(--text-secondary)]">{note}</p>}
          {lastError && <p role="alert" className="break-words text-[11px] text-[var(--error)]">{lastError}</p>}
        </div>
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]"><FiGitPullRequest size={13} />{L.prTitle}</p>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{L.prDesc}</p>
          </div>
          <input type="checkbox" aria-label={L.prTitle} checked={config.autoCheckPrs} onChange={(e) => bot.setConfig({ autoCheckPrs: e.target.checked })} className="mt-1 cursor-pointer" />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <button type="button" disabled={prChecking || !effectiveRepo} onClick={() => void bot.runPrChecks()}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40">
            <FiRefreshCw size={11} className={prChecking ? 'animate-spin' : ''} />{L.prCheckNow}
          </button>
          {prCheckedAt && <span className="text-[10.5px] text-[var(--text-muted)]">{L.lastPrCheck}: {new Date(prCheckedAt).toLocaleTimeString()}</span>}
        </div>
        {prError && <p role="alert" className="mt-1.5 break-words text-[11px] text-[var(--error)]">{prError}</p>}
        {prChecks.length ? (
          <ul className="mt-2 max-h-64 space-y-1.5 overflow-y-auto">
            {prChecks.map((pr) => {
              const hasConflict = pr.mergeable === false || pr.mergeableState === 'dirty';
              const canMerge = !pr.draft
                && pr.mergeable === true
                && !hasConflict
                && pr.checkState !== 'failure'
                && pr.checkState !== 'pending';
              return (
                <li key={pr.number} className="rounded-lg bg-[var(--bg-0)] px-2.5 py-2">
                  <div className="flex items-center gap-1.5">
                    <a href={pr.url || undefined} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)] hover:underline">
                      <span className="mr-1 font-mono text-[var(--text-muted)]">#{pr.number}</span>{pr.title}
                    </a>
                    {pr.url && <a href={pr.url} target="_blank" rel="noreferrer" aria-label={L.viewGithub} className="shrink-0 text-[var(--text-muted)] hover:text-[var(--accent)]"><FiExternalLink size={11} /></a>}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <CiBadge pr={pr} L={L} />
                    {hasConflict && <span className="rounded-full bg-[color-mix(in_srgb,var(--error)_14%,transparent)] px-2 py-0.5 text-[10px] font-medium text-[var(--error)]">{L.conflict}</span>}
                    {!hasConflict && pr.mergeable === true && <span className="rounded-full bg-[var(--bg-3)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">{L.mergeable}</span>}
                    {pr.draft && <span className="rounded-full bg-[var(--bg-3)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">{L.draft}</span>}
                    {pr.checksMessage && <span className="text-[10px] text-[var(--error)]">{pr.checksMessage}</span>}
                  </div>
                  {pr.failedChecks.length > 0 && <p className="mt-1 break-words text-[10.5px] text-[var(--error)]">{pr.failedChecks.join(' · ')}</p>}
                  {canMerge && (
                    <button
                      type="button"
                      disabled={mergingPr !== null || prChecking}
                      onClick={() => {
                        setMergingPr(pr.number);
                        setNote(null);
                        void bot.mergePr(pr.number, 'squash', pr.headSha).then((result) => {
                          setNote(result.message);
                          if (result.ok) void bot.runPrChecks();
                        }).finally(() => setMergingPr(null));
                      }}
                      className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-on-solid hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <FiCheckCircle size={11} />
                      {mergingPr === pr.number ? L.merging : L.merge}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : <p className="mt-2 text-[11px] text-[var(--text-muted)]">{L.prEmpty}</p>}
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]"><FiInbox size={13} />{L.taskTitle}</p>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{L.taskDesc}</p>
          </div>
          <input type="checkbox" aria-label={L.taskTitle} checked={config.autoPullTasks} onChange={(e) => bot.setConfig({ autoPullTasks: e.target.checked })} className="mt-1 cursor-pointer" />
        </div>

        <div className="mt-2 space-y-2">
          <label className="block text-[10.5px] text-[var(--text-muted)]">
            {L.labels}
            <input
              value={labelsDraft}
              onChange={(e) => {
                setLabelsDraft(e.target.value);
                bot.setConfig({ taskLabels: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean) });
              }}
              placeholder="task, bot"
              className={`${inputClass} mt-1 block w-full`}
              autoComplete="off"
            />
          </label>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
            <input
              value={config.taskAssignee}
              onChange={(e) => bot.setConfig({ taskAssignee: e.target.value })}
              placeholder={L.assignee}
              aria-label={L.assignee}
              className={`${inputClass} flex-1 basis-40`}
              autoComplete="off"
            />
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={config.taskIncludePrs} onChange={(e) => bot.setConfig({ taskIncludePrs: e.target.checked })} />{L.includePrs}
            </label>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
            <input type="checkbox" checked={config.taskAutoRun} onChange={(e) => bot.setConfig({ taskAutoRun: e.target.checked })} />{L.autoRun}
          </label>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={taskPulling || !effectiveRepo} onClick={() => void bot.pullTasksNow()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40">
              <FiRefreshCw size={11} className={taskPulling ? 'animate-spin' : ''} />{taskPulling ? L.pulling : L.pullNow}
            </button>
            {tasks.some((task) => task.status === 'done' || task.status === 'dismissed') && (
              <button type="button" onClick={bot.clearTasks} className="rounded-lg px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-3)]">{L.cleanTasks}</button>
            )}
          </div>
          {taskError && <p role="alert" className="break-words text-[11px] text-[var(--error)]">{taskError}</p>}
        </div>

        {tasks.length ? (
          <ul className="mt-2 max-h-72 space-y-1.5 overflow-y-auto">
            {tasks.map((task) => (
              <li key={task.id} className="rounded-lg bg-[var(--bg-0)] px-2.5 py-2">
                <div className="flex items-center gap-1.5">
                  <a href={task.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)] hover:underline">
                    <span className="mr-1 font-mono text-[var(--text-muted)]">#{task.number}</span>{task.title}
                  </a>
                  <span className="shrink-0 rounded-full bg-[var(--bg-3)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">{taskStatusLabel(task.status)}</span>
                  <a href={task.url} target="_blank" rel="noreferrer" aria-label={L.viewGithub} className="shrink-0 text-[var(--text-muted)] hover:text-[var(--accent)]"><FiExternalLink size={11} /></a>
                </div>
                {task.labels.length > 0 && <p className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">{task.labels.join(' · ')}</p>}
                {task.lastError && <p className="mt-0.5 break-words text-[10px] text-[var(--error)]">{task.lastError}</p>}
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {(task.status === 'pending' || task.status === 'done' || task.status === 'dismissed') && (
                    <button type="button" onClick={() => void bot.runTask(task.id)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--accent)] px-2 py-0.5 text-[10.5px] text-on-solid hover:bg-[var(--accent-hover)]">
                      <FiPlay size={9} />{L.runTask}
                    </button>
                  )}
                  {task.conversationId && (
                    <button type="button" onClick={() => openTaskChat(task)} className="rounded-md border border-[var(--border)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-3)]">{L.openChat}</button>
                  )}
                  {task.status === 'pending' && (
                    <button type="button" onClick={() => bot.dismissTask(task.id)} className="rounded-md px-2 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-3)]">{L.dismiss}</button>
                  )}
                  {(task.status === 'dismissed' || task.status === 'done') && (
                    <button type="button" onClick={() => bot.retryTask(task.id)} className="rounded-md px-2 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-3)]">{L.retryQueue}</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-[11px] text-[var(--text-muted)]">{L.taskEmpty}</p>}
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]"><FiMessageSquare size={13} />{L.replyTitle}</p>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{L.replyDesc}</p>
          </div>
          <input type="checkbox" aria-label={L.replyTitle} checked={config.autoReply} onChange={(e) => bot.setConfig({ autoReply: e.target.checked })} className="mt-1 cursor-pointer" />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={config.replyUseAi} onChange={(e) => bot.setConfig({ replyUseAi: e.target.checked })} />{L.replyAi}
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={config.replyIncludeIssues} onChange={(e) => bot.setConfig({ replyIncludeIssues: e.target.checked })} />{L.replyIssues}
          </label>
          <label className="flex items-center gap-1.5">
            {L.replyLang}
            <select value={config.replyLanguage} onChange={(e) => bot.setConfig({ replyLanguage: e.target.value as 'auto' | 'zh' | 'en' })} className={inputClass}>
              <option value="auto">Auto</option>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={!effectiveRepo || followChecking || checking}
            onClick={() => {
              useGithubFollowStore.getState().setConfig({
                repo: effectiveRepo, includeIssues: config.replyIncludeIssues, useAi: config.replyUseAi, language: config.replyLanguage,
              });
              void useGithubFollowStore.getState().runOnce();
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40"
          >
            <FiRefreshCw size={11} className={followChecking ? 'animate-spin' : ''} />{L.replyNow}
          </button>
          <span className="text-[10.5px] text-[var(--text-muted)]">{L.replyTotal}: {followStats.replied}</span>
        </div>
        {followLogs.length > 0 && (
          <div className="mt-2">
            <p className="mb-1 text-[10.5px] font-medium text-[var(--text-muted)]">{L.lastReplyLogs}</p>
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {followLogs.slice(0, 8).map((entry) => (
                <li key={entry.id} className="flex items-start gap-1.5 rounded-md bg-[var(--bg-0)] px-2 py-1 text-[10.5px]">
                  {entry.kind === 'replied'
                    ? <FiCheckCircle size={11} className="mt-0.5 shrink-0 text-[var(--success)]" />
                    : <FiAlertTriangle size={11} className={`mt-0.5 shrink-0 ${entry.kind === 'error' ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}`} />}
                  <span className="min-w-0 flex-1 break-words text-[var(--text-secondary)]">#{entry.number} {entry.title} — {entry.message}</span>
                  {entry.url && <a href={entry.url} target="_blank" rel="noreferrer" className="shrink-0 text-[var(--accent)]"><FiExternalLink size={10} /></a>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {logs.length > 0 && (
          <div className="mt-2 border-t border-[var(--border)] pt-2">
            <ul className="max-h-28 space-y-1 overflow-y-auto">
              {logs.slice(0, 6).map((entry) => (
                <li key={entry.id} className={`text-[10px] ${entry.kind === 'error' || entry.kind === 'pr' ? 'text-[var(--text-muted)]' : 'text-[var(--text-secondary)]'}`}>
                  {new Date(entry.time).toLocaleTimeString()} · {entry.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
