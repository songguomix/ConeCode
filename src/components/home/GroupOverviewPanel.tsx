import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock3,
  MessageCircle,
  Settings2,
  Sparkles,
  Users,
  Workflow,
} from 'lucide-react';
import type { CloudWorkspace, EnterpriseTask, GroupMessage, TaskStatus } from './enterpriseStore';
import { STATUS_LABEL } from './enterpriseStore';
import { formatRelativeShort, GroupAvatar, MemberAvatar } from './groupUi';
import { groupRoleBadgeLabel, groupMemberRole } from './teamPermissions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';
import { useLanguageStore } from '../../stores/language.store';

interface GroupOverviewPanelProps {
  group: CloudWorkspace;
  members: Array<{ id: string; name: string; email?: string; accountId?: string }>;
  tasks: EnterpriseTask[];
  messages: GroupMessage[];
  modelCount: number;
  skillCount: number;
  onOpenTab: (tab: 'chat' | 'tasks' | 'models' | 'skills') => void;
  onOpenSettings: () => void;
  canManage: boolean;
}

const STATUS_ORDER: TaskStatus[] = ['todo', 'doing', 'review', 'done'];
const STATUS_DOT: Record<TaskStatus, string> = {
  todo: 'bg-slate-400',
  doing: 'bg-blue-500',
  review: 'bg-amber-500',
  done: 'bg-emerald-500',
};

export default function GroupOverviewPanel({
  group,
  members,
  tasks,
  messages,
  modelCount,
  skillCount,
  onOpenTab,
  onOpenSettings,
  canManage,
}: GroupOverviewPanelProps) {
  const { t } = useLanguageStore();
  const [memberQuery, setMemberQuery] = useState('');
  const counts = useMemo(() => {
    const next: Record<TaskStatus, number> = { todo: 0, doing: 0, review: 0, done: 0 };
    tasks.forEach((task) => { next[task.status] += 1; });
    return next;
  }, [tasks]);
  const completion = tasks.length ? Math.round((counts.done / tasks.length) * 100) : 0;
  const lastActivity = messages[messages.length - 1];
  const visibleMembers = useMemo(() => {
    const query = memberQuery.trim().toLowerCase();
    return members.filter((member) => !query || `${member.name} ${member.email || ''} ${member.accountId || ''}`.toLowerCase().includes(query));
  }, [memberQuery, members]);
  const recentMessages = useMemo(() => [...messages].reverse().slice(0, 5), [messages]);
  const latestTasks = useMemo(() => [...tasks].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4), [tasks]);

  return (
    <section className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-0)]" aria-label={t('groupOverviewAria').replace('{name}', group.name)}>
      <div className="mx-auto w-full max-w-[1180px] space-y-4 px-5 py-5">
        <Card className="overflow-hidden border-[var(--accent-border)] bg-gradient-to-br from-card via-card to-[var(--accent-bg)] p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-5">
            <div className="flex min-w-0 items-start gap-4">
              <GroupAvatar group={group} size={64} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-[22px] font-semibold tracking-tight text-foreground">{group.name}</h2>
                  <Badge variant={group.role === 'owner' ? 'soft' : group.role === 'admin' ? 'secondary' : 'outline'}>
                    {groupRoleBadgeLabel(group.role || 'member')}
                  </Badge>
                </div>
                <p className="mt-1.5 max-w-2xl text-[14px] leading-relaxed text-muted-foreground">
                  {group.announcement || t('groupOverviewFallbackAnnouncement')}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5"><Users className="size-3.5" />{t('groupOverviewMemberCount').replace('{count}', String(members.length))}</span>
                  <span className="inline-flex items-center gap-1.5"><Activity className="size-3.5" />{lastActivity ? t('groupOverviewRecentActivity').replace('{time}', formatRelativeShort(lastActivity.createdAt)) : t('groupOverviewNoActivity')}</span>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenTab('chat')}>
                <MessageCircle data-icon="inline-start" />{t('groupOverviewOpenChat')}
              </Button>
              <Button type="button" onClick={() => onOpenTab('tasks')}>
                <Workflow data-icon="inline-start" />{t('groupOverviewOpenBoard')}
              </Button>
              {canManage && (
                <Button type="button" variant="ghost" size="icon" aria-label={t('groupOverviewManage')} title={t('groupOverviewManage')} onClick={onOpenSettings}>
                  <Settings2 />
                </Button>
              )}
            </div>
          </div>
        </Card>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <button type="button" onClick={() => onOpenTab('tasks')} className="text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            <Card className="h-full p-4 transition-shadow hover:shadow-sm">
              <div className="flex items-center justify-between gap-2 text-muted-foreground"><span className="text-[12px]">{t('groupOverviewAllTasks')}</span><Workflow className="size-4" /></div>
              <div className="mt-2 text-[24px] font-semibold tabular-nums text-foreground">{tasks.length}</div>
              <div className="mt-1 text-[12px] text-muted-foreground">{t('groupOverviewInProgress').replace('{count}', String(counts.doing))}</div>
            </Card>
          </button>
          <button type="button" onClick={() => onOpenTab('tasks')} className="text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            <Card className="h-full p-4 transition-shadow hover:shadow-sm">
              <div className="flex items-center justify-between gap-2 text-muted-foreground"><span className="text-[12px]">{t('groupOverviewCompletionRate')}</span><CheckCircle2 className="size-4" /></div>
              <div className="mt-2 text-[24px] font-semibold tabular-nums text-foreground">{completion}%</div>
              <div className="mt-1 text-[12px] text-muted-foreground">{t('groupOverviewCompleted').replace('{count}', String(counts.done))}</div>
            </Card>
          </button>
          <button type="button" onClick={() => onOpenTab('models')} className="text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            <Card className="h-full p-4 transition-shadow hover:shadow-sm">
              <div className="flex items-center justify-between gap-2 text-muted-foreground"><span className="text-[12px]">{t('groupOverviewSharedModels')}</span><Sparkles className="size-4" /></div>
              <div className="mt-2 text-[24px] font-semibold tabular-nums text-foreground">{modelCount}</div>
              <div className="mt-1 text-[12px] text-muted-foreground">{t('groupOverviewModelsHint')}</div>
            </Card>
          </button>
          <button type="button" onClick={() => onOpenTab('skills')} className="text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
            <Card className="h-full p-4 transition-shadow hover:shadow-sm">
              <div className="flex items-center justify-between gap-2 text-muted-foreground"><span className="text-[12px]">{t('groupOverviewSharedSkills')}</span><Sparkles className="size-4" /></div>
              <div className="mt-2 text-[24px] font-semibold tabular-nums text-foreground">{skillCount}</div>
              <div className="mt-1 text-[12px] text-muted-foreground">{t('groupOverviewSkillsHint')}</div>
            </Card>
          </button>
        </div>

        <div className="grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div><h3 className="text-[16px] font-semibold text-foreground">{t('groupOverviewProgress')}</h3><p className="mt-0.5 text-[12px] text-muted-foreground">{t('groupOverviewProgressDesc')}</p></div>
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenTab('tasks')}>{t('groupOverviewViewBoard')}</Button>
            </div>
            <Progress value={completion} className="h-2"><ProgressLabel className="sr-only">{t('groupOverviewCompletionRate')}</ProgressLabel><ProgressValue className="sr-only" /></Progress>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {STATUS_ORDER.map((status) => (
                <div key={status} className="rounded-xl bg-muted/50 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><i className={`size-2 rounded-full ${STATUS_DOT[status]}`} />{STATUS_LABEL[status]}</div>
                  <div className="mt-1 text-[18px] font-semibold tabular-nums text-foreground">{counts[status]}</div>
                </div>
              ))}
            </div>
            <div className="mt-5 border-t border-border pt-4">
              <div className="mb-2 flex items-center gap-2 text-[13px] font-medium text-foreground"><Clock3 className="size-4 text-muted-foreground" />{t('groupOverviewLatestUpdates')}</div>
              {latestTasks.length ? (
                <div className="space-y-1">
                  {latestTasks.map((task) => (
                    <button type="button" key={task.id} onClick={() => onOpenTab('tasks')} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60">
                      <i className={`size-2 shrink-0 rounded-full ${STATUS_DOT[task.status]}`} />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{task.title}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{formatRelativeShort(task.updatedAt)}</span>
                    </button>
                  ))}
                </div>
              ) : <p className="m-0 text-[13px] text-muted-foreground">{t('groupOverviewNoTasks')}</p>}
            </div>
          </Card>

          <Card className="min-h-[300px] p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div><h3 className="text-[16px] font-semibold text-foreground">{t('groupOverviewMemberDirectory')}</h3><p className="mt-0.5 text-[12px] text-muted-foreground">{t('groupOverviewMemberDirectoryDesc')}</p></div>
              <Users className="size-4 text-muted-foreground" />
            </div>
            <Input value={memberQuery} onChange={(event) => setMemberQuery(event.target.value)} placeholder={t('groupOverviewSearchMembers')} aria-label={t('groupOverviewSearchMembers')} className="mb-3 h-9" />
            <div className="max-h-[300px] space-y-1 overflow-y-auto pr-1">
              {visibleMembers.length ? visibleMembers.map((member) => {
                const role = groupMemberRole(group, member.id, member.name);
                const latest = [...messages].reverse().find((message) => message.senderId === member.id);
                return (
                  <div key={member.id} className="flex items-center gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-muted/60">
                    <MemberAvatar name={member.name} size={34} />
                    <div className="min-w-0 flex-1"><div className="truncate text-[13px] font-medium text-foreground">{member.name}</div><div className="truncate text-[11px] text-muted-foreground">{member.email || member.accountId || (latest ? t('groupOverviewRecentMessage').replace('{time}', formatRelativeShort(latest.createdAt)) : t('groupOverviewNoMessage'))}</div></div>
                    <Badge variant={role === 'owner' ? 'soft' : role === 'admin' ? 'secondary' : 'outline'} className="shrink-0 text-[11px]">{groupRoleBadgeLabel(role)}</Badge>
                  </div>
                );
              }) : <p className="px-2 py-6 text-center text-[13px] text-muted-foreground">{t('groupOverviewNoMatchingMembers')}</p>}
            </div>
          </Card>
        </div>

        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between gap-3"><div><h3 className="text-[16px] font-semibold text-foreground">{t('groupOverviewRecentActivityTitle')}</h3><p className="mt-0.5 text-[12px] text-muted-foreground">{t('groupOverviewRecentActivityDesc')}</p></div><Activity className="size-4 text-muted-foreground" /></div>
          {recentMessages.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {recentMessages.map((message) => (
                <button type="button" key={message.id} onClick={() => onOpenTab('chat')} className="flex min-w-0 items-start gap-3 rounded-xl bg-muted/40 px-3 py-3 text-left transition-colors hover:bg-muted/70">
                  <MemberAvatar name={message.senderName || t('groupOverviewGroupAssistant')} size={30} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium text-foreground">{message.senderName || t('groupOverviewGroupAssistant')} · {formatRelativeShort(message.createdAt)}</span><span className="mt-0.5 block line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">{message.body}</span></span>
                </button>
              ))}
            </div>
          ) : <p className="m-0 text-[13px] text-muted-foreground">{t('groupOverviewNoRecentMessages')}</p>}
        </Card>
      </div>
    </section>
  );
}
