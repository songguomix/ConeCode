import { useMemo, useState } from 'react';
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
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { MemberAvatar } from './groupUi';
import { useLanguageStore } from '../../stores/language.store';
import { draftFromMarkdown } from '../../core/skills/skills';

interface ModelDraft {
  id?: string;
  name: string;
  provider: string;
  providerType?: string;
  model: string;
  endpoint: string;
  apiKey: string;
  enabled: boolean;
  assignedUserIds: string[];
}

export interface LocalModelOption {
  providerId: string;
  providerType: string;
  providerName: string;
  modelId: string;
  modelName: string;
}

export interface LocalModelGroup {
  providerId: string;
  providerName: string;
  items: LocalModelOption[];
}

/** Filter the local catalog and keep the result grouped by provider. */
export function groupLocalModelOptions(localModels: LocalModelOption[], search = ''): LocalModelGroup[] {
  const query = search.trim().toLowerCase();
  const filtered = query
    ? localModels.filter((item) => `${item.providerName} ${item.providerId} ${item.modelName} ${item.modelId}`.toLowerCase().includes(query))
    : localModels;
  const groups = new Map<string, LocalModelGroup>();
  for (const item of filtered) {
    const current = groups.get(item.providerId);
    if (current) current.items.push(item);
    else groups.set(item.providerId, { providerId: item.providerId, providerName: item.providerName, items: [item] });
  }
  return [...groups.values()];
}

interface SkillDraft {
  id?: string;
  name: string;
  description: string;
  content: string;
  assignedUserIds: string[];
}

const EMPTY_MODEL: ModelDraft = { name: '', provider: '', providerType: '', model: '', endpoint: '', apiKey: '', enabled: true, assignedUserIds: [] };
const EMPTY_SKILL: SkillDraft = { name: '', description: '', content: '', assignedUserIds: [] };

interface GroupResourcesPanelProps {
  kind: 'model' | 'skill';
  group: CloudWorkspace;
  canManage: boolean;
  remoteConnected: boolean;
  members: Array<{ id: string; name: string; email?: string }>;
  models: GroupSharedModel[];
  localModels?: LocalModelOption[];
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
  const { kind, group, canManage, members, models, localModels = [], skills } = props;
  const { t } = useLanguageStore();
  const text = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((value, [name, replacement]) => value.split(`{${name}}`).join(replacement), t(key));
  const [editorOpen, setEditorOpen] = useState(false);
  const [modelDraft, setModelDraft] = useState<ModelDraft>(EMPTY_MODEL);
  const [skillDraft, setSkillDraft] = useState<SkillDraft>(EMPTY_SKILL);
  const [saving, setSaving] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; name: string } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [localModelSearch, setLocalModelSearch] = useState('');
  const [skillDropActive, setSkillDropActive] = useState(false);
  const [skillImportError, setSkillImportError] = useState(false);

  const items = kind === 'model' ? models : skills;
  const noun = kind === 'model' ? t('groupResourceSharedModels') : t('groupResourceSharedSkills');

  const openCreate = () => {
    setModelDraft(EMPTY_MODEL);
    setSkillDraft(EMPTY_SKILL);
    setLocalModelSearch('');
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
    if (!assigned.length) return t('groupResourceAllMembers');
    if (assigned.length <= 2) {
      const names = assigned.map((id) => members.find((m) => m.id === id)?.name).filter(Boolean);
      if (names.length === assigned.length) return names.join('、');
    }
    return text('groupResourceVisibleMembers', { count: String(assigned.length) });
  };

  const selectedScope = kind === 'model' ? modelDraft.assignedUserIds : skillDraft.assignedUserIds;
  const localModelGroups = useMemo(() => groupLocalModelOptions(localModels, localModelSearch), [localModelSearch, localModels]);
  const selectedLocalModelKey = localModels.some((item) => item.providerId === modelDraft.provider && item.modelId === modelDraft.model)
    ? `${modelDraft.provider}::${modelDraft.model}`
    : '';
  const setSelectedScope = (ids: string[]) => {
    if (kind === 'model') setModelDraft((d) => ({ ...d, assignedUserIds: ids }));
    else setSkillDraft((d) => ({ ...d, assignedUserIds: ids }));
  };

  const importDroppedSkill = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setSkillDropActive(false);
    setSkillImportError(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    try {
      const filePath = window.electronAPI?.getPathForFile?.(file);
      const readPackage = window.electronAPI?.skill?.readPackage;
      let draft: { name: string; description: string; body: string } | null = null;
      if (filePath && readPackage) {
        const result = await readPackage(filePath);
        if (!result.ok || !result.draft) throw new Error(result.error || 'invalid skill package');
        draft = result.draft;
      } else {
        const parsed = draftFromMarkdown(await file.text());
        if (parsed) draft = parsed;
      }
      if (!draft) throw new Error('invalid skill file');
      setSkillDraft((current) => ({ ...current, name: draft!.name, description: draft!.description, content: draft!.body }));
    } catch {
      setSkillImportError(true);
    }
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
    <section className="mx-auto w-full max-w-[1180px] px-6 py-6" aria-label={noun}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-[20px] font-semibold tracking-tight text-foreground">{noun}</h2>
          <span className="text-[16px] font-medium text-muted-foreground">{items.length}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {kind === 'model' && (
            <Button type="button" variant="outline" size="lg" onClick={props.onOpenLocalModels}>
              <Settings2 data-icon="inline-start" />
              {t('groupResourceLocalModels')}
            </Button>
          )}
          {canManage && (
            <Button type="button" size="lg" onClick={openCreate}>
              <Plus data-icon="inline-start" />
              {kind === 'model' ? t('groupResourceAddModel') : t('groupResourceAddSkill')}
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <Card className="py-12">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{text('groupResourceEmpty', { noun })}</EmptyTitle>
              <EmptyDescription>{canManage ? text('groupResourceEmptyManageHint', { name: group.name }) : t('groupResourceEmptyMemberHint')}</EmptyDescription>
            </EmptyHeader>
            {canManage && (
              <EmptyContent>
                <Button type="button" size="lg" onClick={openCreate}>
                  <Plus data-icon="inline-start" />
                  {t('groupResourceAddNow')}
                </Button>
              </EmptyContent>
            )}
          </Empty>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {kind === 'model' ? models.map((model) => (
            <Card key={model.id} className="workbench-list-item-enter flex-row items-center gap-4 p-5 transition-shadow hover:shadow-sm">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
                <Cpu className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-[16px] font-semibold text-foreground">{model.name}</h3>
                  {!model.enabled && <Badge variant="outline">{t('groupResourceDisabled')}</Badge>}
                  {model.assignedUserIds.length > 0 && (
                    <Badge variant="secondary">{scopeLabel(model.assignedUserIds)}</Badge>
                  )}
                </div>
                <p className="mt-1 truncate text-[14px] text-muted-foreground">{model.provider} · {model.model}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                  <Button type="button" variant="outline" size="sm" onClick={() => props.onUseInChat('model', model)}>{t('groupResourceUseInChat')}</Button>
                {canManage && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={text('groupResourceEditModelAria', { name: model.name })}
                      title={t('groupResourceEdit')}
                      onClick={() => {
                        setModelDraft({ id: model.id, name: model.name, provider: model.provider, providerType: model.providerType || '', model: model.model, endpoint: model.endpoint || '', apiKey: model.apiKey || '', enabled: model.enabled !== false, assignedUserIds: model.assignedUserIds || [] });
                        setEditorOpen(true);
                      }}
                    >
                      <Pencil />
                    </Button>
                    {pendingRemoval?.id === model.id ? (
                      <div className="flex items-center gap-1 rounded-lg bg-destructive/10 px-1.5 py-1">
                        <span className="px-1 text-[11px] font-medium text-destructive">{t('groupResourceConfirmRemove')}</span>
                        <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === model.id} aria-label={text('groupResourceConfirmRemoveModelAria', { name: model.name })} title={t('groupResourceConfirmRemove')} className="text-destructive hover:bg-destructive/10" onClick={() => void confirmRemoval()}><Check /></Button>
                        <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === model.id} aria-label={t('groupResourceCancelRemove')} title={t('groupResourceCancel')} onClick={() => setPendingRemoval(null)}><X /></Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={text('groupResourceRemoveModelAria', { name: model.name })}
                        title={t('groupResourceRemoveFromGroup')}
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
              <Card key={skill.id} className="workbench-list-item-enter flex-row items-center gap-4 p-5 transition-shadow hover:shadow-sm">
                <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground">
                  <Package className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[16px] font-semibold text-foreground">{skill.name}</h3>
                    {installed && <Badge variant="soft">{t('groupResourceInstalled')}</Badge>}
                    {skill.assignedUserIds.length > 0 && <Badge variant="secondary">{scopeLabel(skill.assignedUserIds)}</Badge>}
                  </div>
                  <p className="mt-1 line-clamp-1 text-[14px] text-muted-foreground">{skill.description || t('groupResourceSharedSkillFallback')}</p>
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
                    {installed ? t('groupResourceUpdateAndUse') : t('groupResourceInstallAndUse')}
                  </Button>
                  {canManage && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={text('groupResourceEditSkillAria', { name: skill.name })}
                        title={t('groupResourceEdit')}
                        onClick={() => {
                          setSkillDraft({ id: skill.id, name: skill.name, description: skill.description, content: skill.content, assignedUserIds: skill.assignedUserIds || [] });
                          setEditorOpen(true);
                        }}
                      >
                        <Pencil />
                      </Button>
                      {pendingRemoval?.id === skill.id ? (
                        <div className="flex items-center gap-1 rounded-lg bg-destructive/10 px-1.5 py-1">
                        <span className="px-1 text-[11px] font-medium text-destructive">{t('groupResourceConfirmRemove')}</span>
                        <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === skill.id} aria-label={text('groupResourceConfirmRemoveSkillAria', { name: skill.name })} title={t('groupResourceConfirmRemove')} className="text-destructive hover:bg-destructive/10" onClick={() => void confirmRemoval()}><Check /></Button>
                        <Button type="button" variant="ghost" size="icon-xs" disabled={removingId === skill.id} aria-label={t('groupResourceCancelRemove')} title={t('groupResourceCancel')} onClick={() => setPendingRemoval(null)}><X /></Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={text('groupResourceRemoveSkillAria', { name: skill.name })}
                          title={t('groupResourceRemoveFromGroup')}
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
                ? (modelDraft.id ? t('groupResourceEditModelTitle') : t('groupResourceNewModelTitle'))
                : (skillDraft.id ? t('groupResourceEditSkillTitle') : t('groupResourceNewSkillTitle'))}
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
                    {localModels.length > 0 && (
                      <Field>
                        <FieldLabel htmlFor="gm-local-model">{t('groupResourceSelectLocalModel')}</FieldLabel>
                        <Input
                          id="gm-local-model-search"
                          className="mb-2 h-10 text-[14px]"
                          value={localModelSearch}
                          onChange={(event) => setLocalModelSearch(event.target.value)}
                          placeholder={t('groupResourceSearchLocalModel')}
                          aria-label={t('groupResourceSearchLocalModelAria')}
                        />
                        <Select
                          value={selectedLocalModelKey}
                          onValueChange={(value) => {
                            if (typeof value !== 'string') return;
                            const selected = localModels.find((item) => `${item.providerId}::${item.modelId}` === value);
                            if (!selected) return;
                            setModelDraft((draft) => ({
                              ...draft,
                              provider: selected.providerId,
                              providerType: selected.providerType,
                              model: selected.modelId,
                              name: draft.name.trim() || selected.modelName,
                            }));
                          }}
                        >
                          <SelectTrigger id="gm-local-model" className="h-11 w-full text-[15px]" aria-label={t('groupResourceSelectLocalModel')}>
                            <SelectValue placeholder={t('groupResourceSelectConfiguredModel')} />
                          </SelectTrigger>
                          <SelectContent>
                            {localModelGroups.length > 0 ? localModelGroups.map((group) => (
                              <SelectGroup key={group.providerId}>
                                <SelectLabel>{group.providerName}</SelectLabel>
                                {group.items.map((item) => (
                                  <SelectItem key={`${item.providerId}::${item.modelId}`} value={`${item.providerId}::${item.modelId}`}>
                                    {item.modelName || item.modelId}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )) : (
                              <div className="px-2.5 py-3 text-[13px] text-muted-foreground">{t('groupResourceNoMatchingLocalModel')}</div>
                            )}
                          </SelectContent>
                        </Select>
                        <p className="m-0 text-[12px] text-muted-foreground">{t('groupResourceLocalModelHint')}</p>
                      </Field>
                    )}
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="gm-name">{t('groupResourceDisplayName')}</FieldLabel>
                        <Input id="gm-name" className="h-11 text-[15px]" value={modelDraft.name} onChange={(e) => setModelDraft({ ...modelDraft, name: e.target.value })} placeholder={t('groupResourceModelNamePlaceholder')} />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="gm-provider">{t('groupResourceProvider')}</FieldLabel>
                        <Input id="gm-provider" className="h-11 text-[15px]" value={modelDraft.provider} onChange={(e) => setModelDraft({ ...modelDraft, provider: e.target.value })} placeholder="openai / anthropic" />
                      </Field>
                    </div>
                    <Field>
                      <FieldLabel htmlFor="gm-model">{t('groupResourceModelId')}</FieldLabel>
                      <Input id="gm-model" className="h-11 text-[15px]" value={modelDraft.model} onChange={(e) => setModelDraft({ ...modelDraft, model: e.target.value })} placeholder={t('groupResourceModelPlaceholder')} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gm-endpoint">{t('groupResourceApiAddress')}</FieldLabel>
                      <Input id="gm-endpoint" className="h-11 text-[15px]" value={modelDraft.endpoint} onChange={(e) => setModelDraft({ ...modelDraft, endpoint: e.target.value })} placeholder={t('groupResourceEndpointPlaceholder')} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gm-api-key">{t('apiKey')}</FieldLabel>
                      <Input id="gm-api-key" type="password" autoComplete="new-password" className="h-11 text-[15px]" value={modelDraft.apiKey} onChange={(e) => setModelDraft({ ...modelDraft, apiKey: e.target.value })} placeholder={t('apiKey')} />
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
                        <span className="block text-[14px] font-medium text-foreground">{t('groupResourceEnableSharedModel')}</span>
                        <span className="block text-[12px] leading-relaxed text-muted-foreground">{t('groupResourceEnableSharedModelHint')}</span>
                      </span>
                    </label>
                  </>
                ) : (
                  <div
                    className={`relative space-y-5 rounded-xl border border-dashed p-1.5 ${skillDropActive ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent'}`}
                    onDragEnter={(event) => { if (Array.from(event.dataTransfer.types).includes('Files')) setSkillDropActive(true); }}
                    onDragOver={(event) => { if (Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); setSkillDropActive(true); } }}
                    onDragLeave={() => setSkillDropActive(false)}
                    onDrop={(event) => void importDroppedSkill(event)}
                  >
                    {skillDropActive && (
                      <div className="pointer-events-none absolute inset-1 z-10 flex items-center justify-center rounded-lg bg-background/85 text-[13px] font-medium text-primary">
                        {t('skillDropHint')}
                      </div>
                    )}
                    <Field>
                      <FieldLabel htmlFor="gs-name">{t('groupResourceSkillName')}</FieldLabel>
                      <Input id="gs-name" className="h-11 text-[15px]" value={skillDraft.name} onChange={(e) => setSkillDraft({ ...skillDraft, name: e.target.value })} placeholder={t('groupResourceSkillNamePlaceholder')} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gs-desc">{t('groupResourceSkillDescription')}</FieldLabel>
                      <Input id="gs-desc" className="h-11 text-[15px]" value={skillDraft.description} onChange={(e) => setSkillDraft({ ...skillDraft, description: e.target.value })} placeholder={t('groupResourceSkillDescriptionPlaceholder')} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="gs-content">{t('groupResourceSkillContent')}</FieldLabel>
                      <Textarea id="gs-content" className="min-h-44 text-[14px]" value={skillDraft.content} onChange={(e) => setSkillDraft({ ...skillDraft, content: e.target.value })} placeholder={t('groupResourceSkillContentPlaceholder')} />
                    </Field>
                    {skillImportError && <p className="m-0 text-[12px] text-destructive">{t('skillImportError')}</p>}
                  </div>
                )}

                {members.length > 0 && (
                  <FieldSet>
                    <div className="flex items-center justify-between">
                      <FieldLegend variant="label" className="mb-0">{t('groupResourceVisibleMembers')}</FieldLegend>
                      {selectedScope.length > 0 && (
                        <Button type="button" variant="link" size="sm" onClick={() => setSelectedScope([])}>{t('groupResourceRestoreAllMembers')}</Button>
                      )}
                    </div>
                    <p className="text-[13px] text-muted-foreground">{t('groupResourceAllMembersHint')}</p>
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
              <Button type="button" variant="outline" size="lg" onClick={() => setEditorOpen(false)}>{t('groupResourceCancel')}</Button>
              <Button
                type="submit"
                size="lg"
                disabled={saving || (kind === 'model'
                  ? !(modelDraft.name.trim() && modelDraft.provider.trim() && modelDraft.model.trim())
                  : !(skillDraft.name.trim() && skillDraft.content.trim()))}
              >
                {saving && <Spinner data-icon="inline-start" />}
                {t('groupResourceSaveAndSync')}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>
    </section>
  );
}
