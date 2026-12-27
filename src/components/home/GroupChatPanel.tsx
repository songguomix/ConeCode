import { useRef, useState } from 'react';
import { AtSign, CheckSquare, Cpu, Megaphone, Package, Send, X } from 'lucide-react';
import type { CloudWorkspace, GroupMessage, GroupResourceRef, GroupSharedModel, GroupSharedSkill } from './enterpriseStore';
import { GroupAvatar, MemberAvatar } from './groupUi';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment';
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem,
  MessageScrollerProvider, MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { Message, MessageAvatar, MessageContent, MessageHeader } from '@/components/ui/message';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Marker, MarkerContent } from '@/components/ui/marker';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { cn } from 'cn';

interface GroupChatPanelProps {
  group: CloudWorkspace;
  messages: GroupMessage[];
  members: Array<{ id: string; name: string; email?: string }>;
  sharedModels: GroupSharedModel[];
  sharedSkills: GroupSharedSkill[];
  selfId: string;
  selfName: string;
  attachment: GroupResourceRef | null;
  onAttachmentChange: (ref: GroupResourceRef | null) => void;
  onSend: (input: { body: string; asTask: boolean; resourceRef?: GroupResourceRef }) => Promise<void> | void;
  onOpenTask: (taskId: string) => void;
  busy?: boolean;
}

type MenuKind = 'mention' | 'model' | 'skill';

export default function GroupChatPanel({
  group,
  messages,
  members,
  sharedModels,
  sharedSkills,
  selfId,
  selfName,
  attachment,
  onAttachmentChange,
  onSend,
  onOpenTask,
  busy = false,
}: GroupChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [asTask, setAsTask] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuKind | null>(null);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const submit = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await onSend({ body, asTask, ...(attachment ? { resourceRef: attachment } : {}) });
      setDraft('');
      setAsTask(false);
      onAttachmentChange(null);
      setOpenMenu(null);
      inputRef.current?.focus();
    } finally {
      setSending(false);
    }
  };

  const visibleMembers = members.length ? members : [{ id: selfId, name: selfName }];

  const toolButton = (kind: MenuKind, label: string, icon: React.ReactNode) => (
    <PopoverTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="default"
          className={cn(openMenu === kind ? 'bg-muted text-foreground' : 'text-muted-foreground')}
        />
      }
    >
      {icon}
      {label}
    </PopoverTrigger>
  );

  const optionButton = (key: string, content: React.ReactNode, onPick: () => void) => (
    <button
      key={key}
      type="button"
      onClick={() => { onPick(); setOpenMenu(null); window.setTimeout(() => inputRef.current?.focus(), 0); }}
      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium text-foreground outline-none transition-colors hover:bg-accent"
    >
      {content}
    </button>
  );

  return (
    <section className="flex h-full min-h-0 w-full flex-col bg-[var(--bg-0)]" aria-label={`${group.name} 群聊`}>
      {group.announcement?.trim() && (
        <div className="flex shrink-0 items-center gap-2.5 border-b border-border bg-card px-6 py-3 text-[14px] text-foreground" role="note">
          <Megaphone className="size-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="truncate">{group.announcement}</span>
        </div>
      )}

      <div className="min-h-0 flex-1">
        <MessageScrollerProvider autoScroll defaultScrollPosition="end">
          <MessageScroller>
            <MessageScrollerViewport>
              <MessageScrollerContent className="mx-auto w-full max-w-[960px] gap-6 px-6 py-6">
                {messages.length === 0 ? (
                  <div className="flex min-h-[320px] flex-1 items-center justify-center">
                    <Empty className="max-w-md">
                      <div className="mb-2"><GroupAvatar group={group} size={64} /></div>
                      <EmptyHeader>
                        <EmptyTitle className="text-[20px]">欢迎来到 {group.name}</EmptyTitle>
                        <EmptyDescription>发一条消息开始协作，也可以直接引用群共享模型或 Skill。</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                ) : messages.map((message, index) => {
                  if (message.kind === 'system') {
                    return (
                      <MessageScrollerItem key={message.id}>
                        <Marker variant="separator" className="justify-center text-center">
                          <MarkerContent className="!flex-none text-[13px] text-muted-foreground">{message.body}</MarkerContent>
                        </Marker>
                      </MessageScrollerItem>
                    );
                  }
                  const own = message.senderId === selfId || message.senderName === selfName;
                  return (
                    <MessageScrollerItem key={message.id}>
                      <Message align={own ? 'end' : 'start'}>
                        <MessageAvatar>
                          <MemberAvatar name={message.senderName || selfName} size={38} />
                        </MessageAvatar>
                        <MessageContent className={own ? 'items-end' : 'items-start'}>
                          {!own && <MessageHeader className="text-[13px] font-medium text-muted-foreground">{message.senderName}</MessageHeader>}
                          {message.resourceRef && (
                            <Attachment size="default" className="self-start">
                              <AttachmentMedia>
                                {message.resourceRef.kind === 'model' ? <Cpu /> : <Package />}
                              </AttachmentMedia>
                              <AttachmentContent>
                                <AttachmentTitle>{message.resourceRef.name}</AttachmentTitle>
                              </AttachmentContent>
                            </Attachment>
                          )}
                          <Bubble variant={own ? 'default' : 'secondary'} align={own ? 'end' : 'start'}>
                            <BubbleContent className={cn('whitespace-pre-wrap', message.kind === 'task' && 'border border-[var(--accent-border)]')}>
                              {message.body}
                            </BubbleContent>
                          </Bubble>
                          {message.kind === 'task' && message.taskId && (
                            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => onOpenTask(message.taskId!)}>
                              <CheckSquare data-icon="inline-start" />
                              查看关联任务
                            </Button>
                          )}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  );
                })}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton direction="end" title="滚动到最新消息" />
          </MessageScroller>
        </MessageScrollerProvider>
      </div>

      <div className="shrink-0 bg-[var(--bg-0)] px-5 pt-2 pb-5 sm:px-6">
        <div className="mx-auto w-full max-w-[960px]">
          <div className="rounded-2xl border border-border bg-card shadow-sm transition-shadow focus-within:ring-[3px] focus-within:ring-ring">
            {attachment && (
              <div className="flex items-center px-3 pt-3">
                <Attachment>
                  <AttachmentMedia>
                    {attachment.kind === 'model' ? <Cpu /> : <Package />}
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle>{attachment.name}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentActions>
                    <AttachmentAction aria-label="移除引用资源" onClick={() => onAttachmentChange(null)}><X /></AttachmentAction>
                  </AttachmentActions>
                </Attachment>
              </div>
            )}
            <Textarea
              ref={inputRef}
              rows={3}
              value={draft}
              disabled={busy || sending}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setOpenMenu(null);
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submit();
                }
              }}
              placeholder={`发消息给「${group.name}」…`}
              aria-label="群聊消息输入框"
              className="min-h-[92px] resize-none border-0 bg-transparent px-4 py-3 text-[15px] leading-relaxed shadow-none focus-visible:ring-0"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-3">
              <div className="flex flex-wrap items-center gap-1">
                <Popover open={openMenu === 'mention'} onOpenChange={(open) => setOpenMenu(open ? 'mention' : null)}>
                  {toolButton('mention', '成员', <AtSign className="size-4" />)}
                  <PopoverContent side="top" align="start" className="w-64">
                    <PopoverHeader className="pb-1"><PopoverTitle>提及成员</PopoverTitle></PopoverHeader>
                    <div className="max-h-64 overflow-y-auto">
                      {visibleMembers.map((member) => optionButton(member.id, (
                        <>
                          <MemberAvatar name={member.name} size={28} />
                          <span>{member.name}</span>
                        </>
                      ), () => setDraft((value) => `${value}@${member.name} `)))}
                    </div>
                  </PopoverContent>
                </Popover>

                <Popover open={openMenu === 'model'} onOpenChange={(open) => setOpenMenu(open ? 'model' : null)}>
                  {toolButton('model', '模型', <Cpu className="size-4" />)}
                  <PopoverContent side="top" align="start" className="w-80">
                    <PopoverHeader className="pb-1"><PopoverTitle>引用共享模型</PopoverTitle></PopoverHeader>
                    <div className="max-h-72 overflow-y-auto">
                      {sharedModels.length ? sharedModels.map((model) => optionButton(model.id, (
                        <>
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground"><Cpu className="size-4" /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{model.name}</span>
                            <span className="block truncate text-[13px] font-normal text-muted-foreground">{model.provider} · {model.model}</span>
                          </span>
                        </>
                      ), () => onAttachmentChange({ kind: 'model', id: model.id, name: model.name }))) : (
                        <p className="px-3 py-4 text-[14px] text-muted-foreground">本群还没有共享模型</p>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>

                <Popover open={openMenu === 'skill'} onOpenChange={(open) => setOpenMenu(open ? 'skill' : null)}>
                  {toolButton('skill', 'Skill', <Package className="size-4" />)}
                  <PopoverContent side="top" align="start" className="w-80">
                    <PopoverHeader className="pb-1"><PopoverTitle>引用共享 Skill</PopoverTitle></PopoverHeader>
                    <div className="max-h-72 overflow-y-auto">
                      {sharedSkills.length ? sharedSkills.map((skill) => optionButton(skill.id, (
                        <>
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground"><Package className="size-4" /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{skill.name}</span>
                            {skill.description && <span className="block truncate text-[13px] font-normal text-muted-foreground">{skill.description}</span>}
                          </span>
                        </>
                      ), () => onAttachmentChange({ kind: 'skill', id: skill.id, name: skill.name }))) : (
                        <p className="px-3 py-4 text-[14px] text-muted-foreground">本群还没有共享 Skill</p>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>

                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={asTask}
                  onClick={() => setAsTask((value) => !value)}
                  className={cn('text-muted-foreground', asTask && 'bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-soft)]')}
                >
                  <CheckSquare data-icon="inline-start" />
                  转为任务
                </Button>
              </div>

              <Button
                type="button"
                size="lg"
                disabled={!draft.trim() || sending}
                onClick={() => void submit()}
                className="rounded-xl"
              >
                {sending ? <Spinner data-icon="inline-start" /> : <Send data-icon="inline-start" />}
                {sending ? '发送中' : asTask ? '发布任务' : '发送'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
