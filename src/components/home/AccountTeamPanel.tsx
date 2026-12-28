import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Clock, Cloud, Cpu, LayoutGrid, Lock, Mail, Megaphone, MessageSquare, Package, Plus,
  RefreshCw, Search, Settings2, ShieldCheck, Trash2, UserPlus, Users, X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { CloudWorkspace, EnterpriseProfile, EnterpriseState } from './enterpriseStore';
import type { RemoteConfig } from './remoteSync';
import { GroupAvatar, MemberAvatar, formatRelativeShort } from './groupUi';

type AccountSection = 'teams' | 'directory' | 'sharing';
type SpaceRoleLabel = '所有者' | '管理员' | '成员';

interface AccountTeamPanelProps {
  state: EnterpriseState;
  groups: CloudWorkspace[];
  remote: RemoteConfig;
  remoteBusy: boolean;
  hasElectron: boolean;
  initialGroupId?: string;
  distributionContent?: ReactNode;
  notify: (message: string, isError?: boolean) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onSync: () => void;
  onSaveProfile: (profile: EnterpriseProfile) => void;
  onAddDirectoryMember: (name: string, role: string) => boolean;
  onRemoveDirectoryMember: (id: string) => void;
  onCreateGroup: () => void;
  onOpenGroup: (groupId: string, target: 'chat' | 'tasks' | 'models' | 'skills') => void;
  onManageGroup: (groupId: string) => void;
  onInviteMember: (workspaceId: string, value: string) => Promise<void>;
  onRemoveMember: (workspaceId: string, memberId: string) => Promise<boolean>;
  onChangeMemberRole: (workspaceId: string, memberId: string, role: 'admin' | 'member') => Promise<boolean>;
}

function countMembers(group: CloudWorkspace): number {
  return group.memberIds?.length || group.members?.length || (group.owner ? 1 : 0);
}

export default function AccountTeamPanel(props: AccountTeamPanelProps) {
  const {
    state, groups, remote, remoteBusy, hasElectron, initialGroupId, distributionContent, notify,
  } = props;
  const isRemoteConnected = !!remote.token;
  const selfId = remote.userId || 'local-self';
  // The account avatar is derived from the remote display name when connected.
  // The editable local profile remains independent from the cloud account.
  const accountDisplayName = isRemoteConnected ? (remote.userName || state.profile.name) : state.profile.name;
  const personalWorkspace = state.cloudWorkspaces.find((ws) => ws.isPersonal);

  const [section, setSection] = useState<AccountSection>('teams');
  const [activeSpaceId, setActiveSpaceId] = useState(() => (
    groups.some((group) => group.id === initialGroupId) ? initialGroupId! : (groups[0]?.id || '')
  ));
  const [spaceQuery, setSpaceQuery] = useState('');
  const [memberQuery, setMemberQuery] = useState('');

  const [profileOpen, setProfileOpen] = useState(false);
  const [profileForm, setProfileForm] = useState<EnterpriseProfile>(state.profile);
  const [profileError, setProfileError] = useState('');

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteValue, setInviteValue] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [inviting, setInviting] = useState(false);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [confirmMemberId, setConfirmMemberId] = useState<string | null>(null);

  const [directoryDraft, setDirectoryDraft] = useState({ name: '', role: '' });
  const [directoryQuery, setDirectoryQuery] = useState('');
  const [directoryError, setDirectoryError] = useState('');
  const [confirmDirectoryId, setConfirmDirectoryId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!groups.some((group) => group.id === activeSpaceId)) {
      setActiveSpaceId(groups[0]?.id || '');
    }
  }, [groups, activeSpaceId]);

  useEffect(() => {
    setInviteOpen(false);
    setInviteValue('');
    setInviteError('');
    setConfirmMemberId(null);
    setMemberQuery('');
  }, [activeSpaceId]);

  useEffect(() => () => {
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
  }, []);

  const scheduleConfirmReset = (setter: (value: string | null) => void) => {
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = window.setTimeout(() => setter(null), 5000);
  };

  const activeGroup = groups.find((group) => group.id === activeSpaceId) || null;
  const displayEmail = state.profile.email || remote.email || '';

  const spaceRole = (group: CloudWorkspace): SpaceRoleLabel => {
    const isOwner = group.ownerId ? group.ownerId === selfId : (group.role === 'owner' || !isRemoteConnected);
    if (isOwner) return '所有者';
    if (group.role === 'admin' || group.adminIds?.includes(selfId)) return '管理员';
    return '成员';
  };

  const groupMembers = useMemo(() => {
    if (!activeGroup) return [] as Array<{ id: string; name: string; email?: string }>;
    const list = [...(activeGroup.members || [])];
    if (activeGroup.ownerId && !list.some((member) => member.id === activeGroup.ownerId)) {
      list.unshift({ id: activeGroup.ownerId, name: activeGroup.owner || '群主' });
    }
    if (!list.length) {
      const ids = activeGroup.memberIds?.length ? activeGroup.memberIds : (activeGroup.owner ? [activeGroup.ownerId || 'owner'] : []);
      for (const id of ids) {
        if (list.some((member) => member.id === id)) continue;
        const local = state.members.find((member) => member.id === id);
        list.push({ id, name: local?.name || (id === selfId ? state.profile.name : (activeGroup.owner || '成员')) });
      }
    }
    return list;
  }, [activeGroup, selfId, state.members, state.profile.name]);

  const filteredGroups = useMemo(() => {
    const q = spaceQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((group) => `${group.name} ${group.announcement || ''}`.toLowerCase().includes(q));
  }, [groups, spaceQuery]);

  const filteredGroupMembers = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return groupMembers;
    return groupMembers.filter((member) => `${member.name} ${member.email || ''}`.toLowerCase().includes(q));
  }, [groupMembers, memberQuery]);

  const filteredDirectory = useMemo(() => {
    const q = directoryQuery.trim().toLowerCase();
    if (!q) return state.members;
    return state.members.filter((member) => `${member.name} ${member.role}`.toLowerCase().includes(q));
  }, [state.members, directoryQuery]);

  const openProfileEditor = () => {
    if (!profileOpen) {
      setProfileForm({ ...state.profile, email: isRemoteConnected ? (remote.email || state.profile.email) : state.profile.email });
      setProfileError('');
    }
    setProfileOpen(!profileOpen);
  };

  const profileDirty = profileForm.name.trim() !== state.profile.name
    || profileForm.email.trim() !== state.profile.email
    || profileForm.role.trim() !== state.profile.role;

  const submitProfile = (event: FormEvent) => {
    event.preventDefault();
    if (!profileForm.name.trim()) {
      setProfileError('请填写显示姓名');
      return;
    }
    if (profileForm.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profileForm.email.trim())) {
      setProfileError('邮箱格式不正确，请检查后重试');
      return;
    }
    props.onSaveProfile({ ...profileForm, name: profileForm.name.trim(), role: profileForm.role.trim() || '团队成员' });
    setProfileError('');
    setProfileOpen(false);
  };

  const submitInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeGroup || inviting) return;
    const value = inviteValue.trim();
    if (!value) {
      setInviteError(isRemoteConnected ? '请输入要邀请的成员邮箱或账号 ID' : '请输入成员姓名');
      return;
    }
    if (isRemoteConnected && !(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || /^\d{10}$/.test(value) || /^[a-z0-9_-]{3,32}$/i.test(value))) {
      setInviteError('请输入有效邮箱或账号 ID');
      return;
    }
    setInviting(true);
    setInviteError('');
    try {
      await props.onInviteMember(activeGroup.id, isRemoteConnected ? value.toLowerCase() : value);
      setInviteValue('');
      setInviteOpen(false);
    } catch (error) {
      setInviteError(error instanceof Error ? error.message : '邀请失败，请稍后重试');
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (memberId: string, role: 'admin' | 'member') => {
    if (!activeGroup || busyMemberId) return;
    setBusyMemberId(memberId);
    try {
      await props.onChangeMemberRole(activeGroup.id, memberId, role);
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!activeGroup || busyMemberId) return;
    setBusyMemberId(memberId);
    try {
      await props.onRemoveMember(activeGroup.id, memberId);
    } finally {
      setBusyMemberId(null);
      setConfirmMemberId(null);
    }
  };

  const submitDirectoryMember = (event: FormEvent) => {
    event.preventDefault();
    const name = directoryDraft.name.trim();
    if (!name) {
      setDirectoryError('请填写成员姓名');
      return;
    }
    if (!props.onAddDirectoryMember(name, directoryDraft.role)) {
      setDirectoryError(`「${name}」已在目录中，可直接为其分配任务`);
      return;
    }
    setDirectoryDraft({ name: '', role: '' });
    setDirectoryError('');
  };

  const groupTaskTotal = activeGroup ? state.tasks.filter((task) => task.workspaceId === activeGroup.id).length : 0;
  const adminCount = activeGroup
    ? groupMembers.filter((member) => member.id !== activeGroup.ownerId && activeGroup.adminIds?.includes(member.id)).length
    : 0;
  const activeSpaceRole = activeGroup ? spaceRole(activeGroup) : '成员';
  const canManageSpace = activeGroup && (activeSpaceRole !== '成员' || (!isRemoteConnected && activeGroup.role !== 'member'));
  const canAssignAdmins = !!activeGroup && (
    remote.role === 'admin'
    || activeGroup.ownerId === selfId
    || activeGroup.role === 'owner'
  );
  const canRemoveMembers = canAssignAdmins;

  return (
    <section aria-label="账号与团队管理面板" className="atm-shell">
      <div className="atm-inner">
        <div className="atm-account-band">
          <div className="atm-account-main">
            <MemberAvatar name={accountDisplayName || '我'} size={48} />
            <div className="atm-account-copy">
              <div className="atm-account-title-row">
                <h3>{accountDisplayName || '我'}</h3>
                <Badge variant="outline" className="h-6 px-2.5 text-[12px]">{state.profile.role}</Badge>
                <span className={`atm-status-pill${isRemoteConnected ? ' online' : ''}`}>
                  <i />{isRemoteConnected ? '云端已连接' : '本机模式'}
                </span>
              </div>
              <p className="atm-account-meta">
                <Mail className="size-3.5" />
                <span>{displayEmail || '未填写联系邮箱'}</span>
                {isRemoteConnected && state.lastSyncAt && <><span className="atm-meta-dot">·</span><span>{formatRelativeShort(state.lastSyncAt)}同步</span></>}
              </p>
            </div>
            <div className="atm-account-actions">
              <Button type="button" variant="outline" size="sm" aria-expanded={profileOpen} onClick={openProfileEditor}>
                {profileOpen ? '收起资料' : '编辑资料'}
              </Button>
              {isRemoteConnected ? (
                <>
                  <Button type="button" variant="ghost" size="sm" disabled={remoteBusy} onClick={props.onSync}>
                    <RefreshCw className={remoteBusy ? 'animate-spin' : ''} />
                    {remoteBusy ? '同步中' : '立即同步'}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-[var(--error)]" onClick={props.onDisconnect}>
                    断开云端
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={remoteBusy || !hasElectron}
                  title={hasElectron ? '通过浏览器安全授权登录云端账号' : '请在 ConeCode 桌面客户端中连接云端账号'}
                  onClick={props.onConnect}
                >
                  <Cloud />
                  {remoteBusy ? '连接中…' : '连接云端账号'}
                </Button>
              )}
            </div>
          </div>

          {profileOpen && (
            <form className="atm-profile-editor" onSubmit={submitProfile}>
              <div className="atm-profile-fields">
                <label className="atm-field">
                  <span>显示姓名</span>
                  <Input
                    id="ed-profile-name"
                    className="h-10"
                    value={profileForm.name}
                    maxLength={60}
                    onChange={(event) => setProfileForm({ ...profileForm, name: event.target.value })}
                    autoFocus
                  />
                </label>
                <label className="atm-field">
                  <span>联系邮箱</span>
                  <Input
                    id="ed-profile-email"
                    type="email"
                    className="h-10"
                    value={profileForm.email}
                    readOnly={isRemoteConnected}
                    title={isRemoteConnected ? '已登录云端时与账号邮箱保持一致' : undefined}
                    placeholder="name@company.com"
                    onChange={(event) => setProfileForm({ ...profileForm, email: event.target.value })}
                  />
                  {isRemoteConnected && <small>已登录云端，邮箱与登录账号保持一致</small>}
                </label>
                <label className="atm-field">
                  <span>职能方向</span>
                  <Input
                    id="ed-profile-role"
                    className="h-10"
                    list="atm-role-suggestions"
                    value={profileForm.role}
                    maxLength={40}
                    placeholder="例如：前端工程、产品设计"
                    onChange={(event) => setProfileForm({ ...profileForm, role: event.target.value })}
                  />
                  <datalist id="atm-role-suggestions">
                    <option value="工作区管理员" />
                    <option value="项目负责人" />
                    <option value="前端工程" />
                    <option value="后端工程" />
                    <option value="产品设计" />
                  </datalist>
                </label>
              </div>
              <div className="atm-profile-footer">
                {profileError ? <p role="alert" className="atm-field-error">{profileError}</p> : <p className="atm-form-hint">姓名修改后会同步更新本机任务负责人；团队权限在各空间内单独管理。</p>}
                <div className="flex items-center gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setProfileOpen(false)}>取消</Button>
                  <Button type="submit" size="sm" disabled={!profileDirty || !profileForm.name.trim()}>保存资料</Button>
                </div>
              </div>
            </form>
          )}
        </div>

        <div className="atm-section-nav">
          <Tabs value={section} onValueChange={(value) => { if (value === 'teams' || value === 'directory' || value === 'sharing') setSection(value); }}>
            <TabsList variant="line" aria-label="账号与团队管理分类">
              <TabsTrigger value="teams">
                <Users className="size-4" />
                团队空间
                <span className="atm-tab-count">{groups.length}</span>
              </TabsTrigger>
              <TabsTrigger value="directory">
                本机协作目录
                <span className="atm-tab-count">{state.members.length}</span>
              </TabsTrigger>
              <TabsTrigger value="sharing">
                共享与分发
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {section === 'teams' && (
          <div className="atm-team-layout">
            <aside className="atm-space-nav" aria-label="团队空间列表">
              <div className="atm-space-nav-head">
                <span>团队空间</span>
                <Button type="button" variant="outline" size="xs" onClick={props.onCreateGroup}>
                  <Plus />新建
                </Button>
              </div>
              <div className="atm-search">
                <Search />
                <input value={spaceQuery} onChange={(event) => setSpaceQuery(event.target.value)} placeholder="搜索团队" aria-label="搜索团队空间" />
                {spaceQuery && <button type="button" aria-label="清空团队搜索" onClick={() => setSpaceQuery('')}><X className="size-3.5" /></button>}
              </div>
              <div className="atm-space-list">
                {filteredGroups.length === 0 ? (
                  <p className="atm-nav-empty">{groups.length ? '没有匹配的团队空间' : '还没有团队空间'}</p>
                ) : filteredGroups.map((group) => {
                  const selected = group.id === activeSpaceId;
                  return (
                    <button
                      key={group.id}
                      type="button"
                      className={`atm-space-item${selected ? ' active' : ''}`}
                      aria-pressed={selected}
                      onClick={() => setActiveSpaceId(group.id)}
                    >
                      <GroupAvatar group={group} size={34} />
                      <span className="atm-space-item-copy">
                        <strong>{group.name}</strong>
                        <small>{countMembers(group)} 人 · {spaceRole(group)}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="atm-personal-note">
                <Lock />
                <span>个人空间{personalWorkspace ? `「${personalWorkspace.name}」` : ''}与团队空间互相隔离，仅自己可见。</span>
              </div>
            </aside>

            <div className="atm-space-detail">
              {!activeGroup ? (
                <Empty className="py-20">
                  <EmptyHeader>
                    <span className="mb-2 grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground"><Users className="size-5" /></span>
                    <EmptyTitle>{groups.length ? '选择一个团队空间' : '创建你的第一个团队空间'}</EmptyTitle>
                    <EmptyDescription>{groups.length ? '从左侧选择空间后，可查看成员、调整权限与发送邀请。' : '团队空间用于邀请成员、分配任务，并共享模型与 Skill。'}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button type="button" onClick={props.onCreateGroup}><Plus />新建团队空间</Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <>
                  <header className="atm-detail-head">
                    <div className="atm-detail-id">
                      <GroupAvatar group={activeGroup} size={48} />
                      <div className="min-w-0">
                        <div className="atm-detail-title-row">
                          <h3>{activeGroup.name}</h3>
                          <Badge variant={activeSpaceRole === '所有者' ? 'soft' : 'secondary'} className="h-6 px-2.5 text-[12px]">{activeSpaceRole}</Badge>
                        </div>
                        <p>
                          {groupMembers.length} 位成员 · {groupTaskTotal} 项任务
                          {adminCount > 0 ? ` · ${adminCount} 位管理员` : ''}
                          {activeGroup.updatedAt ? ` · ${formatRelativeShort(activeGroup.updatedAt)}更新` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="atm-detail-actions">
                      <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenGroup(activeGroup.id, 'chat')}>
                        <MessageSquare />进入群聊
                      </Button>
                      {canManageSpace && (
                        <Button type="button" variant="ghost" size="icon-sm" title="群资料与设置" aria-label={`管理 ${activeGroup.name} 设置`} onClick={() => props.onManageGroup(activeGroup.id)}>
                          <Settings2 />
                        </Button>
                      )}
                    </div>
                  </header>

                  {activeGroup.announcement && (
                    <div className="atm-announcement">
                      <Megaphone />
                      <p>{activeGroup.announcement}</p>
                    </div>
                  )}

                  <div className="atm-members-section">
                    <div className="atm-members-toolbar">
                      <div className="atm-members-heading">
                        <h4>成员与权限</h4>
                        <span>{groupMembers.length} 人</span>
                      </div>
                      <div className="atm-members-tools">
                        {groupMembers.length > 5 && (
                          <div className="atm-search compact">
                            <Search />
                            <input value={memberQuery} onChange={(event) => setMemberQuery(event.target.value)} placeholder="搜索姓名或邮箱" aria-label="搜索团队成员" />
                            {memberQuery && <button type="button" aria-label="清空成员搜索" onClick={() => setMemberQuery('')}><X className="size-3.5" /></button>}
                          </div>
                        )}
                        {canManageSpace && (
                          <Button type="button" size="sm" aria-expanded={inviteOpen} onClick={() => { setInviteOpen(!inviteOpen); setInviteError(''); }}>
                            <UserPlus />{inviteOpen ? '收起邀请' : '邀请成员'}
                          </Button>
                        )}
                      </div>
                    </div>

                    {inviteOpen && (
                      <form className="atm-invite-panel" onSubmit={submitInvite}>
                        <div className="atm-invite-fields">
                          <label className="atm-field flex-1">
                            <span>{isRemoteConnected ? '成员邮箱或账号 ID' : '成员姓名'}</span>
                            <Input
                              className="h-10"
                              type="text"
                              value={inviteValue}
                              autoFocus
                              maxLength={isRemoteConnected ? 200 : 60}
                              placeholder={isRemoteConnected ? 'name@company.com 或 account_id' : '输入要加入群聊的成员姓名'}
                              onChange={(event) => { setInviteValue(event.target.value); setInviteError(''); }}
                            />
                          </label>
                          <div className="atm-invite-buttons">
                            <Button type="button" variant="ghost" size="sm" onClick={() => { setInviteOpen(false); setInviteValue(''); }}>取消</Button>
                            <Button type="submit" size="sm" disabled={inviting || !inviteValue.trim()}>
                              {inviting && <Spinner />}
                              {inviting ? '发送中…' : isRemoteConnected ? '发送邀请' : '加入群聊'}
                            </Button>
                          </div>
                        </div>
                        {inviteError
                          ? <p role="alert" className="atm-field-error">{inviteError}</p>
                          : <p className="atm-form-hint">{isRemoteConnected ? '对方注册后会进入待审核列表，仍需群主或管理员通过。' : '本机邀请只添加成员到当前群聊，不会创建云端账号。'}</p>}
                      </form>
                    )}

                    {(activeGroup.invitedCount || 0) > 0 && (
                      <div className="atm-pending-row">
                        <Clock />
                        <span>有 {activeGroup.invitedCount} 个未注册邀请，注册后仍需审核</span>
                        <Badge variant="secondary" className="ml-auto h-6 text-[11px]">待审核</Badge>
                      </div>
                    )}

                    <div className="atm-member-table" role="table" aria-label="团队成员列表">
                      <div className="atm-member-thead" role="row">
                        <span role="columnheader">成员</span>
                        <span role="columnheader">团队权限</span>
                        <span role="columnheader">本群任务</span>
                        <span role="columnheader" className="text-right">操作</span>
                      </div>
                      {filteredGroupMembers.length === 0 ? (
                        <p className="atm-table-empty">没有匹配「{memberQuery}」的成员</p>
                      ) : filteredGroupMembers.map((member) => {
                        const isOwner = member.id === activeGroup.ownerId || (!activeGroup.ownerId && member.name === activeGroup.owner);
                        const isAdmin = !isOwner && (activeGroup.adminIds?.includes(member.id) || member.id === selfId && activeGroup.role === 'admin');
                        const isSelf = member.id === selfId || member.name === state.profile.name;
                        const taskCount = state.tasks.filter((task) => task.workspaceId === activeGroup.id && (task.assigneeId ? task.assigneeId === member.id : task.assignee === member.name)).length;
                        const removable = !isOwner && canRemoveMembers;
                        const confirming = confirmMemberId === member.id;
                        return (
                          <div key={member.id} className="atm-member-row" role="row">
                            <div className="atm-member-cell-id" role="cell">
                              <MemberAvatar name={member.name} size={34} />
                              <div className="min-w-0">
                                <div className="atm-member-name">
                                  <span className="truncate">{member.name}</span>
                                  {isSelf && <span className="atm-self-tag">我</span>}
                                </div>
                                <p className="atm-member-sub">{member.email || (isSelf && displayEmail ? displayEmail : isOwner ? '团队创建者' : '团队成员')}</p>
                              </div>
                            </div>
                            <div role="cell" className="flex items-center">
                              {canAssignAdmins && !isOwner ? (
                                <Select value={isAdmin ? 'admin' : 'member'} disabled={busyMemberId === member.id} onValueChange={(value) => { if (value === 'admin' || value === 'member') void handleRoleChange(member.id, value); }}>
                                  <SelectTrigger size="sm" className="w-[108px]" aria-label={`${member.name} 的团队权限`}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectGroup>
                                      <SelectItem value="admin">管理员</SelectItem>
                                      <SelectItem value="member">普通成员</SelectItem>
                                    </SelectGroup>
                                  </SelectContent>
                                </Select>
                              ) : (
                                <Badge variant={isOwner ? 'soft' : 'secondary'} className="h-6 px-2.5 text-[12px]">
                                  {isOwner ? '所有者' : isAdmin ? '管理员' : '普通成员'}
                                </Badge>
                              )}
                            </div>
                            <div role="cell" className="atm-task-count">
                              {taskCount > 0 ? (
                                <button type="button" onClick={() => props.onOpenGroup(activeGroup.id, 'tasks')} title="查看看板任务">{taskCount} 项</button>
                              ) : <span>0 项</span>}
                            </div>
                            <div role="cell" className="atm-row-actions">
                              {removable ? (
                                busyMemberId === member.id ? <Spinner className="text-muted-foreground" /> : confirming ? (
                                  <div className="flex items-center justify-end gap-1">
                                    <Button type="button" variant="destructive" size="xs" onClick={() => void handleRemoveMember(member.id)}>确认移出</Button>
                                    <Button type="button" variant="ghost" size="icon-xs" aria-label="取消移除" onClick={() => setConfirmMemberId(null)}><X /></Button>
                                  </div>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="text-muted-foreground hover:text-[var(--error)]"
                                    aria-label={`将 ${member.name} 移出群聊`}
                                    title="移出群聊"
                                    onClick={() => { setConfirmMemberId(member.id); scheduleConfirmReset(setConfirmMemberId); }}
                                  >
                                    <Trash2 />
                                  </Button>
                                )
                              ) : isOwner ? (
                                <span className="atm-owner-lock" title="不能移除团队所有者"><ShieldCheck className="size-4" /></span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <p className="atm-members-footnote">
                      群主负责设置分管理员。群主和分管理员都可以审核入群申请、邀请与移出团队成员；任务负责人可在看板编辑。
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {section === 'directory' && (
          <section className="atm-directory-panel" aria-label="本机协作目录">
            <div className="atm-directory-head">
              <div>
                <h3>本机协作目录</h3>
                <p>用于离线看板的负责人选择与任务统计。目录条目保存在这台设备上，不会向对方发送邀请或修改云端权限。</p>
              </div>
              <Badge variant="secondary">{state.members.length} 人</Badge>
            </div>

            <form className="atm-directory-form" onSubmit={submitDirectoryMember}>
              <label className="atm-field">
                <span>姓名</span>
                <Input className="h-10" value={directoryDraft.name} placeholder="例如：陈序" maxLength={40} aria-label="新成员姓名" onChange={(event) => { setDirectoryDraft({ ...directoryDraft, name: event.target.value }); setDirectoryError(''); }} />
              </label>
              <label className="atm-field">
                <span>职能分工</span>
                <Input className="h-10" value={directoryDraft.role} placeholder="例如：前端工程、测试" maxLength={40} aria-label="新成员职能" onChange={(event) => setDirectoryDraft({ ...directoryDraft, role: event.target.value })} />
              </label>
              <div className="atm-directory-submit">
                <Button type="submit" disabled={!directoryDraft.name.trim()}><Plus />添加成员</Button>
              </div>
              {directoryError && <p role="alert" className="atm-field-error col-span-full">{directoryError}</p>}
            </form>

            <div className="atm-directory-toolbar">
              <div className="atm-directory-summary">
                <strong>负责人名单</strong>
                <span>{directoryQuery ? `筛选出 ${filteredDirectory.length} / ${state.members.length} 人` : `共 ${state.members.length} 人 · ${state.tasks.length} 项本机任务`}</span>
              </div>
              <div className="atm-search compact">
                <Search />
                <input value={directoryQuery} onChange={(event) => setDirectoryQuery(event.target.value)} placeholder="搜索姓名或职能" aria-label="搜索本机目录" />
                {directoryQuery && <button type="button" aria-label="清空目录搜索" onClick={() => setDirectoryQuery('')}><X className="size-3.5" /></button>}
              </div>
            </div>

            <div className="atm-directory-list">
              {filteredDirectory.length === 0 ? (
                <p className="atm-table-empty py-12">没有匹配「{directoryQuery}」的成员</p>
              ) : filteredDirectory.map((member) => {
                const isSelf = member.name === state.profile.name;
                const assigned = state.tasks.filter((task) => task.assignee === member.name);
                const openTasks = assigned.filter((task) => task.status !== 'done').length;
                return (
                  <div key={member.id} className="atm-directory-row">
                    <MemberAvatar name={member.name} size={36} />
                    <div className="atm-directory-info">
                      <div className="atm-member-name"><span>{member.name}</span>{isSelf && <span className="atm-self-tag">我</span>}</div>
                      <p className="atm-member-sub">{member.role || '团队成员'}</p>
                    </div>
                    <div className="atm-directory-load">
                      <strong>{openTasks}</strong> 项待完成
                      <span>共 {assigned.length} 项任务</span>
                    </div>
                    <div className="atm-row-actions">
                      {!isSelf && (
                        confirmDirectoryId === member.id ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <Button type="button" variant="destructive" size="xs" onClick={() => { props.onRemoveDirectoryMember(member.id); setConfirmDirectoryId(null); }}>确认移除</Button>
                            <Button type="button" variant="ghost" size="icon-xs" aria-label="取消移除目录成员" onClick={() => setConfirmDirectoryId(null)}><X /></Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-[var(--error)]"
                            aria-label={`移除目录成员 ${member.name}`}
                            title="从本机目录移除，不影响已有任务"
                            onClick={() => { setConfirmDirectoryId(member.id); scheduleConfirmReset(setConfirmDirectoryId); }}
                          >
                            <Trash2 />
                          </Button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {section === 'sharing' && (
          <div className="atm-sharing-stack">
            {!isRemoteConnected && (
              <div className="atm-cloud-gate">
                <span className="atm-gate-icon"><Cloud /></span>
                <div className="min-w-0 flex-1">
                  <h3>连接云端账号以分发团队配置</h3>
                  <p>平台模型与 Skill 的跨账号分发需要登录云端。各团队群内的共享资源仍可从本机缓存进入配置。</p>
                </div>
                <Button type="button" variant="outline" size="sm" disabled={remoteBusy || !hasElectron} onClick={props.onConnect}>
                  {remoteBusy ? '连接中…' : '连接云端账号'}
                </Button>
              </div>
            )}

            <section className="atm-group-resources" aria-label="团队空间共享资源">
              <div className="atm-section-title">
                <h3>团队空间共享</h3>
                <p>模型与 Skill 按团队空间授权给群成员，可在对应空间内设置可用范围和安装配置。</p>
              </div>
              {groups.length === 0 ? (
                <div className="atm-resource-empty">
                  <Users />
                  <span>加入或创建团队空间后，即可在这里管理团队共享模型与 Skill。</span>
                  <Button type="button" variant="outline" size="sm" onClick={props.onCreateGroup}>新建团队空间</Button>
                </div>
              ) : (
                <div className="atm-resource-list">
                  {groups.map((group) => {
                    const models = (state.groupModels[group.id] || []).length;
                    const skills = (state.groupSkills[group.id] || []).length;
                    return (
                      <div key={group.id} className="atm-resource-row">
                        <GroupAvatar group={group} size={38} />
                        <div className="min-w-0 flex-1">
                          <strong>{group.name}</strong>
                          <p>{models} 个共享模型 · {skills} 个共享 Skill</p>
                        </div>
                        <div className="atm-resource-actions">
                          <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenGroup(group.id, 'models')}><Cpu />共享模型</Button>
                          <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenGroup(group.id, 'skills')}><Package />共享 Skill</Button>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={`打开 ${group.name} 看板`} title="打开团队看板" onClick={() => props.onOpenGroup(group.id, 'tasks')}><LayoutGrid /></Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {isRemoteConnected && distributionContent && (
              <section className="atm-platform-distribution" aria-label="平台账号分发">
                <div className="atm-section-title">
                  <h3>平台账号分发</h3>
                  <p>面向平台全部账号的统一分发，独立于各团队空间的成员授权。</p>
                </div>
                {distributionContent}
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
