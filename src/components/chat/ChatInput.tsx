import { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { FiSquare, FiPaperclip, FiX, FiFile, FiCornerDownLeft, FiPlus, FiTool, FiChevronRight, FiImage, FiSearch, FiPlay, FiLayers, FiTarget, FiCheck, FiUpload } from 'react-icons/fi';
import { useChatStore, useModelStore, useLanguageStore, useWorkspaceStore, useSettingsStore, useUIStore, useSkillsStore } from '../../stores';
import { useMemoryV2Store, isMemoryV2Active } from '../../stores/memoryV2.store';
import { useInstallGateStore, isHolding } from '../../stores/installGate.store';
import {
  parseSlashInput, resolveSlashPalette, findCommand,
  type SlashCommand,
} from '../../core/commands';
import type { AgentMode } from '../../core/agents/modePrompts';
import { conversationCommandMode, conversationCommandNeedsModel, runConversationCommand } from '../../core/conversationCommands';
import ModelSelector from '../model/ModelSelector';
import QueuedMessages from './QueuedMessages';
import ComposerAttachments from './ComposerAttachments';
import PreviewDraftBadge from './PreviewDraftBadge';
import { usePreviewStore } from '../../stores/preview.store';
import { formatPreviewReference } from '../../core/preview/annotate';
import { attachDroppedFiles } from '../../core/dropAttachments';
import { parseQuickCapture, captureMemory } from '../../core/memory/quickCapture';
import { resolveDisplayPath } from '../../core/workspace/roots';
import { useNextMessagePrediction } from './useNextMessagePrediction';

export function mentionTokenAt(value: string, caret: number): string | null {
  // A mention can consume at most 80 characters after @, plus its separator.
  const before = value.slice(Math.max(0, caret - 82), caret);
  const m = before.match(/(?:^|\s)@([^\s@]{0,80})$/);
  return m ? m[1] : null;
}

export function findMentionFiles(fileList: readonly string[], query: string): string[] {
  const needle = query.toLowerCase();
  if (!needle) return fileList.slice(0, 8);
  const matches: string[] = [];
  for (const file of fileList) {
    if (!file.toLowerCase().includes(needle)) continue;
    matches.push(file);
    if (matches.length === 8) break;
  }
  return matches;
}

interface ChatInputProps {
  centered?: boolean;
}

export default function ChatInput({ centered = false }: ChatInputProps) {
  const [input, setInput] = useState('');
  const sendMessage = useChatStore((s) => s.sendMessage);
  const enqueueMessage = useChatStore((s) => s.enqueueMessage);
  // Only THIS conversation's run turns the input into a stop button; other
  // conversations may be streaming concurrently.
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const messages = useChatStore((s) => s.messages);
  const isStreaming = useChatStore((s) => (activeConversationId ? !!s.streamingRuns[activeConversationId] : false));
  const stopGeneration = useChatStore((s) => s.stopGeneration);
  const isSavingEdit = useChatStore((s) => activeConversationId ? !!s.messageEdits[activeConversationId] : false);
  const continuableConvId = useChatStore((s) => s.continuableConvId);
  const continueGeneration = useChatStore((s) => s.continueGeneration);
  const pushNotice = useChatStore((s) => s.pushNotice);
  const installHolding = useInstallGateStore((s) => isHolding(s.jobs));
  const [plusOpen, setPlusOpen] = useState(false);
  /** Inline skill panel inside the + menu. */
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const [skillHighlight, setSkillHighlight] = useState(0);
  const skillSearchRef = useRef<HTMLInputElement>(null);
  const skillListRef = useRef<HTMLDivElement>(null);
  const agentMode = useChatStore((s) => s.agentMode);
  const setAgentMode = useChatStore((s) => s.setAgentMode);
  /** Skill armed from the + menu — its instructions lead the next message. */
  const [activeSkillId, setActiveSkillId] = useState<string | null>(null);
  const effectiveSkills = useSkillsStore((s) => s.effective);
  const skillBody = useSkillsStore((s) => s.body);
  const activeSkill = activeSkillId ? effectiveSkills.find((s) => s.id === activeSkillId) ?? null : null;
  const selectedModel = useModelStore((s) => s.getSelectedModel());
  const { t } = useLanguageStore();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const compositionEndAtRef = useRef(0);
  const {
    selectedFile, contextFiles, customCommands, rootPath, memoryFiles, fileList,
    addContextFile, addContextFileEntry, addPastedImage, removeContextFile, ensureFileList, reloadProjectConfig,
    allRoots,
  } = useWorkspaceStore(useShallow((s) => ({
    selectedFile: s.selectedFile, contextFiles: s.contextFiles, customCommands: s.customCommands,
    rootPath: s.rootPath, memoryFiles: s.memoryFiles, fileList: s.fileList,
    addContextFile: s.addContextFile, addContextFileEntry: s.addContextFileEntry, addPastedImage: s.addPastedImage, removeContextFile: s.removeContextFile,
    ensureFileList: s.ensureFileList, reloadProjectConfig: s.reloadProjectConfig, allRoots: s.allRoots,
  })));
  const autoIncludeFileContext = useSettingsStore((s) => s.autoIncludeFileContext);
  const sendWithEnter = useSettingsStore((s) => s.sendWithEnter);
  const predictionEnabled = useSettingsStore((s) => s.conversationPredictionEnabled);
  const { state: prediction, clear: clearPrediction } = useNextMessagePrediction({
    enabled: predictionEnabled,
    conversationId: activeConversationId,
    messages,
    isStreaming,
    draft: input,
    model: selectedModel,
  });
  const toggleModelSelector = useUIStore((s) => s.toggleModelSelector);
  const inputContent = useUIStore((s) => s.inputContent);
  const setInputContent = useUIStore((s) => s.setInputContent);


  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const mentionCaret = useRef(0);
  const pendingFileList = useRef<{ rootsKey: string; files: ReturnType<typeof useWorkspaceStore.getState>['files'] } | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const plusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!plusOpen) return;
    const close = (e: PointerEvent) => {
      if (!plusRef.current?.contains(e.target as Node)) {
        setPlusOpen(false);
        setSkillPickerOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [plusOpen]);

  useEffect(() => {
    if (!skillPickerOpen) return;
    const frame = requestAnimationFrame(() => skillSearchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [skillPickerOpen]);

  // Cap the upward-opening popover to the space actually above the + button so
  // expanded skill lists never push the menu top off-screen on short windows.
  useLayoutEffect(() => {
    if (!plusOpen) return;
    const update = () => {
      const el = plusRef.current;
      if (!el) return;
      el.style.setProperty('--plus-max-h', `${Math.max(180, Math.floor(el.getBoundingClientRect().top - 18))}px`);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [plusOpen]);

  const filteredSkills = useMemo(() => {
    const needle = skillQuery.trim().toLowerCase();
    if (!needle) return effectiveSkills;
    return effectiveSkills.filter((s) =>
      s.name.toLowerCase().includes(needle) || s.id.toLowerCase().includes(needle) || (s.description ?? '').toLowerCase().includes(needle));
  }, [effectiveSkills, skillQuery]);

  const closePlusMenu = () => {
    setPlusOpen(false);
    setSkillPickerOpen(false);
    setSkillQuery('');
  };

  const chooseSkill = (id: string) => {
    // Clicking the armed skill again disarms it.
    setActiveSkillId((current) => (current === id ? null : id));
    closePlusMenu();
    textareaRef.current?.focus();
  };

  const handleSkillSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const count = filteredSkills.length;
    if (!count || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'Enter') {
      chooseSkill(filteredSkills[Math.min(skillHighlight, count - 1)].id);
      return;
    }
    const next = e.key === 'ArrowDown'
      ? (skillHighlight + 1) % count
      : (skillHighlight - 1 + count) % count;
    setSkillHighlight(next);
    skillListRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  };

  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const fileDragDepthRef = useRef(0);
  useEffect(() => {
    // Without this, dropping a file slightly outside the card makes Electron
    // navigate the whole window to that local file.
    const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const preventDefault = (e: DragEvent) => { if (isFileDrag(e)) e.preventDefault(); };
    const resetDrag = () => { fileDragDepthRef.current = 0; setIsFileDragOver(false); };
    window.addEventListener('dragover', preventDefault);
    window.addEventListener('drop', preventDefault);
    window.addEventListener('blur', resetDrag);
    window.addEventListener('dragend', resetDrag);
    return () => {
      window.removeEventListener('dragover', preventDefault);
      window.removeEventListener('drop', preventDefault);
      window.removeEventListener('blur', resetDrag);
      window.removeEventListener('dragend', resetDrag);
    };
  }, []);

  // `/mode …` stays in the palette so modes are switched inside `/` instead of
  // a separate composer pill. Other commands still close on a space (args).
  const slashPalette = useMemo(() => resolveSlashPalette(input, customCommands, t), [input, customCommands, t]);
  const slashMatches = slashPalette?.kind === 'commands' ? slashPalette.matches : [];
  const modeMatches = slashPalette?.kind === 'mode' ? slashPalette.matches : [];
  const showSlash = !slashDismissed && slashMatches.length > 0;
  const showModeSlash = !slashDismissed && modeMatches.length > 0;

  const mentionMatches = useMemo<string[]>(() => {
    if (mentionQuery == null || !fileList) return [];
    return findMentionFiles(fileList, mentionQuery);
  }, [mentionQuery, fileList]);
  const showMention = !showSlash && !showModeSlash && mentionQuery != null && mentionMatches.length > 0;
  const draftPins = usePreviewStore((s) => s.draftPins);
  const draftElements = usePreviewStore((s) => s.draftElements);
  const clearDraftAnnotations = usePreviewStore((s) => s.clearDraftAnnotations);
  const hasSendableContent = !!input.trim() || contextFiles.some((file) => file.isImage && !!file.dataUrl) || draftPins.length + draftElements.length > 0;
  // The prediction rides inside the composer as ghost text once the draft is
  // empty; any keystroke clears it (handleChange → clearPrediction).
  const showPredictionGhost = prediction.status === 'ready' && input.length === 0;

  useEffect(() => { setSlashIndex(0); }, [input]);
  useEffect(() => { setMentionIndex(0); }, [mentionQuery]);

  useEffect(() => {
    if (mentionQuery == null || fileList != null) return;
    const { files } = useWorkspaceStore.getState();
    const rootsKey = allRoots().join('\0');
    if (pendingFileList.current?.rootsKey === rootsKey && pendingFileList.current.files === files) return;
    const request = { rootsKey, files };
    pendingFileList.current = request;
    void ensureFileList().catch(() => { /* A later edit can retry the lookup. */ }).finally(() => {
      if (pendingFileList.current === request) pendingFileList.current = null;
    });
  }, [mentionQuery, fileList, rootPath, allRoots, ensureFileList]);

  useEffect(() => {
    if (inputContent) {
      // Append, never overwrite: a pin or picked element lands after whatever
      // the user already typed.
      clearPrediction();
      setInput((prev) => (prev ? `${prev}\n${inputContent}` : inputContent));
      setInputContent('');
      textareaRef.current?.focus();
    }
  }, [inputContent, setInputContent, clearPrediction]);

  useEffect(() => {
    if (centered) {
      textareaRef.current?.focus();
    }
  }, [centered]);

  const refreshMention = (value: string, caretPos: number) => {
    mentionCaret.current = caretPos;
    const tok = mentionTokenAt(value, caretPos);
    setMentionQuery(tok);
  };

  const acceptMention = (rel: string) => {
    const value = input;
    const caret = mentionCaret.current;
    const before = value.slice(0, caret).replace(/(^|\s)@([^\s@]*)$/, (_m, pre) => `${pre}@${rel} `);
    const after = value.slice(caret);
    clearPrediction();
    setInput(before + after);
    setMentionQuery(null);
    // The completion may name a file in any open folder, so resolve it against
    // the whole set — pinning it to the primary root would attach a path that
    // does not exist.
    const absolute = resolveDisplayPath(rel, allRoots());
    if (absolute) addContextFile(absolute);
    textareaRef.current?.focus();
  };

  const runCommand = async (command: SlashCommand, args: string) => {
    if (isSavingEdit || installHolding) return;
    if (conversationCommandNeedsModel(command) && !selectedModel) {
      if (!useUIStore.getState().modelSelectorOpen) toggleModelSelector();
      return;
    }
    setInput('');
    setSlashDismissed(false);
    if ((command.name === 'mode' && !conversationCommandMode(args)) ||
        (command.name === 'goal' && !args.trim())) {
      setInput('/' + command.name + ' ');
      setSlashIndex(0);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    await runConversationCommand(command, args);
  };

  const runModeOption = (mode: AgentMode) => {
    if (isSavingEdit || installHolding) return;
    clearPrediction();
    setAgentMode(mode);
    setInput('');
    setSlashIndex(0);
    setSlashDismissed(false);
    setMentionQuery(null);
    textareaRef.current?.focus();
  };

  // Write a captured line to the chosen memory file, then reload the workspace
  // config so it reaches the very next turn rather than the next app launch.
  const commitCapture = async (text: string) => {
    const scope = rootPath ? 'project' : 'user';
    const info = await window.electronAPI.app.getSystemInfo().catch(() => null);
    const result = await captureMemory({
      text,
      scope,
      homeDir: (info as any)?.homedir || '',
      rootPath,
      existing: memoryFiles,
      readFile: (path) => window.electronAPI.fs.readFile(path),
      writeFile: (path, content) => window.electronAPI.fs.writeFile(path, content),
      createDir: (path) => window.electronAPI.fs.createDir(path),
    });
    if (result.ok) {
      await reloadProjectConfig();
      // Memory 2.0 should see an explicitly captured rule too. The file write
      // above remains the human-editable source of truth; this adds the
      // structured, searchable record without replacing it.
      if (isMemoryV2Active()) {
        await useMemoryV2Store.getState().saveMemory({
          content: text,
          type: 'constraint',
          layer: scope === 'project' ? 'project' : 'global',
          projectId: scope === 'project' ? undefined : null,
          tags: ['quick-capture', scope],
          importance: 0.8,
          status: 'confirmed',
          origin: 'user',
        });
      }
    }
    await pushNotice(
      `${result.ok ? '🧠' : '⚠️'} ${result.message}`,
      selectedModel?.providerId, selectedModel?.id,
    );
  };

  const handleSend = async () => {
    if (isSavingEdit || installHolding) return;
    clearPrediction();
    const text = input;
    // A pasted/attached image can carry a textless turn ("paste, hit send").
    if (!hasSendableContent) return;

    const slash = parseSlashInput(text.trim());
    if (slash) {
      const cmd = findCommand(slash.name, customCommands);
      if (cmd) { await runCommand(cmd, slash.args); return; }
    }

    const captured = parseQuickCapture(text.trim());
    if (captured) {
      setInput('');
      await commitCapture(captured);
      return;
    }

    if (!selectedModel) {
      if (!useUIStore.getState().modelSelectorOpen) toggleModelSelector();
      return;
    }
    // An armed skill leads the message with its full instructions (same shape
    // as the use_skill tool result, so the agent treats it identically), then
    // disarms — one skill, one message.
    const skill = activeSkill;
    // Preview pins & picked elements collapse into the small badge above the
    // input bar and travel as model-only reference data with this send.
    const hasPreviewDraft = draftPins.length > 0 || draftElements.length > 0;
    const previewContext = hasPreviewDraft ? formatPreviewReference(draftPins, draftElements, t('previewPickedElement')) : undefined;
    const baseText = text.trim() ? text : (hasPreviewDraft ? t('previewAnnotateDefaultPrompt') : text);
    let full = baseText;
    if (skill) {
      const body = skillBody(skill.id);
      if (body) full = `Skill "${skill.id}" — follow these instructions for this task:\n\n${body}\n\n${baseText}`;
      setActiveSkillId(null);
    }
    // Mid-run typing queues behind the live run (opencode-style) instead of
    // being swallowed: it becomes the next turn when this one ends.
    if (isStreaming && activeConversationId) {
      if (enqueueMessage(activeConversationId, full, selectedModel.providerId, selectedModel.id, 'composer', previewContext) === 'dropped') return;
      if (hasPreviewDraft) clearDraftAnnotations();
      setInput('');
      setMentionQuery(null);
      return;
    }
    setInput('');
    setMentionQuery(null);
    if (hasPreviewDraft) clearDraftAnnotations();
    await sendMessage(full, selectedModel.providerId, selectedModel.id, previewContext ? { previewContext } : undefined);
  };

  const isImeConfirm = (e: React.KeyboardEvent) => {
    const native = e.nativeEvent as any;
    const justComposed = Date.now() - compositionEndAtRef.current < 250;
    return composingRef.current || native.isComposing || native.keyCode === 229 || justComposed;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Candidate navigation and confirmation belong to the IME until composition
    // finishes, including its Arrow keys and Tab key.
    if (isImeConfirm(e) && e.key !== 'Escape') return;
    if (e.key === 'Escape' && skillPickerOpen) {
      e.preventDefault();
      setSkillPickerOpen(false);
      return;
    }
    if (e.key === 'Escape' && plusOpen) {
      e.preventDefault();
      setPlusOpen(false);
      return;
    }
    if (showModeSlash) {
      const count = modeMatches.length;
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((i) => (i + 1) % count); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((i) => (i - 1 + count) % count); return; }
      if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(true); return; }
      const selected = modeMatches[Math.min(slashIndex, count - 1)] ?? modeMatches[0];
      if (e.key === 'Tab') { e.preventDefault(); setInput('/mode ' + selected.mode); return; }
      if (e.key === 'Enter' && !e.shiftKey && !isImeConfirm(e)) {
        e.preventDefault();
        runModeOption(selected.mode);
        return;
      }
    } else if (showSlash) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((i) => (i + 1) % slashMatches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length); return; }
      if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(true); return; }
      const command = slashMatches[slashIndex] ?? slashMatches[0];
      if (e.key === 'Tab') { e.preventDefault(); setInput('/' + command.name + ' '); return; }
      if (e.key === 'Enter' && !e.shiftKey && !isImeConfirm(e)) {
        e.preventDefault();
        void runCommand(command, '');
        return;
      }
    } else if (showMention) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => (i + 1) % mentionMatches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length); return; }
      if (e.key === 'Escape') { e.preventDefault(); setMentionQuery(null); return; }
      if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey && !isImeConfirm(e)) {
        e.preventDefault();
        acceptMention(mentionMatches[mentionIndex] ?? mentionMatches[0]);
        return;
      }
    }

    if (e.key === 'Escape' && prediction.status === 'ready') {
      e.preventDefault();
      clearPrediction();
      return;
    }
    if (e.key === 'Tab' && prediction.status === 'ready' && input.length === 0) {
      // Accept the ghost prediction: fill the composer so the user can review
      // and send — Tab never sends on its own.
      e.preventDefault();
      applyPrediction(prediction.text);
      return;
    }

    if (e.key !== 'Enter') return;
    if (e.shiftKey) return;
    if (isImeConfirm(e)) return;
    if (sendWithEnter || e.metaKey || e.ctrlKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    clearPrediction();
    setInput(value);
    setSlashDismissed(false);
    refreshMention(value, e.target.selectionStart ?? value.length);
  };

  const handleSelect = () => {
    const el = textareaRef.current;
    if (el) refreshMention(el.value, el.selectionStart ?? el.value.length);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const images = Array.from(items).filter((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (images.length === 0) return;
    e.preventDefault();
    for (const item of images) {
      const file = item.getAsFile();
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => addPastedImage(reader.result as string, file.name || undefined);
      reader.readAsDataURL(file);
    }
  };

  const handleCompositionStart = () => { composingRef.current = true; };
  const handleCompositionEnd = () => {
    composingRef.current = false;
    compositionEndAtRef.current = Date.now();
  };

  const handleAttach = async () => {
    const picked = await window.electronAPI.dialog.openFile();
    const paths: string[] = Array.isArray(picked) ? picked : picked ? [picked] : [];
    for (const path of paths) {
      await addContextFile(path);
    }
  };

  const handleAttachImages = async () => {
    const picked = await window.electronAPI.dialog.openFile({
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'] }],
    });
    const paths: string[] = Array.isArray(picked) ? picked : picked ? [picked] : [];
    for (const path of paths) {
      await addContextFile(path);
    }
  };

  const hasDraggedFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes('Files');

  const readDroppedFileDataUrl = (file: File) =>
    new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });

  const readDroppedFileText = (file: File) =>
    new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    });

  const handleDropFiles = async (files: File[]) => {
    if (files.length === 0) return;
    await attachDroppedFiles(files, {
      getPathForFile: (file) => window.electronAPI?.getPathForFile?.(file) || (file as File & { path?: string }).path || '',
      stat: (filePath) => window.electronAPI.fs.stat(filePath),
      readDir: (dirPath) => window.electronAPI.fs.readDir(dirPath),
      readText: (filePath) => window.electronAPI.fs.readFile(filePath),
      readBase64: (filePath) => window.electronAPI.fs.readFileBase64(filePath),
      addContextFileEntry,
      addPastedImage,
      readFileDataUrl: readDroppedFileDataUrl,
      readFileText: readDroppedFileText,
    });
    textareaRef.current?.focus();
  };

  const handleFileDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current += 1;
    setIsFileDragOver(true);
  };
  const handleFileDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };
  const handleFileDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDragOver) return;
    const stillInside = e.relatedTarget && e.currentTarget.contains(e.relatedTarget as Node);
    const next = stillInside ? Math.max(0, fileDragDepthRef.current - 1) : 0;
    fileDragDepthRef.current = next;
    if (next === 0) setIsFileDragOver(false);
  };
  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current = 0;
    setIsFileDragOver(false);
    void handleDropFiles(Array.from(e.dataTransfer.files ?? []));
  };

  const applyPrediction = (text: string) => {
    if (input.length > 0) return;
    clearPrediction();
    setInput(text);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
      textareaRef.current?.setSelectionRange(text.length, text.length);
    });
  };

  const getFileName = (path: string) => path.split(/[\\/]/).pop() || path;
  const columnClass = 'max-w-[770px] mx-auto w-full px-4';

  return (
    <div className={centered ? 'w-full max-w-[738px] mx-auto min-w-0' : 'min-w-0 pb-2'}>
      {/* Interrupted-run resume: one click picks up where the reply stopped. */}
      {continuableConvId === activeConversationId && !!activeConversationId && !isStreaming && !isSavingEdit && !installHolding && (
        <div className={`${columnClass} pt-2.5 flex justify-center`}>
          <button
            onClick={() => void continueGeneration()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--accent-soft)] text-[var(--accent)] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] hover:bg-[var(--accent)] hover:text-on-solid transition-all shadow-2xs cursor-pointer"
          >
            <FiPlay size={11} />
            {t('continueOutput')}
          </button>
        </div>
      )}
      {/* Skill and auto-opened editor context stay outside; explicit attachments
          (images, folders, documents) render as cards inside the composer. */}
      {(autoIncludeFileContext && selectedFile) || activeSkill ? (
        <div className={`${columnClass} pt-2.5 pb-1`}>
          <div className="flex flex-wrap gap-1.5">
            {activeSkill && (
              <span title={activeSkill.description || activeSkill.name}
                className="inline-flex max-w-full min-w-0 items-center gap-1.5 px-3 py-1 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-medium border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] backdrop-blur-md shadow-2xs">
                <FiTool size={11} className="shrink-0" />
                <span className="truncate">{activeSkill.name}</span>
                <button onClick={() => setActiveSkillId(null)} aria-label={`${t('dismiss')} ${activeSkill.name}`} className="ml-0.5 shrink-0 hover:opacity-70 transition-opacity cursor-pointer">
                  <FiX size={11} />
                </button>
              </span>
            )}
            {autoIncludeFileContext && selectedFile && (
              <span title={selectedFile} className="inline-flex max-w-full min-w-0 items-center gap-1.5 px-3 py-1 rounded-xl bg-[var(--glass-card)] text-[var(--accent)] text-xs font-medium border border-[var(--glass-border)] backdrop-blur-md shadow-2xs">
                <FiPaperclip size={11} className="shrink-0" />
                <span className="truncate">{getFileName(selectedFile)} (auto)</span>
              </span>
            )}
          </div>
        </div>
      ) : null}

      <div className={`relative ${columnClass} pt-2 pb-1.5`}>
        {/* Slash-command palette */}
        {showModeSlash && (
          <div role="listbox" aria-label={t('cmdMode')} className="absolute bottom-full left-6 right-6 mb-2 max-h-64 overflow-y-auto rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-surface)] backdrop-blur-2xl shadow-2xl z-50 py-1.5 anim-menu ring-1 ring-black/5 dark:ring-white/10" style={{ ['--menu-origin' as any]: 'bottom left', ['--menu-shift' as any]: '6px' }}>
            <div className="px-3.5 py-1.5 text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">{t('cmdMode')}</div>
            {modeMatches.map((opt, i) => {
              const selected = agentMode === opt.mode;
              const highlighted = i === Math.min(slashIndex, modeMatches.length - 1);
              const ModeIcon = opt.mode === 'goal' ? FiTarget : FiLayers;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setSlashIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => runModeOption(opt.mode)}
                  disabled={isSavingEdit || installHolding}
                  title={t(opt.hintKey)}
                  className={`w-full text-left px-3.5 py-2 flex items-center gap-2.5 transition-colors disabled:opacity-50 ${highlighted ? 'bg-[var(--accent-soft)]' : 'hover:bg-[color-mix(in_srgb,var(--bg-3)_60%,transparent)]'}`}
                >
                  <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${selected ? 'bg-[var(--accent)] text-on-solid' : 'bg-[var(--bg-3)] text-[var(--text-secondary)]'}`}>
                    <ModeIcon size={13} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className={`block text-xs font-medium truncate ${selected ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'}`}>
                      {t(opt.labelKey)}
                    </span>
                    <span className="block text-[11px] leading-snug text-[var(--text-muted)] line-clamp-2">{t(opt.hintKey)}</span>
                  </span>
                  {selected && <FiCheck size={14} className="text-[var(--accent)] shrink-0" />}
                </button>
              );
            })}
          </div>
        )}
        {showSlash && (
          <div className="absolute bottom-full left-6 right-6 mb-2 max-h-64 overflow-y-auto rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-surface)] backdrop-blur-2xl shadow-2xl z-50 py-1.5 anim-menu ring-1 ring-black/5 dark:ring-white/10" style={{ ['--menu-origin' as any]: 'bottom left', ['--menu-shift' as any]: '6px' }}>
            <div className="px-3.5 py-1.5 text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">{t('commandsTitle')}</div>
            {slashMatches.map((c, i) => (
              <button
                key={c.name}
                type="button"
                onMouseEnter={() => setSlashIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void runCommand(c, '')}
                disabled={isSavingEdit || installHolding}
                className={`w-full text-left px-3.5 py-2 flex items-center gap-2.5 transition-colors ${i === slashIndex ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium' : 'hover:bg-[color-mix(in_srgb,var(--bg-3)_60%,transparent)] text-[var(--text-secondary)]'}`}
              >
                <span className="font-mono text-xs text-[var(--accent)] shrink-0">/{c.name}</span>
                <span className="text-xs truncate">{c.custom ? c.description : t(c.description)}</span>
                {c.name === 'mode' && (
                  <span className="ml-auto text-[11px] text-[var(--text-muted)] shrink-0">
                    {t(agentMode === 'goal' ? 'agentModeGoal' : agentMode === 'orchestrate' ? 'modeOrchestrate' : agentMode === 'rsi' ? 'modeRsi' : 'agentModeStandard')}
                  </span>
                )}
                {c.custom && <span className="ml-auto text-[9px] px-1.5 py-0.5 rounded-md bg-[var(--bg-3)] text-[var(--text-muted)] shrink-0">{t('custom')}</span>}
              </button>
            ))}
          </div>
        )}

        {/* @-mention file palette */}
        {showMention && (
          <div className="absolute bottom-full left-6 right-6 mb-2 max-h-64 overflow-y-auto rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-surface)] backdrop-blur-2xl shadow-2xl z-50 py-1.5 anim-menu ring-1 ring-black/5 dark:ring-white/10" style={{ ['--menu-origin' as any]: 'bottom left', ['--menu-shift' as any]: '6px' }}>
            <div className="px-3.5 py-1.5 text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">{t('mentionFiles')}</div>
            {mentionMatches.map((f, i) => (
              <button
                key={f}
                onMouseEnter={() => setMentionIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => acceptMention(f)}
                className={`w-full text-left px-3.5 py-2 flex items-center gap-2.5 transition-colors ${i === mentionIndex ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium' : 'hover:bg-[color-mix(in_srgb,var(--bg-3)_60%,transparent)] text-[var(--text-secondary)]'}`}
              >
                <FiFile size={13} className="text-[var(--text-muted)] shrink-0" />
                <span className="text-xs truncate">{f}</span>
              </button>
            ))}
          </div>
        )}

        {activeConversationId && <QueuedMessages key={activeConversationId} conversationId={activeConversationId} />}
        {prediction.status === 'loading' && (
          <div role="status" className="mb-1.5 flex items-center justify-between gap-3 px-2 text-xs text-[var(--text-muted)]">
            <span>{t('predictionLoading')}</span>
            <button type="button" onClick={clearPrediction} aria-label={t('dismissSuggestion')} title={t('dismissSuggestion')} className="shrink-0 rounded p-1 hover:text-[var(--text-primary)]">
              <FiX size={12} />
            </button>
          </div>
        )}
        {prediction.status === 'error' && (
          <div role="status" className="mb-1.5 flex items-center justify-between gap-3 px-2 text-xs text-[var(--text-muted)]">
            <span>{t('predictionUnavailable')}</span>
            <button type="button" onClick={clearPrediction} aria-label={t('dismissSuggestion')} title={t('dismissSuggestion')} className="shrink-0 rounded p-1 hover:text-[var(--text-primary)]">
              <FiX size={12} />
            </button>
          </div>
        )}
        <div
          className="chat-composer relative"
          onDragEnter={handleFileDragEnter}
          onDragOver={handleFileDragOver}
          onDragLeave={handleFileDragLeave}
          onDrop={handleFileDrop}
        >
          {isFileDragOver && (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-1.5 rounded-[23px] border-2 border-dashed border-[var(--composer-button)] bg-[color-mix(in_srgb,var(--composer-bg)_94%,transparent)] text-[var(--composer-button)]">
              <FiUpload size={22} />
              <div className="text-sm font-semibold">{t('dropFilesTitle')}</div>
              <div className="px-4 text-center text-[11px] leading-4 opacity-80">{t('dropFilesHint')}</div>
            </div>
          )}
          <ComposerAttachments files={contextFiles} onRemove={removeContextFile} />
          <div className="relative">
            {showPredictionGhost && prediction.status === 'ready' && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden px-1 py-0.5 text-sm leading-6 whitespace-pre-wrap break-words text-[var(--composer-subtle)] opacity-70"
              >
                {prediction.text}
                <kbd className="ml-2 inline-block rounded border border-[var(--composer-edge)] bg-[var(--composer-bg)] px-1 align-baseline font-sans text-[10px] leading-4 not-italic">Tab</kbd>
              </div>
            )}
            <textarea
            ref={textareaRef}
            value={input}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onKeyUp={handleSelect}
            onClick={handleSelect}
            onPaste={handlePaste}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            placeholder={
              showPredictionGhost
                ? ''
                : isStreaming
                ? t('queueHint')
                : agentMode !== 'standard'
                  ? `${t(agentMode === 'goal' ? 'agentModeGoal' : agentMode === 'orchestrate' ? 'modeOrchestrate' : agentMode === 'rsi' ? 'modeRsi' : 'agentModeStandard')} · ${t('typeMessage')}`
                  : t('typeMessage')
            }
            rows={1}
            aria-label={t('typeMessage')}
            className="relative block w-full resize-none border-0 bg-transparent text-sm leading-6 max-h-[200px] overflow-y-auto"
          />
          </div>
          <div className="composer-actions">
            <div ref={plusRef} className="relative shrink-0" onKeyDown={event => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              if (skillPickerOpen) {
                setSkillPickerOpen(false);
                plusRef.current?.querySelector<HTMLButtonElement>('.plus-menu-skill-trigger')?.focus();
              } else {
                closePlusMenu();
                plusRef.current?.querySelector<HTMLButtonElement>('.composer-plus')?.focus();
              }
            }}>
              <button
                type="button"
                onClick={() => {
                  if (plusOpen) closePlusMenu();
                  else { setPlusOpen(true); setSkillPickerOpen(false); setSkillQuery(''); }
                }}
                title={t('projectAdd')}
                aria-label={t('projectAdd')}
                aria-expanded={plusOpen}
                className="composer-plus"
              >
                <FiPlus size={19} className={`transition-transform duration-200 ${plusOpen ? 'rotate-45' : ''}`} />
              </button>
              {plusOpen && (
                <div
                  className="plus-menu anim-menu"
                  aria-label={t('projectAdd')}
                  style={{ ['--menu-origin' as any]: 'bottom left', ['--menu-shift' as any]: '8px' }}
                >
                  <button
                    type="button"
                    onClick={() => { closePlusMenu(); void handleAttach(); textareaRef.current?.focus({ preventScroll: true }); }}
                    className="plus-menu-action"
                  >
                    <span className="plus-menu-tile"><FiPaperclip size={15} /></span>
                    <span className="plus-menu-copy">
                      <span className="plus-menu-title">{t('attachFiles')}</span>
                      <span className="plus-menu-desc">{t('uploadFileDesc')}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { closePlusMenu(); void handleAttachImages(); textareaRef.current?.focus({ preventScroll: true }); }}
                    className="plus-menu-action"
                  >
                    <span className="plus-menu-tile"><FiImage size={15} /></span>
                    <span className="plus-menu-copy">
                      <span className="plus-menu-title">{t('uploadImage')}</span>
                      <span className="plus-menu-desc">{t('uploadImageDesc')}</span>
                    </span>
                  </button>

                  <div className="plus-menu-divider" />

                  <button
                    type="button"
                    aria-expanded={skillPickerOpen}
                    aria-controls="composer-skill-panel"
                    onClick={() => { setSkillPickerOpen((v) => !v); setSkillQuery(''); setSkillHighlight(0); }}
                    className={`plus-menu-action plus-menu-skill-trigger ${skillPickerOpen || activeSkill ? 'is-active' : ''}`}
                  >
                    <span className="plus-menu-tile"><FiTool size={15} /></span>
                    <span className="plus-menu-copy">
                      <span className={`plus-menu-title truncate ${activeSkill ? 'text-[var(--composer-button)]' : ''}`}>
                        {activeSkill ? activeSkill.name : t('selectSkill')}
                      </span>
                      <span className="plus-menu-desc">
                        {activeSkill
                          ? (activeSkill.scope === 'project' ? t('skillProjectShort') : t('skillGlobalShort'))
                          : t('selectSkillHint')}
                      </span>
                    </span>
                    <FiChevronRight size={14} aria-hidden="true" className={`plus-menu-chevron ${skillPickerOpen ? 'is-open' : ''}`} />
                  </button>

                  <div id="composer-skill-panel" className="plus-skill-collapse" data-open={skillPickerOpen} aria-hidden={!skillPickerOpen}>
                    <div className="plus-skill-clip">
                      <div className="plus-skill-body">
                        {effectiveSkills.length === 0 ? (
                          <p className="plus-skill-empty">{t('noSkillsYet')}</p>
                        ) : (
                          <>
                            {activeSkill && (
                              <div className="plus-skill-armed">
                                <span className="truncate">{activeSkill.name}</span>
                                <button
                                  type="button"
                                  tabIndex={skillPickerOpen ? 0 : -1}
                                  onClick={() => { setActiveSkillId(null); textareaRef.current?.focus(); }}
                                  aria-label={`${t('clearSkill')}: ${activeSkill.name}`}
                                  title={t('clearSkill')}
                                  className="plus-skill-clear"
                                >
                                  <FiX size={11} />
                                </button>
                              </div>
                            )}
                            <label className="plus-skill-search">
                              <FiSearch size={12} className="shrink-0" />
                              <input
                                ref={skillSearchRef}
                                type="text"
                                value={skillQuery}
                                tabIndex={skillPickerOpen ? 0 : -1}
                                onChange={(e) => { setSkillQuery(e.target.value); setSkillHighlight(0); }}
                                onKeyDown={handleSkillSearchKeyDown}
                                placeholder={t('searchSkills')}
                                aria-label={t('searchSkills')}
                              />
                              {skillQuery && (
                                <button
                                  type="button"
                                  tabIndex={skillPickerOpen ? 0 : -1}
                                  onClick={() => { setSkillQuery(''); setSkillHighlight(0); skillSearchRef.current?.focus(); }}
                                  aria-label={t('dismiss')}
                                  className="plus-skill-search-clear"
                                >
                                  <FiX size={11} />
                                </button>
                              )}
                            </label>
                            <div ref={skillListRef} role="listbox" aria-label={t('skills')} className="plus-skill-list">
                              {filteredSkills.length === 0 ? (
                                <p className="plus-skill-empty">{t('noMatchingSkills')}</p>
                              ) : filteredSkills.map((skill, i) => {
                                const selected = activeSkillId === skill.id;
                                return (
                                  <button
                                    type="button"
                                    key={`${skill.scope}:${skill.id}`}
                                    role="option"
                                    aria-selected={selected}
                                    tabIndex={skillPickerOpen ? 0 : -1}
                                    title={skill.description || skill.name}
                                    onMouseEnter={() => setSkillHighlight(i)}
                                    onClick={() => chooseSkill(skill.id)}
                                    className={`plus-skill-item ${selected ? 'is-selected' : ''} ${i === skillHighlight ? 'is-highlighted' : ''}`}
                                  >
                                    <span className="plus-skill-name">{skill.name}</span>
                                    <span className="plus-skill-scope">
                                      {skill.scope === 'project' ? t('skillProjectShort') : t('skillGlobalShort')}
                                    </span>
                                    <FiCheck size={12} className="plus-skill-check" aria-hidden="true" />
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <PreviewDraftBadge />
            <ModelSelector />
            {isStreaming && (
              <button onClick={() => stopGeneration()}
                aria-label={t('cancel')}
                title={t('cancel')}
                className="composer-send">
                <FiSquare size={14} />
              </button>
            )}
            {(!isStreaming || hasSendableContent) && (
              <button onClick={handleSend}
                disabled={!hasSendableContent || isSavingEdit || installHolding}
                aria-label={t(isStreaming ? 'queueSend' : 'send')}
                title={isStreaming ? t('queueSend') : sendWithEnter ? t('sendHintEnter') : t('sendHintCmd')}
                className="composer-send">
                <FiCornerDownLeft size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
