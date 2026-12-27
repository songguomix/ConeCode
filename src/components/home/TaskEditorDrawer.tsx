import { useEffect, useState } from 'react';
import { Check, CheckCircle2, ChevronDown, Code2, MessageSquare, Package, Play, RotateCcw, Send, ShieldCheck, Sparkles, UserPlus } from 'lucide-react';
import { Combobox } from '@base-ui/react/combobox';
import {
  STATUS_LABEL,
  type CloudWorkspace, type EnterpriseTask, type TaskPriority, type TaskStatus, type TaskWorkflowSettings,
} from './enterpriseStore';
import {
  buildTaskExecutionPrompt,
  buildTaskFolderPath,
  buildTaskSkillDraft,
  describeTaskWorkflowFlow,
  optimizeTaskPromptDraft,
  type TaskSkillDraft,
} from './taskAutoRun';
import { MemberAvatar } from './groupUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useLanguageStore, useModelStore } from '../../stores';
import { useTaskPromptStore, type TaskPromptGenerationProgress } from '../../stores/taskPrompt.store';

export interface TaskEditorValues {
  title: string;
  prompt: string;
  note: string;
  assignee: string;
  assigneeId?: string;
  functionName: string;
  priority: TaskPriority;
  status: TaskStatus;
  workspaceId?: string;
  /** Local project directory used as the task's working context. */
  contextPath?: string;
}

export interface WorkContextOption {
  path: string;
  name: string;
}

interface TaskEditorDrawerProps {
  open: boolean;
  task: EnterpriseTask | null;
  initialStatus: TaskStatus;
  defaultWorkspaceId?: string;
  groups: CloudWorkspace[];
  localWorkspace?: { id: string; name: string } | null;
  assignees: string[];
  functionSuggestions: string[];
  selfName: string;
  workflow: TaskWorkflowSettings;
  rootPath: string | null;
  workContexts?: WorkContextOption[];
  onCreateWorkContext?: () => Promise<WorkContextOption | null>;
  remoteConnected: boolean;
  remoteMembers: Array<{ id: string; name: string; email?: string }>;
  noteDraft: string;
  onNoteDraftChange: (value: string) => void;
  onClose: () => void;
  onSubmit: (values: TaskEditorValues, taskId: string | null) => void;
  canReview?: boolean;
  canEditContent?: boolean;
  onSubmitReview?: (taskId: string) => void;
  onReviewDecision?: (taskId: string, approved: boolean, note: string) => void;
  onAddNote: (taskId: string) => void;
  /** 当前用户是否为该任务所在团队的管理员（可分派到已完成、免审核）。 */
  canSkipReview?: boolean;
  onAssign?: (taskId: string, assigneeId: string, prompt: string, status?: TaskStatus) => Promise<void>;
  onClaim?: (taskId: string) => Promise<void>;
  /** Publish the current total task prompt as a Skill shared with the active group. */
  onPublishAsSkill?: (draft: TaskSkillDraft, workspaceId?: string) => Promise<void>;
  canPublishAsSkill?: boolean;
  onExecute: (task: EnterpriseTask) => void;
}

const STATUS_OPTIONS = (['todo', 'doing', 'review', 'done'] as TaskStatus[]).map((value) => ({ value, label: STATUS_LABEL[value] }));
const PRIORITY_OPTIONS: Array<{ value: TaskPriority; label: string }> = [
  { value: '高', label: '高优先级' },
  { value: '中', label: '中优先级' },
  { value: '低', label: '低优先级' },
];

export default function TaskEditorDrawer(props: TaskEditorDrawerProps) {
  const { open, task, initialStatus } = props;
  const locale = useLanguageStore((state) => state.locale);
  const selectedModel = useModelStore((state) => state.getSelectedModel());
  const taskPromptGenerating = useTaskPromptStore((state) => state.generating);
  const taskPromptProgress = useTaskPromptStore((state) => state.progress);
  const generateTaskPrompt = useTaskPromptStore((state) => state.generate);
  const cancelTaskPrompt = useTaskPromptStore((state) => state.cancel);
  const [title, setTitle] = useState(task?.title || '');
  const [prompt, setPrompt] = useState(task?.prompt || '');
  const [note, setNote] = useState(task?.note || '');
  const [assignee, setAssignee] = useState(task?.assignee || props.selfName);
  const [functionName, setFunctionName] = useState(task?.functionName || '产品研发');
  const [functionSelectedValue, setFunctionSelectedValue] = useState(task?.functionName || '产品研发');
  const [functionInputValue, setFunctionInputValue] = useState(task?.functionName || '产品研发');
  const [functionMenuOpen, setFunctionMenuOpen] = useState(false);
  const [priority, setPriority] = useState<TaskPriority>(task?.priority || '中');
  const [status, setStatus] = useState<TaskStatus>(task?.status || initialStatus);
  const [workspaceId, setWorkspaceId] = useState(task?.workspaceId || props.defaultWorkspaceId || '');
  const [contextPath, setContextPath] = useState(task?.contextPath || props.rootPath || props.workContexts?.[0]?.path || '');
  const [remoteAssigneeId, setRemoteAssigneeId] = useState(task?.assigneeId || '');
  const [assignPrompt, setAssignPrompt] = useState(task?.assignmentPrompt || task?.prompt || '');
  const [assignStatus, setAssignStatus] = useState<'keep' | TaskStatus>('keep');
  const [assigning, setAssigning] = useState(false);
  const [promptHint, setPromptHint] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [reviewNoteDraft, setReviewNoteDraft] = useState(task?.reviewNote || '');
  const [publishingSkill, setPublishingSkill] = useState(false);
  const [skillPublishHint, setSkillPublishHint] = useState('');
  const canReview = props.canReview !== false;
  const canApprove = canReview || !!props.canSkipReview;
  const formLocked = !!task && props.canEditContent === false;

  // The drawer stays mounted while the selected task changes. Keep the local
  // form state tied to the open task so switching between cards never carries
  // values from the previously edited task into the next one. Reset on each
  // open as well, which makes reopening the same task reflect saved data.
  const taskKey = task?.id || 'new';
  useEffect(() => {
    if (!open) return;
    setTitle(task?.title || '');
    setPrompt(task?.prompt || '');
    setNote(task?.note || '');
    setAssignee(task?.assignee || props.selfName);
    setFunctionName(task?.functionName || '产品研发');
    setFunctionSelectedValue(task?.functionName || '产品研发');
    setFunctionInputValue(task?.functionName || '产品研发');
    setFunctionMenuOpen(false);
    setPriority(task?.priority || '中');
    setStatus(task?.status || initialStatus);
    setWorkspaceId(task?.workspaceId || props.defaultWorkspaceId || '');
    setContextPath(task?.contextPath || props.rootPath || props.workContexts?.[0]?.path || '');
    setRemoteAssigneeId(task?.assigneeId || '');
    setAssignPrompt(task?.assignmentPrompt || task?.prompt || '');
    setAssignStatus('keep');
    setAssigning(false);
    setPromptHint('');
    setPreviewOpen(false);
    setReviewNoteDraft(task?.reviewNote || '');
    setPublishingSkill(false);
    setSkillPublishHint('');
  }, [open, taskKey, initialStatus, props.defaultWorkspaceId, props.selfName, props.rootPath]);

  useEffect(() => {
    if (!open) cancelTaskPrompt();
  }, [open, cancelTaskPrompt]);

  useEffect(() => () => cancelTaskPrompt(), [cancelTaskPrompt]);

  const handleAiPromptOptimization = async () => {
    if (formLocked || !prompt.trim()) {
      setPromptHint('请先填写需求，再开始 AI 梳理');
      return;
    }
    if (!selectedModel) {
      setPromptHint('请先选择一个模型');
      return;
    }
    setPromptHint('');
    const generated = await generateTaskPrompt(
      { title, prompt, note, functionName },
      selectedModel.providerId,
      selectedModel.id,
      locale,
    );
    if (generated) {
      setPrompt(generated.prompt);
      setPromptHint('已读取项目并整理为可直接发送给 AI 的纯文本提示词');
    }
  };

  const selectedContextPath = contextPath || props.rootPath || '';
  const previewFolder = props.workflow.createFolder && selectedContextPath
    ? buildTaskFolderPath(selectedContextPath, { id: task?.id || 'preview-task-001', title: title.trim() || '新任务' }, props.workflow)
    : null;
  const previewPrompt = buildTaskExecutionPrompt(
    {
      id: task?.id || 'preview-task-001',
      title: title.trim() || '新任务标题',
      prompt: prompt.trim() || '（在此填写你的需求描述，或点击「优化提示词」自动整理结构）',
      note,
      assignee: assignee.trim() || props.selfName,
      functionName: functionName.trim() || '产品研发',
      priority,
      status,
      updatedAt: 0,
    },
    { rootPath: selectedContextPath || null, folderPath: previewFolder, workflow: props.workflow, pullSummary: props.workflow.autoPull ? '将自动拉取团队看板与 Git 最新代码' : '已关闭执行前自动拉取' },
  );

  const assigneeOptions = [...new Set([props.selfName, ...props.assignees, assignee])].filter(Boolean).map((name) => ({ value: name, label: name }));
  const workspaceOptions = [
    ...(props.localWorkspace ? [{ value: props.localWorkspace.id, label: `本机工作区 · ${props.localWorkspace.name}` }] : []),
    ...props.groups.map((group) => ({ value: group.id, label: group.name })),
    { value: '', label: '全部组织看板' },
  ];
  const contextOptions = (() => {
    const base = props.workContexts || (props.rootPath ? [{ path: props.rootPath, name: props.rootPath.split(/[\\/]/).filter(Boolean).pop() || props.rootPath }] : []);
    if (!task?.contextPath || base.some((option) => option.path === task.contextPath)) return base;
    return [...base, { path: task.contextPath, name: `${task.contextPath.split(/[\\/]/).filter(Boolean).pop() || task.contextPath}（已保存）` }];
  })();
  const functionOptions = [...new Set([
    '产品研发', '前端工程', '平台工程', '代码质量', '产品设计',
    ...props.functionSuggestions, functionName,
  ].filter(Boolean))];
  const functionQuery = functionInputValue.trim().toLocaleLowerCase();
  const filteredFunctionOptions = functionQuery && functionInputValue !== functionSelectedValue
    ? functionOptions.filter((name) => name.toLocaleLowerCase().includes(functionQuery))
    : functionOptions;

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) props.onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-[580px]">
        <SheetHeader className="pr-16">
          <div className="flex flex-wrap items-center gap-3">
            <SheetTitle>{task ? '任务详情' : '新建任务'}</SheetTitle>
            {task && (
              <Button type="button" variant="outline" size="sm" onClick={() => { props.onExecute(task); props.onClose(); }}>
                <Play data-icon="inline-start" />
                交给 AI 执行
              </Button>
            )}
          </div>
        </SheetHeader>

        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (formLocked || !title.trim() || !prompt.trim()) return;
            props.onSubmit(
              {
                title: title.trim(), prompt: prompt.trim(), note: note.trim(),
                assignee: assignee.trim() || props.selfName, functionName: functionName.trim() || '产品研发',
                priority, status, ...(workspaceId ? { workspaceId } : {}), ...(contextPath ? { contextPath } : {}),
              },
              task?.id || null,
            );
          }}
        >
          <div className="flex-1 overflow-y-auto px-6 py-6">
            <FieldGroup>
              {task && (
                <section aria-label="任务审核" className={`space-y-3 rounded-xl border p-4 ${task.status === 'review' ? 'border-[var(--warning)]/40 bg-[var(--warning-bg)]/30' : 'border-border bg-muted/30'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="m-0 flex items-center gap-1.5 text-[14px] font-semibold text-foreground">
                      <ShieldCheck className="size-4" />
                      任务审核
                    </h3>
                    <span className="text-[12px] text-muted-foreground">
                      {task.status === 'review' ? '待群主和管理员审核' : task.status === 'done' ? '已完成审核' : task.reviewNote ? '审核已退回，修改后可重新提交' : '提交后由群主和管理员审核'}
                    </span>
                  </div>

                  {(task.reviewedAt || task.reviewedBy || task.reviewNote) && task.status !== 'review' && (
                    <div className={`rounded-lg px-3 py-2 text-[12px] leading-relaxed ${task.status !== 'done' && task.reviewNote ? 'bg-[var(--warning-bg)] text-[var(--warning)]' : 'bg-card text-muted-foreground'}`}>
                      {task.reviewedBy && <span>审核人：{task.reviewedBy}{task.reviewedAt ? ` · ${new Date(task.reviewedAt).toLocaleString()}` : ''}</span>}
                      {task.reviewNote && <p className="m-0 mt-1 whitespace-pre-wrap text-foreground">审核意见：{task.reviewNote}</p>}
                    </div>
                  )}

                  {task.status === 'review' ? (
                    canReview ? (
                      <div className="space-y-3">
                        <Field>
                          <FieldLabel htmlFor="td-review-note">审核意见</FieldLabel>
                          <Textarea id="td-review-note" className="min-h-20 bg-card text-[14px]" rows={2} value={reviewNoteDraft} onChange={(e) => setReviewNoteDraft(e.target.value)} placeholder="审核通过可留空；选择退回修改时请写明原因与修改要求" maxLength={2000} />
                        </Field>
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" onClick={() => props.onReviewDecision?.(task.id, true, reviewNoteDraft)}>
                            <CheckCircle2 data-icon="inline-start" />
                            审核通过
                          </Button>
                          <Button type="button" variant="outline" size="sm" disabled={!reviewNoteDraft.trim()} onClick={() => props.onReviewDecision?.(task.id, false, reviewNoteDraft)}>
                            <RotateCcw data-icon="inline-start" />
                            退回修改
                          </Button>
                        </div>
                        <p className="m-0 text-[12px] text-muted-foreground">退回后任务回到「进行中」并通知负责人，修改完成后可重新提交审核。</p>
                      </div>
                    ) : (
                      <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">已提交审核，请等待群主和管理员审核。审核期间任务已锁定，仅可查看。</p>
                    )
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="m-0 text-[12px] text-muted-foreground">
                        {task.status === 'done'
                          ? (canReview ? '审核已通过。你可以二次编辑下方任务信息（含负责人）后保存。' : '审核已通过。仅群主和管理员可二次编辑。')
                          : (canReview ? '完成后可提交审核留痕，群主和管理员也可直接二次编辑或改派负责人。' : '完成后点击提交审核，群主和管理员审核通过后任务才会标记为已完成。')}
                      </p>
                      {(task.status === 'todo' || task.status === 'doing') && props.onSubmitReview && (
                        <Button type="button" size="sm" variant={canReview ? 'outline' : 'default'} onClick={() => props.onSubmitReview!(task.id)}>
                          <Send data-icon="inline-start" />
                          提交审核
                        </Button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {formLocked && (
                <div role="note" className="rounded-lg bg-muted px-3 py-2 text-[12px] text-muted-foreground">
                  当前任务{task?.status === 'review' ? '正在审核中' : '已审核完成'}，普通成员仅可查看{task?.status === 'review' ? '（下方「追加协作备注」仍可使用）' : ''}。
                </div>
              )}

              <Field>
                <FieldLabel htmlFor="td-title">任务标题</FieldLabel>
                <Input id="td-title" className="h-11 text-[15px]" disabled={formLocked} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="一句话说清楚要交付什么" required />
              </Field>

              <Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldLabel htmlFor="td-prompt">执行提示词</FieldLabel>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={formLocked}
                      onClick={() => {
                        setPrompt((current) => optimizeTaskPromptDraft({ title, prompt: current, functionName }));
                        setPromptHint('已整理为「任务目标 / 交付物与落点 / 实现要求 / 验收标准」结构，原文已保留');
                      }}
                    >
                      <Sparkles data-icon="inline-start" />
                      快速整理
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      disabled={formLocked || !prompt.trim() || taskPromptGenerating || !selectedModel}
                      onClick={() => { void handleAiPromptOptimization(); }}
                      title={selectedModel ? '先读取当前项目，再让 AI 梳理需求与验收标准' : '请先选择一个模型'}
                    >
                      {taskPromptGenerating ? <Spinner data-icon="inline-start" /> : <Sparkles data-icon="inline-start" />}
                      {taskPromptGenerating ? '梳理中…' : 'AI 梳理需求'}
                    </Button>
                    {props.onPublishAsSkill && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        disabled={formLocked || !props.canPublishAsSkill || !title.trim() || !prompt.trim() || publishingSkill}
                        title={props.canPublishAsSkill ? '把总任务提示词发布为当前群的共享 Skill' : '请先选择一个可管理的组织群'}
                        onClick={async () => {
                          setPublishingSkill(true);
                          setSkillPublishHint('');
                          try {
                            await props.onPublishAsSkill!(buildTaskSkillDraft({
                              title,
                              prompt,
                              note,
                              functionName,
                              priority,
                            }), workspaceId || task?.workspaceId);
                            setSkillPublishHint('已生成并发布到当前群的共享 Skill');
                          } catch {
                            setSkillPublishHint('Skill 发布失败，请检查群权限后重试');
                          } finally {
                            setPublishingSkill(false);
                          }
                        }}
                      >
                        <Package data-icon="inline-start" />
                        {publishingSkill ? '发布中…' : '生成共享 Skill'}
                      </Button>
                    )}
                  </div>
                </div>
                <Textarea id="td-prompt" className="min-h-32 text-[15px]" rows={5} disabled={formLocked} value={prompt} onChange={(e) => { setPrompt(e.target.value); setPromptHint(''); }} placeholder="写下目标、约束和验收标准，或点右上角「优化提示词」生成结构" required />
                <FieldDescription className="text-[12px] leading-relaxed">
                  执行流程：{describeTaskWorkflowFlow(props.workflow)}
                  {props.workflow.autoCommit ? '（AI 执行时不会自行 git commit/push，由应用统一提交）' : ''}
                </FieldDescription>
                {promptHint && <p className="text-[12px] text-[var(--accent)]">{promptHint}</p>}
                {skillPublishHint && <p className="text-[12px] text-[var(--accent)]">{skillPublishHint}</p>}
                {taskPromptProgress && (taskPromptGenerating || taskPromptProgress.stage === 'done' || taskPromptProgress.stage === 'error') && (
                  <TaskPromptProgressView progress={taskPromptProgress} />
                )}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <Button type="button" variant="ghost" size="xs" onClick={() => setPreviewOpen((open) => !open)} aria-expanded={previewOpen}>
                    <Code2 data-icon="inline-start" />
                    {previewOpen ? '收起完整执行提示词' : '预览实际发送给 AI 的完整提示词'}
                  </Button>
                </div>
                {previewOpen && (
                  <pre aria-label="完整执行提示词预览" className="m-0 max-h-64 overflow-y-auto rounded-xl border border-border bg-muted/50 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
                    {previewPrompt}
                  </pre>
                )}
              </Field>

              <Field>
                <FieldLabel>状态</FieldLabel>
                <ToggleGroup
                  value={[status]}
                  onValueChange={(next) => { if (next[0]) setStatus(next[0] as TaskStatus); }}
                  spacing={0}
                  className="grid w-full grid-cols-4"
                >
                  {STATUS_OPTIONS.map((option) => (
                    <ToggleGroupItem key={option.value} value={option.value} disabled={formLocked || (option.value === 'done' && !canApprove)} className="w-full text-[14px]">{option.label}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>

              <Field>
                <FieldLabel>优先级</FieldLabel>
                <ToggleGroup
                  value={[priority]}
                  onValueChange={(next) => { if (next[0]) setPriority(next[0] as TaskPriority); }}
                  spacing={0}
                  className="grid w-full grid-cols-3"
                >
                  {PRIORITY_OPTIONS.map((option) => (
                    <ToggleGroupItem key={option.value} value={option.value} disabled={formLocked} className="w-full text-[14px]">{option.label}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <Field>
                  <FieldLabel>负责人</FieldLabel>
                  <Select items={assigneeOptions} value={assignee} disabled={formLocked} onValueChange={(value) => { if (typeof value === 'string' && value) setAssignee(value); }}>
                    <SelectTrigger className="w-full" aria-label="负责人选择"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {assigneeOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="td-fn">功能 / 领域</FieldLabel>
                  <Combobox.Root
                    items={functionOptions}
                    filteredItems={filteredFunctionOptions}
                    value={functionSelectedValue || null}
                    inputValue={functionInputValue}
                    open={functionMenuOpen}
                    disabled={formLocked}
                    onOpenChange={setFunctionMenuOpen}
                    onInputValueChange={(value) => {
                      setFunctionInputValue(value);
                      setFunctionName(value);
                    }}
                    onValueChange={(value) => {
                      if (typeof value === 'string') {
                        setFunctionSelectedValue(value);
                        setFunctionInputValue(value);
                        setFunctionName(value);
                      }
                    }}
                    autoHighlight
                  >
                    <div className="relative">
                      <Combobox.Input
                        id="td-fn"
                        className="h-10 w-full min-w-0 rounded-[10px] border border-input bg-background px-3 pr-10 text-[14px] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label="功能 / 领域"
                        placeholder="选择或输入功能 / 领域"
                        onFocus={() => setFunctionMenuOpen(true)}
                      />
                      <Combobox.Trigger
                        tabIndex={-1}
                        aria-label="展开功能 / 领域选项"
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-[10px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                      >
                        <ChevronDown className="size-4" />
                      </Combobox.Trigger>
                    </div>
                    <Combobox.Portal>
                      <Combobox.Positioner side="bottom" sideOffset={4} className="isolate z-[60] w-[var(--anchor-width)]">
                        <Combobox.Popup className="max-h-56 overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl outline-none">
                          <Combobox.List>
                            {(name: string) => (
                              <Combobox.Item
                                key={name}
                                value={name}
                                className="relative flex w-full cursor-default select-none items-center rounded-lg py-2 pr-8 pl-2.5 text-[14px] outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50"
                              >
                                <span className="truncate">{name}</span>
                                <Combobox.ItemIndicator className="pointer-events-none absolute right-2.5 flex size-4 items-center justify-center">
                                  <Check className="size-4" />
                                </Combobox.ItemIndicator>
                              </Combobox.Item>
                            )}
                          </Combobox.List>
                          <Combobox.Empty className="px-2.5 py-2 text-[13px] text-muted-foreground">没有匹配的功能 / 领域</Combobox.Empty>
                        </Combobox.Popup>
                      </Combobox.Positioner>
                    </Combobox.Portal>
                  </Combobox.Root>
                </Field>
              </div>

              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel>工作上下文</FieldLabel>
                  {props.onCreateWorkContext && !formLocked && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={async () => {
                        const created = await props.onCreateWorkContext?.();
                        if (created) setContextPath(created.path);
                      }}
                    >
                      新建上下文
                    </Button>
                  )}
                </div>
                <Select
                  items={contextOptions.map((option) => ({ value: option.path, label: option.name }))}
                  value={contextPath}
                  disabled={formLocked || !contextOptions.length}
                  onValueChange={(value) => { if (typeof value === 'string') setContextPath(value); }}
                >
                  <SelectTrigger className="w-full" aria-label="工作上下文选择"><SelectValue placeholder="选择任务执行的工作上下文" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {contextOptions.map((option) => <SelectItem key={option.path} value={option.path}>{option.name} · {option.path}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription className="text-[12px]">任务执行、任务文件夹和 Git 操作都会使用这里选择的项目目录。</FieldDescription>
              </Field>

              <Field>
                <FieldLabel>所属看板</FieldLabel>
                <Select items={workspaceOptions} value={workspaceId} disabled={formLocked} onValueChange={(value) => { if (typeof value === 'string') setWorkspaceId(value); }}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {workspaceOptions.map((option) => <SelectItem key={option.value || '__all__'} value={option.value}>{option.label}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="td-note">任务备注</FieldLabel>
                <Textarea id="td-note" className="min-h-20 text-[14px]" rows={2} disabled={formLocked} value={note} onChange={(e) => setNote(e.target.value)} placeholder="补充背景、风险或进度摘要（可选）" />
              </Field>

              {task && (task.notes?.length || 0) > 0 && (
                <>
                  <Separator />
                  <section className="space-y-3" aria-label="协作记录">
                    <h3 className="text-[15px] font-semibold text-foreground">协作记录</h3>
                    {task.notes!.map((item) => (
                      <div key={item.id} className="flex items-start gap-3 rounded-xl bg-muted/60 p-3.5">
                        <MemberAvatar name={item.authorName || props.selfName} size={30} />
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-foreground">{item.body}</p>
                          <p className="mt-1 text-[13px] text-muted-foreground">{item.authorName || props.selfName}</p>
                        </div>
                      </div>
                    ))}
                  </section>
                </>
              )}

              {task && (
                <Field>
                  <FieldLabel htmlFor="td-thread-note">追加协作备注</FieldLabel>
                  <Textarea id="td-thread-note" className="min-h-20 text-[14px]" rows={2} value={props.noteDraft} onChange={(e) => props.onNoteDraftChange(e.target.value)} placeholder="记录进展或审核意见" />
                  <div>
                    <Button type="button" variant="outline" size="sm" disabled={!props.noteDraft.trim()} onClick={() => props.onAddNote(task.id)}>
                      <MessageSquare data-icon="inline-start" />
                      发布备注
                    </Button>
                  </div>
                </Field>
              )}

              {task && props.remoteConnected && props.onAssign && !formLocked && (
                <>
                  <Separator />
                  <section className="space-y-4" aria-label="指派给群成员">
                    <div>
                      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
                        <UserPlus className="size-4" />
                        指派给群成员
                      </h3>
                      <FieldDescription className="mt-1 text-[12px]">
                        可指派给其他成员或自己（我）；也可直接分配到「待审核」，群主和管理员可免审核直接完成。
                      </FieldDescription>
                    </div>
                    <Field>
                      <FieldLabel>指派对象</FieldLabel>
                      <Select
                        items={props.remoteMembers.map((member) => ({
                          value: member.id,
                          label: member.name === props.selfName ? `${member.name}（我）` : member.name,
                        }))}
                        value={remoteAssigneeId}
                        onValueChange={(value) => { if (typeof value === 'string') setRemoteAssigneeId(value); }}
                      >
                        <SelectTrigger className="w-full" aria-label="被指派成员"><SelectValue placeholder="选择要指派给哪位群成员（或自己）" /></SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {props.remoteMembers.map((member) => (
                              <SelectItem key={member.id} value={member.id}>
                                {member.name === props.selfName ? `${member.name}（我）` : member.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel>分配后状态</FieldLabel>
                      <Select
                        items={[
                          { value: 'keep', label: `保持当前状态（${STATUS_LABEL[task.status]}）` },
                          { value: 'todo', label: '待开始' },
                          { value: 'doing', label: '进行中' },
                          { value: 'review', label: '待审核（分配到审核）' },
                          ...(props.canSkipReview ? [{ value: 'done', label: '已完成（免审核直接完成）' }] : []),
                        ]}
                        value={assignStatus}
                        onValueChange={(value) => { if (typeof value === 'string') setAssignStatus(value as 'keep' | TaskStatus); }}
                      >
                        <SelectTrigger className="w-full" aria-label="分配后状态"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="keep">保持当前状态（{STATUS_LABEL[task.status]}）</SelectItem>
                            <SelectItem value="todo">待开始</SelectItem>
                            <SelectItem value="doing">进行中</SelectItem>
                            <SelectItem value="review">待审核（分配到审核）</SelectItem>
                            {props.canSkipReview && <SelectItem value="done">已完成（免审核直接完成）</SelectItem>}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                    <Textarea rows={2} className="text-[14px]" value={assignPrompt} onChange={(e) => setAssignPrompt(e.target.value)} placeholder="给成员的专属执行提示词" aria-label="指派提示词" />
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="lg"
                        disabled={!remoteAssigneeId.trim() || assigning}
                        onClick={async () => {
                          setAssigning(true);
                          try { await props.onAssign!(task.id, remoteAssigneeId.trim(), (assignPrompt.trim() || task.prompt).trim(), assignStatus === 'keep' ? undefined : assignStatus); } finally { setAssigning(false); }
                        }}
                      >
                        {assigning && <Spinner data-icon="inline-start" />}
                        指派
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="lg"
                        disabled={!remoteAssigneeId.trim() || assigning}
                        onClick={async () => {
                          setAssigning(true);
                          try { await props.onAssign!(task.id, remoteAssigneeId.trim(), (assignPrompt.trim() || task.prompt).trim(), 'review'); } finally { setAssigning(false); }
                        }}
                      >
                        直接派到待审核
                      </Button>
                      {props.onClaim && (
                        <Button type="button" variant="ghost" size="lg" onClick={() => void props.onClaim!(task.id)}>
                          领取这项任务
                        </Button>
                      )}
                    </div>
                  </section>
                </>
              )}
            </FieldGroup>
          </div>

          <SheetFooter>
            <Button type="button" variant="outline" size="lg" onClick={props.onClose}>{formLocked ? '关闭' : '取消'}</Button>
            {!formLocked && (
              <Button type="submit" size="lg" disabled={!title.trim() || !prompt.trim()}>
                {task ? (task.status === 'done' || task.status === 'review' ? '保存二次编辑' : '保存任务') : '提交任务'}
              </Button>
            )}
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function TaskPromptProgressView({ progress }: { progress: TaskPromptGenerationProgress }) {
  return (
    <div className="rounded-lg border border-[var(--accent-border)]/70 bg-[var(--accent-bg)]/30 px-3 py-2" role="status">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="truncate">{progress.detail}</span>
        <span className="shrink-0 font-mono text-[10px]">{progress.percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent}
        aria-valuetext={`${progress.percent}%`}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300" style={{ width: `${progress.percent}%` }} />
      </div>
      {progress.stage !== 'done' && progress.stage !== 'error' && (
        <button type="button" className="mt-1.5 text-[10px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => useTaskPromptStore.getState().cancel()}>
          取消梳理
        </button>
      )}
    </div>
  );
}
