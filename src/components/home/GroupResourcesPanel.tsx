import { useState } from 'react';
import { Check, Cpu, Package, Pencil, Plus, Settings2, Trash2, X } from 'lucide-react';
import type { CloudWorkspace, GroupSharedModel, GroupSharedSkill } from './enterpriseStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Field, FieldGroup, FieldLabel, FieldSet, FieldLegend } from '@/components/ui/field';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { MemberAvatar } from './groupUi';

interface ModelDraft {
  id?: string;
  name: string;
  provider: string;
  model: string;
  endpoint: string;
  enabled: boolean;
  assignedUserIds: string[];
}

interface SkillDraft {
  id?: string;
  name: string;
  description: string;
  content: string;
  assignedUserIds: string[];
}

const EMPTY_MODEL: ModelDraft = { name: '', provider: '', model: '', endpoint: '', enabled: true, assignedUserIds: [] };
const EMPTY_SKILL: SkillDraft = { name: '', description: '', content: '', assignedUserIds: [] };

interface GroupResourcesPanelProps {
  kind: 'model' | 'skill';
  group: CloudWorkspace;
  canManage: boolean;
  remoteConnected: boolean;
  members: Array<{ id: string; name: string; email?: string }>;
  models: GroupSharedModel[];
  skills: GroupSharedSkill[];
  installedSkillNames: string[];
  busy: boolean;
  onSaveModel: (draft: ModelDraft) => Promise<void>;
  onRemoveModel: (id: string) => Promise<void>;
  onSaveSkill: (draft: SkillDraft) => Promise<void>;
  onRemoveSkill: (id: string) => Promise<void>;
  onInstallSkill: (skill: GroupSharedSkill) => Promise<boolean>;
  onUseInChat: (kind: 'model' | 'skill', item: { id: string; name: string }) => void;
  onOpenLocalModels: () => void;
}

export default function GroupResourcesPanel(props: GroupResourcesPanelProps) {
  const { kind, group, canManage, members, models, skills } = props;
  const [editorOpen, setEditorOpen] = useState(false);
  const [modelDraft, setModelDraft] = useState<ModelDraft>(EMPTY_MODEL);
  const [skillDraft, setSkillDraft] = useState<SkillDraft>(EMPTY_SKILL);
  const [saving, setSaving] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; name: string } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const items = kind === 'model' ? models : skills;
  const noun = kind === 'model' ? '共享模型' : '共享 Skill';

  const openCreate = () => {
    setModelDraft(EMPTY_MODEL);
    setSkillDraft(EMPTY_SKILL);
    setEditorOpen(true);
  };

  const submitModel = async () => {
    if (!modelDraft.name.trim() || !modelDraft.provider.trim() || !modelDraft.model.trim() || saving) return;
    setSaving(true);
    try {
      await props.onSaveModel(modelDraft);
      setEditorOpen(false);
      setModelDraft(EMPTY_MODEL);
    } catch {
      // Parent surfaces the error toast; keep editor open for correction.
    } finally {
      setSaving(false);
    }
  };

  const submitSkill = async () => {
    if (!skillDraft.name.trim() || !skillDraft.content.trim() || saving) return;
    setSaving(true);
    try {
      await props.onSaveSkill(skillDraft);
      setEditorOpen(false);
      setSkillDraft(EMPTY_SKILL);
    } catch {
      // Parent surfaces the error toast; keep editor open for correction.
    } finally {
      setSaving(false);
    }
  };

  const scopeLabel = (assigned: string[]) => {
    if (!assigned.length) return '全员共享';
    if (assigned.length <= 2) {
      const names = assigned.map((id) => members.find((m) => m.id === id)?.name).filter(Boolean);
      if (names.length === assigned.length) return names.join('、');
    }
    return `${assigned.length} 人可见`;
  };

  const selectedScope = kind === 'model' ? modelDraft.assignedUserIds : skillDraft.assignedUserIds;
  const setSelectedScope = (ids: string[]) => {
    if (kind === 'model') setModelDraft((d) => ({ ...d, assignedUserIds: ids }));
    else setSkillDraft((d) => ({ ...d, assignedUserIds: ids }));
  };

  const confirmRemoval = async () => {
    if (!pendingRemoval || removingId) return;
    const { id } = pendingRemoval;
    setRemovingId(id);
    try {
      if (kind === 'model') await props.onRemoveModel(id);
      else await props.onRemoveSkill(id);
      setPendingRemoval(null);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <section className="mx-auto w-full max-w-[1180px] px-6 py-6" aria-label={kind === 'model' ? '群共享模型' : '群共享 Skill'}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-[20px] font-semibold tracking-tight text-foreground">{noun}</h2>
          <span className="text-[16px] font-medium text-muted-foreground">{items.length}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {kind === 'model' && (
            <Button type="button" variant="outline" size="lg" onClick={props.onOpenLocalModels}>
              <Settings2 data-icon="inline-start" />
              本机模型
            </Button>
          )}
          {canManage && (
            <Button type="button" size="lg" onClick={openCreate}>
              <Plus data-icon="inline-start" />
              {kind === 'model' ? '添加模型' : '添加 Skill'}
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <Card className="py-12">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>还没有{noun}</EmptyTitle>
              <EmptyDescription>{canManage ? `添加后，群成员可在「${group.name}」的群聊中直接使用。` : '群主添加后会自动同步到这里。'}</EmptyDescription>
            </EmptyHeader>
            {canManage && (
              <EmptyContent>
                <Button type="button" size="lg" onClick={openCreate}>
                  <Plus data-icon="inline-start" />
                  立即添加
                </Button>
              </EmptyContent>
            )}
          </Empty>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {kind === 'model' ? models.map((model) => (
            <Card key={model.id} className="flex-row items-center gap-4 p-5 transition-shadow hover:shadow-sm">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
                <Cpu className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-[16px] font-semibold text-foreground">{model.name}</h3>
                  {!model.enabled && <Badge variant="outline">已停用</Badge>}
                  {model.assignedUserIds.length > 0 && (
                    <Badge variant="secondary">{scopeLabel(model.assignedUserIds)}</Badge>
                  )}
                </div>
                <p className="mt-1 truncate text-[14px] text-muted-foreground">{model.provider} · {model.model}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button type="button" variant="outline" size="sm" onClick={() => props.onUseInChat('model', model)}>在群聊中使用</Button>
                {canManage && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`编辑共享模型 ${model.name}`}
                      title="编辑"
                      onClick={() => {
                        setModelDraft({ id: model.id, name: model.name, provider: model.provider, model: model.model, endpoint: model.endpoint || '', enabled: model.enabled !== false, assignedUserIds: model.assignedUserIds || [] });
                        setEditorOpen(true);
                      }}
                    >
                      <Pencil />
                    </Button>
                    {pendingRemoval?.id === model.id ? (
                      <div className="flex items-center gap-1 rounded-lg bg-destructive/10 px-1.5 py-1">
                        <span className="px-1 text-[11px] font-medium text-destructive">确认移除？</span>
                        <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === model.id} aria-label={`确认移除共享模型 ${model.name}`} title="确认移除" className="text-destructive hover:bg-destructive/10" onClick={() => void confirmRemoval()}><Check /></Button>
                        <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === model.id} aria-label="取消移除" title="取消" onClick={() => setPendingRemoval(null)}><X /></Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`移除共享模型 ${model.name}`}
                        title="从群内移除"
                        className="text-muted-foreground hover:text-[var(--error)]"
                        onClick={() => setPendingRemoval({ id: model.id, name: model.name })}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </>
                )}
              </div>
            </Card>
          )) : skills.map((skill) => {
            const installed = props.installedSkillNames.includes(skill.name);
            return (
              <Card key={skill.id} className="flex-row items-center gap-4 p-5 transition-shadow hover:shadow-sm">
                <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
                  <Package className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[16px] font-semibold text-foreground">{skill.name}</h3>
                    {installed && <Badge variant="soft">已安装</Badge>}
                    {skill.assignedUserIds.length > 0 && <Badge variant="secondary">{scopeLabel(skill.assignedUserIds)}</Badge>}
                  </div>
                  <p className="mt-1 line-clamp-1 text-[14px] text-muted-foreground">{skill.description || '群内共享 Skill'}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={installingId === skill.id}
                    onClick={async () => {
                      setInstallingId(skill.id);
                      try {
                        const ok = await props.onInstallSkill(skill);
                        if (ok) props.onUseInChat('skill', skill);
                      } finally {
                        setInstallingId(null);
                      }
                    }}
                  >
                    {installingId === skill.id && <Spinner data-icon="inline-start" />}
                    {installed ? '更新并引用' : '安装并引用'}
                  </Button>
                  {canManage && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`编辑共享 Skill ${skill.name}`}
                        title="编辑"
                        onClick={() => {
                          setSkillDraft({ id: skill.id, name: skill.name, description: skill.description, content: skill.content, assignedUserIds: skill.assignedUserIds || [] });
                          setEditorOpen(true);
                        }}
                      >
                        <Pencil />
                      </Button>
                      {pendingRemoval?.id === skill.id ? (
                        <div className="flex items-center gap-1 rounded-lg bg-destructive/10 px-1.5 py-1">
                          <span className="px-1 text-[11px] font-medium text-destructive">确认移除？</span>
                          <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === skill.id} aria-label={`确认移除共享 Skill ${skill.name}`} title="确认移除" className="text-destructive hover:bg-destructive/10" onClick={() => void confirmRemoval()}><Check /></Button>
                          <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === skill.id} aria-label="取消移除" title="取消" onClick={() => setPendingRemoval(null)}><X /></Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`移除共享 Skill ${skill.name}`}
                          title="从群内移除"
                          className="text-muted-foreground hover:text-[var(--error)]"
                          onClick={() => setPendingRemoval({ id: skill.id, name: skill.name })}
                        >
                          <Trash2 />
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Sheet open={editorOpen} onOpenChange={(open) => { if (!saving) setEditorOpen(open); }}>
        <SheetContent side="right" className="w-full sm:max-w-[600px]">
          <SheetHeader>
            <SheetTitle>
              {kind === 'model'
                ? (modelDraft.id ? '编辑共享模型' : '新增共享模型')
                : (skillDraft.id ? '编辑共享 Skill' : '新增共享 Skill')}
            </SheetTitle>
          </SheetHeader>

          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              if (kind === 'model') void submitModel();
              else void submitSkill();
            }}
          >
            <div className="flex-1 overflow-y-auto px-6 py-6">
              <FieldGroup>
                {kind === 'model' ? (
                  <>
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="gm-name">显示名称</FieldLabel>
                        <Input id="gm-name" className="h-11 text-[15px]" value={modelDraft.name} onChange={(e) => setModelDraft({ ...modelDraft, name: e.target.value })} placeholder="代码评审专用模型" />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="gm-provider">Provider</FieldLabel>
                        <Input id="gm-provider" className="h-11 text-[15px]" value={modelDraft.provider} onChange={(e) => setModelDraft({ ...modelDraft, provider: e.target.value })} placeholder="openai / anthropic" />
                      </Field>
                    </div>
                    <Field>
                      <FieldLabel htmlFor="gm-model">模型标识</FieldLabel>
                      <Input id="gm-model" className="h-11 text-[15px]" value={modelDraft.model} onChange={(e) => setModelDraft({ ...modelDraft, model: e.target.value })} placeholder="claude-sonnet-4-5" />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gm-endpoint">API 地址（可选）</FieldLabel>
                      <Input id="gm-endpoint" className="h-11 text-[15px]" value={modelDraft.endpoint} onChange={(e) => setModelDraft({ ...modelDraft, endpoint: e.target.value })} placeholder="默认使用 Provider 地址" />
                    </Field>
                    <label htmlFor="gm-enabled" className="flex cursor-pointer items-center gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-3">
                      <input
                        id="gm-enabled"
                        type="checkbox"
                        checked={modelDraft.enabled}
                        onChange={(event) => setModelDraft({ ...modelDraft, enabled: event.target.checked })}
                        className="size-4 accent-[var(--accent)]"
                      />
                      <span className="min-w-0">
                        <span className="block text-[14px] font-medium text-foreground">启用共享模型</span>
                        <span className="block text-[12px] leading-relaxed text-muted-foreground">停用后会从成员的模型选择器中隐藏，管理员仍可在这里重新启用。</span>
                      </span>
                    </label>
                  </>
                ) : (
                  <>
                    <Field>
                      <FieldLabel htmlFor="gs-name">Skill 名称</FieldLabel>
                      <Input id="gs-name" className="h-11 text-[15px]" value={skillDraft.name} onChange={(e) => setSkillDraft({ ...skillDraft, name: e.target.value })} placeholder="PR 安全审查规范" />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gs-desc">一句话说明</FieldLabel>
                      <Input id="gs-desc" className="h-11 text-[15px]" value={skillDraft.description} onChange={(e) => setSkillDraft({ ...skillDraft, description: e.target.value })} placeholder="这个 Skill 用来做什么" />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gs-content">Skill 指令内容</FieldLabel>
                      <Textarea id="gs-content" className="min-h-44 text-[14px]" value={skillDraft.content} onChange={(e) => setSkillDraft({ ...skillDraft, content: e.target.value })} placeholder="输入完整的 Skill 提示词与执行规范" />
                    </Field>
                  </>
                )}

                {members.length > 0 && (
                  <FieldSet>
                    <div className="flex items-center justify-between">
                      <FieldLegend variant="label" className="mb-0">可见成员</FieldLegend>
                      {selectedScope.length > 0 && (
                        <Button type="button" variant="link" size="sm" onClick={() => setSelectedScope([])}>恢复全员共享</Button>
                      )}
                    </div>
                    <p className="text-[13px] text-muted-foreground">不选择成员时，默认全员共享。</p>
                    <ToggleGroup multiple value={selectedScope} onValueChange={(ids) => setSelectedScope(ids as string[])} className="flex flex-wrap gap-2">
                      {members.map((member) => (
                        <ToggleGroupItem key={member.id} value={member.id} variant="outline" className="h-10 rounded-full px-3.5 text-[14px]">
                          <MemberAvatar name={member.name} size={24} />
                          {member.name}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </FieldSet>
                )}
              </FieldGroup>
            </div>

            <SheetFooter>
              <Button type="button" variant="outline" size="lg" onClick={() => setEditorOpen(false)}>取消</Button>
              <Button
                type="submit"
                size="lg"
                disabled={saving || (kind === 'model'
                  ? !(modelDraft.name.trim() && modelDraft.provider.trim() && modelDraft.model.trim())
                  : !(skillDraft.name.trim() && skillDraft.content.trim()))}
              >
                {saving && <Spinner data-icon="inline-start" />}
                保存并同步
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>
    </section>
  );
}
