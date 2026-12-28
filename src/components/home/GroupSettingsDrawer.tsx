import { useEffect, useMemo, useState } from 'react';
import { Check, Cpu, Link2, Package, Plus, RefreshCw, Search, Settings2, ShieldCheck, Trash2, Unplug, UserCheck, Users, X } from 'lucide-react';
import type { CloudWorkspace, GroupJoinRequest } from './enterpriseStore';
import { GroupAvatar, MemberAvatar } from './groupUi';
import { GROUP_ROLE_OPTIONS, groupMemberRole, parseGroupRoleInput, resolveGroupRoleTarget } from './teamPermissions';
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
import { useLanguageStore } from '../../stores/language.store';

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
  onDissolve?: () => Promise<void>;
  dissolving?: boolean;
  directStatus?: 'idle' | 'creating' | 'waiting' | 'connecting' | 'connected' | 'error';
  directPassphrase?: string;
  directRemoteSignal?: string;
  directLocalSignal?: string;
  directError?: string;
  onDirectPassphraseChange?: (value: string) => void;
  onDirectRemoteSignalChange?: (value: string) => void;
  onDirectCreateOffer?: () => void | Promise<void>;
  onDirectAcceptOffer?: () => void | Promise<void>;
  onDirectAcceptAnswer?: () => void | Promise<void>;
  onDirectDisconnect?: () => void;
  onOpenTab: (tab: 'chat' | 'tasks' | 'models' | 'skills') => void;
}

export default function GroupSettingsDrawer(props: GroupSettingsDrawerProps) {
  const { open, group, canManage, isOwner } = props;
  const { t } = useLanguageStore();
  const text = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((value, [name, replacement]) => value.split(`{${name}}`).join(replacement), t(key));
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
  const [dissolveConfirm, setDissolveConfirm] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(group.name);
    setAnnouncement(group.announcement || '');
    setMemberSearch('');
    setPendingRemovalMember(null);
    setDissolveConfirm(false);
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
  const joinRequestMethodLabel = (request: GroupJoinRequest) => request.method === 'qr' ? t('groupSettingsQrMethod') : request.method === 'email' ? t('groupSettingsEmailMethod') : t('groupSettingsAccountIdMethod');
  const roleLabel = (role: 'owner' | 'admin' | 'member') => role === 'owner' ? t('groupSettingsOwnerRole') : role === 'admin' ? t('groupSettingsSubAdminRole') : t('groupSettingsMemberRole');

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
      setRoleError(error instanceof Error ? error.message : t('groupSettingsRoleAssignFailed'));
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
      setRoleError(t('groupSettingsRoleInputError'));
      return;
    }
    const target = resolveGroupRoleTarget(group, roleMemberInput);
    if (target.error || !target.memberId) {
      setRoleError(target.error || t('groupSettingsMemberNotFound'));
      return;
    }
    if (target.memberId === group.ownerId) {
      setRoleError(t('groupSettingsOwnerRoleFixedError'));
      return;
    }
    setRoleError('');
    setRoleBusyId('direct');
    try {
      await props.onChangeRole(target.memberId, role);
      setRoleMemberInput('');
    } catch (error) {
      setRoleError(error instanceof Error ? error.message : t('groupSettingsRoleAssignFailed'));
    } finally {
      setRoleBusyId(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) props.onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-[520px]">
        <SheetHeader>
          <SheetTitle>{t('groupSettingsTitle')}</SheetTitle>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mb-6 flex items-center gap-4">
            <GroupAvatar group={group} size={56} />
            <div className="min-w-0">
              <div className="truncate text-[18px] font-semibold text-foreground">{group.name}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[14px] text-muted-foreground">
                <Users className="size-4" />
                {text('groupSettingsMemberCount', { count: String(memberCount) })}
              </div>
            </div>
          </div>

          <FieldGroup>
            <div className="grid grid-cols-3 gap-2.5">
              <Button type="button" variant="outline" className="h-11" onClick={() => props.onOpenTab('tasks')}>
                {text('groupSettingsTasksTab', { count: String(props.taskCount) })}
              </Button>
              <Button type="button" variant="outline" className="h-11" onClick={() => props.onOpenTab('models')}>
                <Cpu data-icon="inline-start" />
                {t('groupSettingsModelsTab')}
              </Button>
              <Button type="button" variant="outline" className="h-11" onClick={() => props.onOpenTab('skills')}>
                <Package data-icon="inline-start" />
                {t('groupSettingsSkillsTab')}
              </Button>
            </div>

            {canManage && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-bg)] px-3.5 py-3">
                <div className="min-w-0">
                  <h3 className="m-0 text-[14px] font-semibold text-foreground">{t('groupSettingsManageModels')}</h3>
                  <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{t('groupSettingsManageModelsHint')}</p>
                </div>
                <Button type="button" size="sm" className="shrink-0" onClick={() => props.onOpenTab('models')}>
                  <Settings2 data-icon="inline-start" />
                  {t('groupSettingsManageModelButton')}
                </Button>
              </div>
            )}

            <Separator />

            <Field>
              <FieldLabel htmlFor="gs-group-name">{t('groupSettingsGroupName')}</FieldLabel>
              <Input id="gs-group-name" className="h-11 text-[15px]" disabled={!canManage} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </Field>
            <Field>
              <FieldLabel htmlFor="gs-group-announcement">{t('groupSettingsAnnouncement')}</FieldLabel>
              <Textarea
                id="gs-group-announcement"
                className="text-[14px]"
                disabled={!canManage}
                rows={3}
                value={announcement}
                onChange={(e) => setAnnouncement(e.target.value)}
                maxLength={500}
                placeholder={t('groupSettingsAnnouncementPlaceholder')}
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
                  {t('groupSettingsSaveProfile')}
                </Button>
              </div>
            )}

            <Separator />

            <Field>
              <FieldLabel htmlFor="gs-invite">{props.remoteConnected ? t('groupSettingsInviteRemote') : t('groupSettingsInviteLocal')}</FieldLabel>
              <div className="flex items-center gap-2.5">
                <Input
                  id="gs-invite"
                  className="h-11 flex-1 text-[15px]"
                  value={inviteValue}
                  onChange={(e) => setInviteValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void submitInvite(); }
                  }}
                  placeholder={props.remoteConnected ? t('groupSettingsInviteRemotePlaceholder') : t('groupSettingsInviteLocalPlaceholder')}
                  aria-label={props.remoteConnected ? t('groupSettingsInviteRemoteAria') : t('groupSettingsInviteLocalAria')}
                />
                <Button type="button" size="lg" disabled={!canInvite || inviting || props.busy} onClick={() => void submitInvite()}>
                  {inviting ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
                  {t('groupSettingsInvite')}
                </Button>
              </div>
              {!!group.invitedCount && group.invitedCount > 0 && (
                <div className="mt-2 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status">
                  <Users className="size-3.5" />
                  <span>{text('groupSettingsPendingInvites', { count: String(group.invitedCount) })}</span>
                </div>
              )}
            </Field>

            {props.remoteConnected && canManage && props.onCreateJoinQr && (
              <section aria-label={t('groupSettingsQrSection')} className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="m-0 text-[15px] font-semibold text-foreground">{t('groupSettingsQrSection')}</h3>
                    <p className="mt-1 text-[12px] text-muted-foreground">{t('groupSettingsQrHint')}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={props.joinQrBusy} onClick={() => void props.onCreateJoinQr!()}>
                    {props.joinQrBusy && <Spinner data-icon="inline-start" />}
                    {props.joinQr ? t('groupSettingsRefreshQr') : t('groupSettingsGenerateQr')}
                  </Button>
                </div>
                {props.joinQr && (
                  <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-background p-3">
                    <div className="size-32 shrink-0 overflow-hidden rounded-md bg-white p-1" aria-label={t('groupSettingsQrAria')} dangerouslySetInnerHTML={{ __html: qrSvg(props.joinQr.joinUrl) }} />
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="m-0 break-all text-[11px] leading-relaxed text-muted-foreground">{props.joinQr.joinUrl}</p>
                      <Button type="button" variant="outline" size="sm" onClick={() => { void navigator.clipboard?.writeText(props.joinQr!.joinUrl); }}>{t('groupSettingsCopyJoinLink')}</Button>
                      <p className="m-0 text-[11px] text-muted-foreground">{text('groupSettingsQrExpires', { date: new Date(props.joinQr.expiresAt).toLocaleString() })}</p>
                    </div>
                  </div>
                )}
              </section>
            )}

            {props.onDirectCreateOffer && props.onDirectAcceptOffer && props.onDirectAcceptAnswer && props.onDirectDisconnect && (
              <section aria-label={t('groupSettingsDirectSection')} className="space-y-3 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-bg)] p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-2">
                    <Link2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <h3 className="m-0 text-[15px] font-semibold text-foreground">{t('groupSettingsDirectSection')}</h3>
                      <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{t('groupSettingsDirectHint')}</p>
                    </div>
                  </div>
                  <Badge variant={props.directStatus === 'connected' ? 'soft' : 'outline'}>{props.directStatus === 'connected' ? t('groupSettingsDirectConnected') : props.directStatus === 'connecting' ? t('groupSettingsDirectConnecting') : props.directStatus === 'waiting' ? t('groupSettingsDirectWaiting') : t('groupSettingsDirectDisconnected')}</Badge>
                </div>
                <Field>
                  <FieldLabel htmlFor="gs-direct-passphrase">{t('groupSettingsDirectPassphrase')}</FieldLabel>
                  <Input
                    id="gs-direct-passphrase"
                    type="password"
                    className="h-10 text-[14px]"
                    value={props.directPassphrase || ''}
                    onChange={(event) => props.onDirectPassphraseChange?.(event.target.value)}
                    placeholder={t('groupSettingsDirectPassphrasePlaceholder')}
                    maxLength={256}
                    autoComplete="new-password"
                  />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={(props.directPassphrase || '').trim().length < 12 || props.directStatus === 'creating'} onClick={() => void props.onDirectCreateOffer?.()}>
                    <Link2 data-icon="inline-start" />{t('groupSettingsDirectCreateOffer')}
                  </Button>
                  {props.directStatus !== 'idle' && <Button type="button" variant="outline" size="sm" onClick={props.onDirectDisconnect}><Unplug data-icon="inline-start" />{t('groupSettingsDirectDisconnect')}</Button>}
                </div>
                {!!props.directLocalSignal && (
                  <Field>
                    <FieldLabel htmlFor="gs-direct-local-signal">{t('groupSettingsDirectLocalSignal')}</FieldLabel>
                    <Textarea id="gs-direct-local-signal" className="min-h-24 font-mono text-[11px]" readOnly value={props.directLocalSignal} />
                    <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => { void navigator.clipboard?.writeText(props.directLocalSignal || ''); }}>{t('groupSettingsDirectCopyLocalSignal')}</Button>
                  </Field>
                )}
                <Field>
                  <FieldLabel htmlFor="gs-direct-remote-signal">{t('groupSettingsDirectRemoteSignal')}</FieldLabel>
                  <Textarea
                    id="gs-direct-remote-signal"
                    className="min-h-24 font-mono text-[11px]"
                    value={props.directRemoteSignal || ''}
                    onChange={(event) => props.onDirectRemoteSignalChange?.(event.target.value)}
                    placeholder={t('groupSettingsDirectRemoteSignalPlaceholder')}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={!props.directRemoteSignal?.trim()} onClick={() => void props.onDirectAcceptOffer?.()}>{t('groupSettingsDirectAcceptOffer')}</Button>
                    <Button type="button" variant="outline" size="sm" disabled={!props.directRemoteSignal?.trim()} onClick={() => void props.onDirectAcceptAnswer?.()}>{t('groupSettingsDirectAcceptAnswer')}</Button>
                  </div>
                </Field>
                {props.directError && <p role="alert" className="m-0 text-[12px] text-[var(--error)]">{props.directError}</p>}
                <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">{t('groupSettingsDirectTransportHint')}</p>
              </section>
            )}

            {props.remoteConnected && canManage && (
              <section aria-label={t('groupSettingsPendingJoinSection')} className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCheck className="size-4 text-muted-foreground" />
                    <h3 className="m-0 text-[15px] font-semibold text-foreground">{t('groupSettingsJoinRequests')}</h3>
                    {(group.pendingJoinCount || props.joinRequests.length) > 0 && (
                      <Badge variant="secondary">{group.pendingJoinCount || props.joinRequests.length}</Badge>
                    )}
                  </div>
                  <Button type="button" variant="ghost" size="sm" disabled={props.joinRequestsBusy} onClick={() => void props.onRefreshJoinRequests()}>
                    <RefreshCw className={props.joinRequestsBusy ? 'animate-spin' : ''} data-icon="inline-start" />{t('groupSettingsRefresh')}
                  </Button>
                </div>
                {props.joinRequestsBusy && props.joinRequests.length === 0 ? (
                  <div className="py-3 text-center text-[12px] text-muted-foreground">{t('groupSettingsLoadingRequests')}</div>
                ) : props.joinRequests.length === 0 ? (
                  <div className="rounded-lg bg-background/60 px-3 py-4 text-center text-[12px] text-muted-foreground">{t('groupSettingsNoPendingRequests')}</div>
                ) : (
                  <div className="space-y-2">
                    {props.joinRequests.map((request) => (
                      <div key={request.id} className="rounded-lg border border-border bg-background px-3 py-2.5">
                        <div className="flex flex-wrap items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-foreground">{request.requesterName || request.requesterEmail || request.requesterAccountId || t('groupSettingsPendingMember')}</div>
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {joinRequestMethodLabel(request)}{request.identifier ? ` · ${request.identifier}` : ''}
                              {request.requesterEmail && request.requesterEmail !== request.identifier ? ` · ${request.requesterEmail}` : ''}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button type="button" size="sm" disabled={!!joinRequestBusyId} onClick={() => void reviewJoinRequest(request, 'approve')}>
                              {joinRequestBusyId === request.id && <Spinner data-icon="inline-start" />}{t('groupSettingsApprove')}
                            </Button>
                            <Button type="button" variant="outline" size="sm" disabled={!!joinRequestBusyId} onClick={() => void reviewJoinRequest(request, 'reject')}>{t('groupSettingsReject')}</Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">{t('groupSettingsReviewHint')}</p>
              </section>
            )}

            <Separator />

            <section aria-label={t('groupSettingsMembersSection')}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-foreground">{t('groupSettingsRolesMembers')}</h3>
                <span className="text-[15px] text-muted-foreground">{memberCount}</span>
              </div>

              {members.length > 6 && (
                <div className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3">
                  <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <Input
                    value={memberSearch}
                    onChange={(event) => setMemberSearch(event.target.value)}
                    placeholder={t('groupSettingsSearchMembers')}
                    aria-label={t('groupSettingsSearchMembersAria')}
                    className="h-9 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                  />
                  {memberSearch && (
                    <Button type="button" variant="ghost" size="icon-xs" className="shrink-0" aria-label={t('groupSettingsClearMembersSearch')} onClick={() => setMemberSearch('')}>
                      <X />
                    </Button>
                  )}
                </div>
              )}

              {isOwner && (
                <form
                  className="mb-5 space-y-3 rounded-xl border border-border bg-muted/40 p-3.5"
                  aria-label={t('groupSettingsDirectAssignAria')}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleDirectAssign();
                  }}
                >
                  <div className="text-[14px] font-medium text-foreground">{t('groupSettingsDirectAssignTitle')}</div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Input
                      value={roleMemberInput}
                      list="gs-role-member-options"
                      onChange={(e) => { setRoleMemberInput(e.target.value); setRoleError(''); }}
                      placeholder={t('groupSettingsMemberTargetPlaceholder')}
                      aria-label={t('groupSettingsMemberTargetAria')}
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
                      placeholder={t('groupSettingsRolePlaceholder')}
                      aria-label={t('groupSettingsRoleAria')}
                      maxLength={20}
                    />
                    <datalist id="gs-role-name-options">
                      <option value="分管理员">{t('groupSettingsSubAdminRole')}</option>
                      <option value="普通成员">{t('groupSettingsMemberRole')}</option>
                    </datalist>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {GROUP_ROLE_OPTIONS.map((option) => (
                        <Button key={option.value} type="button" size="xs" variant={roleTextInput.trim() === option.value ? 'default' : 'outline'} onClick={() => setRoleTextInput(option.value)}>
                          {option.value === '分管理员' ? t('groupSettingsSubAdminRole') : t('groupSettingsMemberRole')}
                        </Button>
                      ))}
                    </div>
                    <Button type="submit" size="sm" disabled={!roleMemberInput.trim() || !roleTextInput.trim() || !!roleBusyId}>
                      {roleBusyId === 'direct' && <Spinner data-icon="inline-start" />}
                      {t('groupSettingsAssignRole')}
                    </Button>
                  </div>
                  {roleError && <p role="alert" className="m-0 text-[12px] text-[var(--error)]">{roleError}</p>}
                  <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
                    {t('groupSettingsRoleHint')}
                  </p>
                </form>
              )}

              <div className="flex flex-col">
                {(visibleMembers.length ? visibleMembers : (members.length ? [] : [{ id: group.ownerId || 'owner', name: group.owner }])).map((member) => {
                  const role = groupMemberRole(group, member.id, member.name);
                  return (
                    <div key={member.id} className="flex flex-wrap items-center gap-3 border-b border-border py-3 last:border-b-0">
                      <MemberAvatar name={member.name} size={38} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[15px] font-medium text-foreground">{member.name}</div>
                        {(member.accountId || member.email) && (
                          <div className="truncate text-xs text-muted-foreground">{member.accountId ? `ID: ${member.accountId}` : member.email}</div>
                        )}
                      </div>
                          <Badge variant={role === 'owner' ? 'soft' : role === 'admin' ? 'secondary' : 'outline'}>{roleLabel(role)}</Badge>
                      {isOwner && role !== 'owner' && (
                        <div className="flex items-center gap-1.5">
                          <Select
                            value={role === 'admin' ? 'admin' : 'member'}
                            disabled={roleBusyId === member.id}
                            onValueChange={(value) => {
                              if (value === 'admin' || value === 'member') void handleRoleForMember(member.id, value);
                            }}
                          >
                            <SelectTrigger size="sm" className="w-[110px]" aria-label={text('groupSettingsMemberRoleAria', { name: member.name })}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                <SelectItem value="admin">{t('groupSettingsSubAdminRole')}</SelectItem>
                                <SelectItem value="member">{t('groupSettingsMemberRole')}</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                          {pendingRemovalMember === member.id ? (
                            <div className="flex items-center gap-1 rounded-lg bg-destructive/10 px-1.5 py-1">
                              <span className="px-1 text-[11px] font-medium text-destructive">{t('groupSettingsConfirmRemove')}</span>
                              <Button type="button" variant="ghost" size="icon-xs" disabled={roleBusyId === member.id} aria-label={text('groupSettingsConfirmRemoveMemberAria', { name: member.name })} title={t('groupSettingsConfirmRemove')} className="text-destructive hover:bg-destructive/10" onClick={() => void confirmRemoveMember(member.id)}><Check /></Button>
                              <Button type="button" variant="ghost" size="icon-xs" disabled={roleBusyId === member.id} aria-label={t('groupSettingsCancelRemoveMember')} title={t('groupSettingsCancel')} onClick={() => setPendingRemovalMember(null)}><X /></Button>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={roleBusyId === member.id}
                              className="text-muted-foreground hover:text-[var(--error)]"
                              aria-label={text('groupSettingsRemoveMemberAria', { name: member.name })}
                              title={t('groupSettingsRemoveMemberTitle')}
                              onClick={() => setPendingRemovalMember(member.id)}
                            >
                              <Trash2 />
                            </Button>
                          )}
                        </div>
                      )}
                      {role === 'owner' && isOwner && (
                        <ShieldCheck className="size-4 text-muted-foreground" aria-label={t('groupSettingsOwnerRoleFixed')} />
                      )}
                    </div>
                  );
                })}
                {members.length > 0 && visibleMembers.length === 0 && (
                  <div className="rounded-lg bg-muted/40 px-3 py-6 text-center text-[13px] text-muted-foreground">{t('groupSettingsNoMatchingMember')}</div>
                )}
              </div>
            </section>

            {isOwner && props.onDissolve && (
              <section className="mt-6 space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3.5" aria-label={t('groupSettingsDissolveSection')}>
                <div>
                  <h3 className="m-0 text-[15px] font-semibold text-destructive">{t('groupSettingsDissolveTitle')}</h3>
                  <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{t('groupSettingsDissolveHint')}</p>
                </div>
                {dissolveConfirm ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="destructive" size="sm" disabled={props.dissolving} onClick={() => void props.onDissolve?.()}>
                      {props.dissolving && <Spinner data-icon="inline-start" />}
                      {t('groupSettingsDissolveConfirm')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={props.dissolving} onClick={() => setDissolveConfirm(false)}>{t('groupSettingsCancel')}</Button>
                  </div>
                ) : (
                  <Button type="button" variant="destructive" size="sm" onClick={() => setDissolveConfirm(true)}>
                    <Trash2 data-icon="inline-start" />{t('groupSettingsDissolveButton')}
                  </Button>
                )}
              </section>
            )}
          </FieldGroup>
        </div>
      </SheetContent>
    </Sheet>
  );
}
