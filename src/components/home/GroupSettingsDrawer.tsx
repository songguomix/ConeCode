import { useEffect, useMemo, useState } from 'react';
import { Check, Cpu, Package, Plus, RefreshCw, Search, ShieldCheck, Trash2, UserCheck, Users, X } from 'lucide-react';
import type { CloudWorkspace, GroupJoinRequest } from './enterpriseStore';
import { GroupAvatar, MemberAvatar } from './groupUi';
import { GROUP_ROLE_OPTIONS, groupMemberRole, groupRoleBadgeLabel, parseGroupRoleInput, resolveGroupRoleTarget } from './teamPermissions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { qrSvg } from '../../core/remote/qr';

interface GroupSettingsDrawerProps {
  open: boolean;
  group: CloudWorkspace;
  modelCount: number;
  skillCount: number;
  taskCount: number;
  remoteConnected: boolean;
  canManage: boolean;
  isOwner: boolean;
  busy: boolean;
  onClose: () => void;
  onSaveProfile: (name: string, announcement: string) => Promise<void>;
  onInvite: (value: string) => Promise<void>;
  joinQr?: { joinUrl: string; expiresAt: number };
  joinQrBusy?: boolean;
  onCreateJoinQr?: () => Promise<void>;
  joinRequests: GroupJoinRequest[];
  joinRequestsBusy: boolean;
  onRefreshJoinRequests: () => Promise<void>;
  onReviewJoinRequest: (requestId: string, decision: 'approve' | 'reject') => Promise<void>;
  onRemoveMember: (memberId: string) => Promise<void>;
  onChangeRole: (memberId: string, role: 'admin' | 'member') => Promise<void>;
  onOpenTab: (tab: 'chat' | 'tasks' | 'models' | 'skills') => void;
}

export default function GroupSettingsDrawer(props: GroupSettingsDrawerProps) {
  const { open, group, canManage, isOwner } = props;
  const [name, setName] = useState(group.name);
  const [announcement, setAnnouncement] = useState(group.announcement || '');
  const [inviteValue, setInviteValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [roleMemberInput, setRoleMemberInput] = useState('');
  const [roleTextInput, setRoleTextInput] = useState('分管理员');
  const [roleError, setRoleError] = useState('');
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState('');
  const [pendingRemovalMember, setPendingRemovalMember] = useState<string | null>(null);
  const [joinRequestBusyId, setJoinRequestBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(group.name);
    setAnnouncement(group.announcement || '');
    setMemberSearch('');
    setPendingRemovalMember(null);
  }, [open, group.id, group.name, group.announcement]);

  const members = useMemo(() => {
    const base = group.members?.length ? [...group.members] : [];
    if (group.ownerId && !base.some((member) => member.id === group.ownerId)) {
      base.unshift({ id: group.ownerId, name: group.owner });
    }
    if (!base.length) base.push({ id: group.ownerId || 'owner', name: group.owner });
    return base;
  }, [group.members, group.ownerId, group.owner]);
  const memberCount = Math.max(group.memberIds?.length || 0, members.length, 1);
  const visibleMembers = useMemo(() => {
    const query = memberSearch.trim().toLowerCase();
    if (!query) return members;
    return members.filter((member) => `${member.name} ${member.email || ''} ${member.accountId || ''}`.toLowerCase().includes(query));
  }, [memberSearch, members]);
  const canInvite = props.remoteConnected ? inviteValue.trim().length >= 3 : inviteValue.trim().length > 0;
  const profileDirty = name.trim() !== group.name || announcement.trim() !== (group.announcement || '');
  const joinRequestMethodLabel = (request: GroupJoinRequest) => request.method === 'qr' ? '二维码' : request.method === 'email' ? '邮箱' : '账号 ID';

  const reviewJoinRequest = async (request: GroupJoinRequest, decision: 'approve' | 'reject') => {
    if (joinRequestBusyId) return;
    setJoinRequestBusyId(request.id);
    try {
      await props.onReviewJoinRequest(request.id, decision);
    } finally {
      setJoinRequestBusyId(null);
    }
  };

  const submitInvite = async () => {
    if (!canInvite || inviting) return;
    setInviting(true);
    try {
      await props.onInvite(inviteValue.trim());
      setInviteValue('');
    } catch {
      // Parent notifies; keep input value for retry.
    } finally {
      setInviting(false);
    }
  };

  const handleRoleForMember = async (memberId: string, role: 'admin' | 'member') => {
    if (roleBusyId) return;
    setRoleBusyId(memberId);
    setRoleError('');
    try {
      await props.onChangeRole(memberId, role);
    } catch (error) {
      setRoleError(error instanceof Error ? error.message : '角色分配失败');
    } finally {
      setRoleBusyId(null);
    }
  };

  const confirmRemoveMember = async (memberId: string) => {
    if (roleBusyId) return;
    setRoleBusyId(memberId);
    try {
      await props.onRemoveMember(memberId);
      setPendingRemovalMember(null);
    } catch {
      // Parent notifies on failure.
    } finally {
      setRoleBusyId(null);
    }
  };

  const handleDirectAssign = async () => {
    if (roleBusyId) return;
    const role = parseGroupRoleInput(roleTextInput);
    if (!role) {
      setRoleError('角色请直接输入「分管理员」或「普通成员」');
      return;
    }
    const target = resolveGroupRoleTarget(group, roleMemberInput);
    if (target.error || !target.memberId) {
      setRoleError(target.error || '未找到该成员');
      return;
    }
    if (target.memberId === group.ownerId) {
      setRoleError('对方是总管理员（群主），角色固定且拥有最高权限');
      return;
    }
    setRoleError('');
    setRoleBusyId('direct');
    try {
      await props.onChangeRole(target.memberId, role);
      setRoleMemberInput('');
    } catch (error) {
      setRoleError(error instanceof Error ? error.message : '角色分配失败');
    } finally {
      setRoleBusyId(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) props.onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-[520px]">
        <SheetHeader>
          <SheetTitle>群聊信息</SheetTitle>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mb-6 flex items-center gap-4">
            <GroupAvatar group={group} size={56} />
            <div className="min-w-0">
              <div className="truncate text-[18px] font-semibold text-foreground">{group.name}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[14px] text-muted-foreground">
                <Users className="size-4" />
                {memberCount} 位成员
              </div>
            </div>
          </div>

          <FieldGroup>
            <div className="grid grid-cols-3 gap-2.5">
              <Button type="button" variant="outline" className="h-11" onClick={() => props.onOpenTab('tasks')}>
                看板 {props.taskCount}
              </Button>
              <Button type="button" variant="outline" className="h-11" onClick={() => props.onOpenTab('models')}>
                <Cpu data-icon="inline-start" />
                模型
              </Button>
              <Button type="button" variant="outline" className="h-11" onClick={() => props.onOpenTab('skills')}>
                <Package data-icon="inline-start" />
                Skill
              </Button>
            </div>

            <Separator />

            <Field>
              <FieldLabel htmlFor="gs-group-name">群聊名称</FieldLabel>
              <Input id="gs-group-name" className="h-11 text-[15px]" disabled={!canManage} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </Field>
            <Field>
              <FieldLabel htmlFor="gs-group-announcement">群公告</FieldLabel>
              <Textarea
                id="gs-group-announcement"
                className="text-[14px]"
                disabled={!canManage}
                rows={3}
                value={announcement}
                onChange={(e) => setAnnouncement(e.target.value)}
                maxLength={500}
                placeholder="写下本群的协作目标或约定"
              />
            </Field>
            {canManage && (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={saving || !name.trim() || !profileDirty}
                  onClick={async () => {
                    setSaving(true);
                    try { await props.onSaveProfile(name.trim(), announcement.trim()); } catch { /* notified */ } finally { setSaving(false); }
                  }}
                >
                  {saving && <Spinner data-icon="inline-start" />}
                  保存群资料
                </Button>
              </div>
            )}

            <Separator />

            <Field>
              <FieldLabel htmlFor="gs-invite">{props.remoteConnected ? '按账号 ID 或邮箱邀请成员' : '添加本机成员'}</FieldLabel>
              <div className="flex items-center gap-2.5">
                <Input
                  id="gs-invite"
                  className="h-11 flex-1 text-[15px]"
                  value={inviteValue}
                  onChange={(e) => setInviteValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void submitInvite(); }
                  }}
                  placeholder={props.remoteConnected ? '账号 ID 或 name@company.com' : '输入成员姓名'}
                  aria-label={props.remoteConnected ? '邀请成员账号 ID 或邮箱' : '本地成员姓名'}
                />
                <Button type="button" size="lg" disabled={!canInvite || inviting || props.busy} onClick={() => void submitInvite()}>
                  {inviting ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
                  邀请
                </Button>
              </div>
              {!!group.invitedCount && group.invitedCount > 0 && (
                <div className="mt-2 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status">
                  <Users className="size-3.5" />
                  <span>有 {group.invitedCount} 个未注册邀请，注册后仍需审核通过</span>
                </div>
              )}
            </Field>

            {props.remoteConnected && canManage && props.onCreateJoinQr && (
              <section aria-label="二维码入群" className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="m-0 text-[15px] font-semibold text-foreground">二维码入群</h3>
                    <p className="mt-1 text-[12px] text-muted-foreground">扫码后提交申请，必须经过群主或管理员审核。</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={props.joinQrBusy} onClick={() => void props.onCreateJoinQr!()}>
                    {props.joinQrBusy && <Spinner data-icon="inline-start" />}
                    {props.joinQr ? '刷新二维码' : '生成二维码'}
                  </Button>
                </div>
                {props.joinQr && (
                  <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-background p-3">
                    <div className="size-32 shrink-0 overflow-hidden rounded-md bg-white p-1" aria-label="群聊入群二维码" dangerouslySetInnerHTML={{ __html: qrSvg(props.joinQr.joinUrl) }} />
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="m-0 break-all text-[11px] leading-relaxed text-muted-foreground">{props.joinQr.joinUrl}</p>
                      <Button type="button" variant="outline" size="sm" onClick={() => { void navigator.clipboard?.writeText(props.joinQr!.joinUrl); }}>复制入群链接</Button>
                      <p className="m-0 text-[11px] text-muted-foreground">有效期 {new Date(props.joinQr.expiresAt).toLocaleString()}</p>
                    </div>
                  </div>
                )}
              </section>
            )}

            {props.remoteConnected && canManage && (
              <section aria-label="待审核入群申请" className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCheck className="size-4 text-muted-foreground" />
                    <h3 className="m-0 text-[15px] font-semibold text-foreground">入群申请</h3>
                    {(group.pendingJoinCount || props.joinRequests.length) > 0 && (
                      <Badge variant="secondary">{group.pendingJoinCount || props.joinRequests.length}</Badge>
                    )}
                  </div>
                  <Button type="button" variant="ghost" size="sm" disabled={props.joinRequestsBusy} onClick={() => void props.onRefreshJoinRequests()}>
                    <RefreshCw className={props.joinRequestsBusy ? 'animate-spin' : ''} data-icon="inline-start" />刷新
                  </Button>
                </div>
                {props.joinRequestsBusy && props.joinRequests.length === 0 ? (
                  <div className="py-3 text-center text-[12px] text-muted-foreground">正在加载申请…</div>
                ) : props.joinRequests.length === 0 ? (
                  <div className="rounded-lg bg-background/60 px-3 py-4 text-center text-[12px] text-muted-foreground">暂无待审核申请</div>
                ) : (
                  <div className="space-y-2">
                    {props.joinRequests.map((request) => (
                      <div key={request.id} className="rounded-lg border border-border bg-background px-3 py-2.5">
                        <div className="flex flex-wrap items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-foreground">{request.requesterName || request.requesterEmail || request.requesterAccountId || '待确认成员'}</div>
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {joinRequestMethodLabel(request)}{request.identifier ? ` · ${request.identifier}` : ''}
                              {request.requesterEmail && request.requesterEmail !== request.identifier ? ` · ${request.requesterEmail}` : ''}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button type="button" size="sm" disabled={!!joinRequestBusyId} onClick={() => void reviewJoinRequest(request, 'approve')}>
                              {joinRequestBusyId === request.id && <Spinner data-icon="inline-start" />}通过
                            </Button>
                            <Button type="button" variant="outline" size="sm" disabled={!!joinRequestBusyId} onClick={() => void reviewJoinRequest(request, 'reject')}>拒绝</Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">二维码、邮箱和账号 ID 入群都需要群主或管理员审核。</p>
              </section>
            )}

            <Separator />

            <section aria-label="群成员">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-foreground">团队角色与成员</h3>
                <span className="text-[15px] text-muted-foreground">{memberCount}</span>
              </div>

              {members.length > 6 && (
                <div className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3">
                  <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <Input
                    value={memberSearch}
                    onChange={(event) => setMemberSearch(event.target.value)}
                    placeholder="搜索姓名、邮箱或账号 ID"
                    aria-label="搜索群成员"
                    className="h-9 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                  />
                  {memberSearch && (
                    <Button type="button" variant="ghost" size="icon-xs" className="shrink-0" aria-label="清空成员搜索" onClick={() => setMemberSearch('')}>
                      <X />
                    </Button>
                  )}
                </div>
              )}

              {isOwner && (
                <form
                  className="mb-5 space-y-3 rounded-xl border border-border bg-muted/40 p-3.5"
                  aria-label="直接分配团队角色"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleDirectAssign();
                  }}
                >
                  <div className="text-[14px] font-medium text-foreground">直接输入分配角色</div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Input
                      value={roleMemberInput}
                      list="gs-role-member-options"
                      onChange={(e) => { setRoleMemberInput(e.target.value); setRoleError(''); }}
                      placeholder="成员姓名 / 邮箱 / 账号 ID"
                      aria-label="角色分配目标成员"
                      maxLength={120}
                    />
                    <datalist id="gs-role-member-options">
                      {members.map((member) => (
                        <option key={member.id} value={member.email || member.accountId || member.name}>{member.name}</option>
                      ))}
                    </datalist>
                    <Input
                      value={roleTextInput}
                      list="gs-role-name-options"
                      onChange={(e) => { setRoleTextInput(e.target.value); setRoleError(''); }}
                      placeholder="分管理员 或 普通成员"
                      aria-label="要分配的团队角色"
                      maxLength={20}
                    />
                    <datalist id="gs-role-name-options">
                      <option value="分管理员" />
                      <option value="普通成员" />
                    </datalist>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {GROUP_ROLE_OPTIONS.map((option) => (
                        <Button key={option.value} type="button" size="xs" variant={roleTextInput.trim() === option.value ? 'default' : 'outline'} onClick={() => setRoleTextInput(option.value)}>
                          {option.value}
                        </Button>
                      ))}
                    </div>
                    <Button type="submit" size="sm" disabled={!roleMemberInput.trim() || !roleTextInput.trim() || !!roleBusyId}>
                      {roleBusyId === 'direct' && <Spinner data-icon="inline-start" />}
                      分配角色
                    </Button>
                  </div>
                  {roleError && <p role="alert" className="m-0 text-[12px] text-[var(--error)]">{roleError}</p>}
                  <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
                    群主负责设置分管理员。群主和分管理员都可以审核入群申请、移除成员、指派任务和免审直达已完成。
                  </p>
                </form>
              )}

              <div className="flex flex-col">
                {(visibleMembers.length ? visibleMembers : (members.length ? [] : [{ id: group.ownerId || 'owner', name: group.owner }])).map((member) => {
                  const role = groupMemberRole(group, member.id, member.name);
                  const label = groupRoleBadgeLabel(role);
                  return (
                    <div key={member.id} className="flex flex-wrap items-center gap-3 border-b border-border py-3 last:border-b-0">
                      <MemberAvatar name={member.name} size={38} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[15px] font-medium text-foreground">{member.name}</div>
                        {(member.accountId || member.email) && (
                          <div className="truncate text-xs text-muted-foreground">{member.accountId ? `ID: ${member.accountId}` : member.email}</div>
                        )}
                      </div>
                      <Badge variant={role === 'owner' ? 'soft' : role === 'admin' ? 'secondary' : 'outline'}>{label}</Badge>
                      {isOwner && role !== 'owner' && (
                        <div className="flex items-center gap-1.5">
                          <Select
                            value={role === 'admin' ? 'admin' : 'member'}
                            disabled={roleBusyId === member.id}
                            onValueChange={(value) => {
                              if (value === 'admin' || value === 'member') void handleRoleForMember(member.id, value);
                            }}
                          >
                            <SelectTrigger size="sm" className="w-[110px]" aria-label={`${member.name} 的团队角色`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                <SelectItem value="admin">分管理员</SelectItem>
                                <SelectItem value="member">普通成员</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                          {pendingRemovalMember === member.id ? (
                            <div className="flex items-center gap-1 rounded-lg bg-destructive/10 px-1.5 py-1">
                              <span className="px-1 text-[11px] font-medium text-destructive">确认移除？</span>
                              <Button type="button" variant="ghost" size="icon-xs" disabled={roleBusyId === member.id} aria-label={`确认移除成员 ${member.name}`} title="确认移除" className="text-destructive hover:bg-destructive/10" onClick={() => void confirmRemoveMember(member.id)}><Check /></Button>
                              <Button type="button" variant="ghost" size="icon-xs" disabled={roleBusyId === member.id} aria-label="取消移除成员" title="取消" onClick={() => setPendingRemovalMember(null)}><X /></Button>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={roleBusyId === member.id}
                              className="text-muted-foreground hover:text-[var(--error)]"
                              aria-label={`移除成员 ${member.name}`}
                              title="移除团队成员"
                              onClick={() => setPendingRemovalMember(member.id)}
                            >
                              <Trash2 />
                            </Button>
                          )}
                        </div>
                      )}
                      {role === 'owner' && isOwner && (
                        <ShieldCheck className="size-4 text-muted-foreground" aria-label="总管理员角色固定" />
                      )}
                    </div>
                  );
                })}
                {members.length > 0 && visibleMembers.length === 0 && (
                  <div className="rounded-lg bg-muted/40 px-3 py-6 text-center text-[13px] text-muted-foreground">没有找到匹配的成员</div>
                )}
              </div>
            </section>
          </FieldGroup>
        </div>
      </SheetContent>
    </Sheet>
  );
}
