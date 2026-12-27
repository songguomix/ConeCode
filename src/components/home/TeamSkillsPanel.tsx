import { useEffect, useMemo, useState } from 'react';
import { FiCheck, FiDownload, FiPackage, FiRefreshCw, FiSend } from 'react-icons/fi';
import { useSkillsStore, useWorkspaceStore } from '../../stores';
import {
  listRemoteTeamSkills,
  saveRemoteAdminSkill,
  type RemoteConfig,
  type RemoteTeamSkill,
} from './remoteSync';

type TeamMember = { id: string; name: string; email?: string };

function skillId(value: string): string {
  const clean = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return clean || `team-skill-${Date.now().toString(36)}`;
}

export default function TeamSkillsPanel({
  remote,
  members,
  onNotice,
}: {
  remote: RemoteConfig;
  members: TeamMember[];
  onNotice?: (message: string, isError?: boolean) => void;
}) {
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const saveCustom = useSkillsStore((s) => s.saveCustom);
  const installed = useSkillsStore((s) => s.installed);
  const [skills, setSkills] = useState<RemoteTeamSkill[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const [form, setForm] = useState({ id: '', name: '', description: '', content: '', assignedUserIds: [] as string[] });

  const isAdmin = remote.role === 'admin';
  const assignedNames = useMemo(() => new Map(members.map((member) => [member.id, member.name])), [members]);

  const refresh = async () => {
    if (!remote.token) return;
    setLoading(true);
    try {
      setSkills(await listRemoteTeamSkills(remote));
    } catch (error) {
      onNotice?.(error instanceof Error ? error.message : 'Skill 列表加载失败', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, [remote.token, remote.baseUrl]);

  const installSkill = async (skill: RemoteTeamSkill) => {
    const scope = rootPath ? 'project' : 'global';
    const existing = installed.find((item) => item.id === skill.id && item.scope === scope);
    setInstalling(skill.id);
    try {
      const ok = await saveCustom({
        name: skill.name,
        description: skill.description,
        body: skill.content,
        tags: ['team-distributed'],
      }, scope, existing?.id);
      if (!ok) throw new Error(useSkillsStore.getState().error || 'Skill 安装失败');
      onNotice?.(`已将「${skill.name}」安装到${scope === 'project' ? '当前工作区' : '全局技能库'}`);
    } catch (error) {
      onNotice?.(error instanceof Error ? error.message : 'Skill 安装失败', true);
    } finally {
      setInstalling(null);
    }
  };

  const save = async () => {
    if (!form.name.trim() || !form.description.trim() || !form.content.trim()) return;
    setSaving(true);
    try {
      const saved = await saveRemoteAdminSkill(remote, {
        id: skillId(form.id || form.name),
        name: form.name.trim(),
        description: form.description.trim(),
        content: form.content.trim(),
        enabled: true,
        assignedUserIds: form.assignedUserIds,
      });
      setSkills((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      setForm({ id: '', name: '', description: '', content: '', assignedUserIds: [] });
      onNotice?.(`Skill「${saved.name}」已分发`);
    } catch (error) {
      onNotice?.(error instanceof Error ? error.message : 'Skill 分发失败', true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ed-surface ed-team-skills">
      <div className="ed-panel-head">
        <div>
          <h3 className="ed-h3"><FiPackage size={15} /> 团队 Skill 分发</h3>
          <p className="ed-sub">管理员发布团队 Skill，成员可以安装到当前工作区并立即使用。</p>
        </div>
        <button type="button" className="ed-btn ed-btn-ghost ed-btn-sm" disabled={loading} onClick={() => void refresh()}>
          <FiRefreshCw size={13} className={loading ? 'ed-spin' : ''} />刷新
        </button>
      </div>

      {isAdmin && (
        <div className="ed-team-skill-form">
          <div className="ed-field-grid">
            <div className="ed-field"><label htmlFor="ed-team-skill-id">Skill ID（可选）</label><input id="ed-team-skill-id" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} placeholder="例如：release-check" /></div>
            <div className="ed-field"><label htmlFor="ed-team-skill-name">名称</label><input id="ed-team-skill-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：发布检查" /></div>
          </div>
          <div className="ed-field"><label htmlFor="ed-team-skill-desc">描述</label><input id="ed-team-skill-desc" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="说明这个 Skill 适合什么工作" /></div>
          <div className="ed-field"><label htmlFor="ed-team-skill-content">Skill 内容</label><textarea id="ed-team-skill-content" rows={6} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder="填写给模型执行的完整指令和验收要求" /></div>
          <div className="ed-field">
            <label>分发给成员（不选择表示全员可用）</label>
            <div className="ed-check-list">
              {members.map((member) => (
                <label key={member.id} className="ed-check-item">
                  <input type="checkbox" checked={form.assignedUserIds.includes(member.id)} onChange={(event) => setForm((current) => ({ ...current, assignedUserIds: event.target.checked ? [...current.assignedUserIds, member.id] : current.assignedUserIds.filter((id) => id !== member.id) }))} />
                  <span>{member.name}{member.email ? `（${member.email}）` : ''}</span>
                </label>
              ))}
            </div>
          </div>
          <button type="button" className="ed-btn ed-btn-primary ed-btn-sm" disabled={saving || !form.name.trim() || !form.description.trim() || !form.content.trim()} onClick={() => void save()}>
            <FiSend size={13} />{saving ? '分发中…' : '保存并分发 Skill'}
          </button>
        </div>
      )}

      <div className="ed-team-skill-list">
        {skills.length === 0 ? <div className="ed-inline-empty">{loading ? '正在加载团队 Skill…' : '还没有可用的团队 Skill。'}</div> : skills.map((skill) => (
          <div key={skill.id} className="ed-team-skill-row">
            <div className="ed-team-skill-main">
              <div className="ed-label-strong">{skill.name}<span className="ed-fn-tag">{skill.id}</span></div>
              <div className="ed-sub">{skill.description}</div>
              <div className="ed-sub">{skill.assignedUserIds.length ? `指定成员：${skill.assignedUserIds.map((id) => assignedNames.get(id) || id).join('、')}` : '全员可用'}</div>
            </div>
            <button type="button" className="ed-btn ed-btn-secondary ed-btn-sm" disabled={installing === skill.id || skill.enabled === false} onClick={() => void installSkill(skill)}>
              {installing === skill.id ? <FiRefreshCw size={12} className="ed-spin" /> : installed.some((item) => item.id === skill.id) ? <FiCheck size={12} /> : <FiDownload size={12} />}
              {installing === skill.id ? '安装中…' : installed.some((item) => item.id === skill.id) ? '已安装' : '安装到工作区'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
