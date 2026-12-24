import { useState } from 'react';
import { FiCheckCircle, FiExternalLink, FiPlay, FiRefreshCw, FiSquare } from 'react-icons/fi';
import { useGithubFollowStore } from '../../stores/githubFollow.store';
import { useLanguageStore } from '../../stores/language.store';
import { useMarketStore } from '../../stores/market.store';

const LABELS = {
  zh: {
    title: 'PR 自动回复 / 全自动跟进',
    subtitle: '自动回复开放 PR 的新评论与新提交动态，全程 AI 对话内操作、无弹窗，防止自我循环回复。',
    running: '全自动跟进中',
    stopped: '已暂停',
    start: '开启全自动跟进',
    stop: '停止',
    runNow: '立即检查一轮',
    replyAll: '自动回复待处理 PR',
    checking: '正在检查…',
    repo: '跟进仓库',
    interval: '检查间隔',
    ai: 'AI 生成回复',
    issues: '包含 Issue',
    lastCheck: '上次检查',
    repliedTotal: '累计已回复',
    logs: '最近动态',
    emptyLogs: '暂无跟进记录。开启后会自动回复新 PR 与新评论。',
    seconds: '秒',
  },
  en: {
    title: 'PR auto-reply & full-auto follow-up',
    subtitle: 'Automatically replies to open PRs with new activity or comments — no popups, and never replies to its own comments in a loop.',
    running: 'Auto follow-up running',
    stopped: 'Paused',
    start: 'Start full-auto follow-up',
    stop: 'Stop',
    runNow: 'Check now',
    replyAll: 'Reply to pending PRs',
    checking: 'Checking…',
    repo: 'Repository',
    interval: 'Interval',
    ai: 'AI-written replies',
    issues: 'Include issues',
    lastCheck: 'Last check',
    repliedTotal: 'Replied total',
    logs: 'Recent activity',
    emptyLogs: 'No activity yet. Enable follow-up to reply to new PRs and comments automatically.',
    seconds: 's',
  },
};

export default function GithubFollowPanel() {
  const locale = useLanguageStore((s) => s.locale);
  const L = locale === 'zh' || locale === 'zhHant' ? LABELS.zh : LABELS.en;
  const pluginRepo = useMarketStore((s) => s.repo);
  const { config, running, checking, lastCheckAt, lastError, stats, logs } = useGithubFollowStore();
  const setConfig = useGithubFollowStore((s) => s.setConfig);
  const start = useGithubFollowStore((s) => s.start);
  const stop = useGithubFollowStore((s) => s.stop);
  const runOnce = useGithubFollowStore((s) => s.runOnce);
  const replyNow = useGithubFollowStore((s) => s.replyNow);
  const [actionNote, setActionNote] = useState<string | null>(null);

  const effectiveRepo = config.repo || pluginRepo;
  const inputClass = 'min-w-0 rounded-lg border border-[var(--border)] bg-[var(--bg-0)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]';

  return (
    <section className="mb-3 rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--text-primary)]">{L.title}</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">{L.subtitle}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${running ? 'bg-[color-mix(in_srgb,var(--success)_14%,transparent)] text-[var(--success)]' : 'bg-[var(--bg-3)] text-[var(--text-muted)]'}`}>
          {running ? L.running : L.stopped}
        </span>
      </div>

      <div className="mt-2.5 space-y-2">
        <label className="block text-[11px] text-[var(--text-muted)]">
          {L.repo}
          <input
            value={config.repo}
            onChange={(e) => setConfig({ repo: e.target.value })}
            placeholder={pluginRepo || 'owner/repo'}
            aria-label={L.repo}
            className={`${inputClass} mt-1 block w-full font-mono`}
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
          <label className="flex items-center gap-1.5">
            {L.interval}
            <select
              value={config.intervalSec}
              onChange={(e) => setConfig({ intervalSec: Number(e.target.value) })}
              className={inputClass}
            >
              {[30, 60, 120, 300, 600].map(sec => <option key={sec} value={sec}>{sec} {L.seconds}</option>)}
            </select>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={config.useAi} onChange={(e) => setConfig({ useAi: e.target.checked })} />
            {L.ai}
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={config.includeIssues} onChange={(e) => setConfig({ includeIssues: e.target.checked })} />
            {L.issues}
          </label>
        </div>

        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {running ? (
            <button type="button" onClick={stop}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--bg-3)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-4)]">
              <FiSquare size={11} />{L.stop}
            </button>
          ) : (
            <button type="button" disabled={!effectiveRepo.trim() || checking} onClick={() => { setActionNote(null); void start({ repo: effectiveRepo }); }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-medium text-on-solid hover:bg-[var(--accent-hover)] disabled:opacity-40">
              <FiPlay size={11} />{L.start}
            </button>
          )}
          <button type="button" disabled={!effectiveRepo.trim() || checking} onClick={() => { setActionNote(null); void runOnce().then(s => setActionNote(s.text)); }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40">
            <FiRefreshCw size={11} className={checking ? 'animate-spin' : ''} />{checking ? L.checking : L.runNow}
          </button>
          <button type="button" disabled={!effectiveRepo.trim() || checking} onClick={() => { setActionNote(null); void replyNow({ repo: effectiveRepo }).then(s => setActionNote(s.text)); }}
            title={L.replyAll}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-3)] disabled:opacity-40">
            <FiCheckCircle size={11} />{L.replyAll}
          </button>
        </div>

        <div className="text-[11px] text-[var(--text-muted)]">
          {lastCheckAt ? `${L.lastCheck} ${new Date(lastCheckAt).toLocaleTimeString()}` : '—'} · {L.repliedTotal} {stats.replied}
        </div>
        {(actionNote || lastError) && (
          <p className={`break-words text-[11px] leading-relaxed ${lastError ? 'text-[var(--error)]' : 'text-[var(--text-secondary)]'}`}>{actionNote || lastError}</p>
        )}

        <div className="border-t border-[var(--border)] pt-2">
          <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">{L.logs}</p>
          {logs.length === 0 ? (
            <p className="text-[11px] text-[var(--text-muted)]">{L.emptyLogs}</p>
          ) : (
            <ul className="max-h-32 space-y-1 overflow-y-auto">
              {logs.slice(0, 8).map(entry => (
                <li key={entry.id} className="flex items-start justify-between gap-2 text-[11px]">
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                    <span className={`mr-1 font-medium ${entry.kind === 'replied' ? 'text-[var(--success)]' : entry.kind === 'error' ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}`}>
                      {entry.number ? `#${entry.number}` : '•'}
                    </span>
                    <span className="text-[var(--text-secondary)]">{entry.message}</span>
                  </span>
                  {entry.url && (
                    <a href={entry.url} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[var(--accent)] hover:underline" aria-label="GitHub">
                      <FiExternalLink size={11} />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
