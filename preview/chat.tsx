// In-memory visual harness for ChatView's process blocks and bottom changes island.
// Query flags: ?locale=zh&theme=dark&pending=1&streaming=1
import React from 'react';
import ReactDOM from 'react-dom/client';
import '../src/index.css';
import ChatView from '../src/components/chat/ChatView';
import { useChatStore } from '../src/stores/chat.store';
import { useCodeChangesStore, type CodeChange } from '../src/stores/codeChanges.store';
import { useLanguageStore, type Locale } from '../src/stores/language.store';
import { useModelStore } from '../src/stores/model.store';
import { useProviderStore } from '../src/stores/provider.store';
import { useWorkspaceStore } from '../src/stores/workspace.store';
import { useUIStore } from '../src/stores/ui.store';
import { useThemeStore } from '../src/stores/theme.store';
import { useSettingsStore } from '../src/stores/settings.store';
import type { AIModel, Conversation, Message } from '../src/types';

const params = new URLSearchParams(location.search);
const locale = (params.get('locale') || 'zh') as Locale;
if (['zh', 'zhHant', 'en', 'ja'].includes(locale)) useLanguageStore.setState({ locale });
const dark = params.get('theme') === 'dark';
document.documentElement.classList.toggle('dark', dark);
useThemeStore.setState({ theme: dark ? 'dark' : 'light', resolved: dark ? 'dark' : 'light' });
useSettingsStore.setState({ approvalMode: params.has('pending') ? 'ask' : 'fullAuto' });

const now = Date.now();
const root = '/preview/conecode';
const files = new Map<string, string>();
const rename = async (from: string, to: string) => {
  const value = files.get(from);
  if (value === undefined) return false;
  files.delete(from);
  files.set(to, value);
  return true;
};
(window as any).electronAPI = {
  window: { minimize: () => {}, maximize: () => {}, close: () => {} },
  app: { getSystemInfo: async () => ({ platform: 'darwin', homeDir: '/preview', appVersion: 'preview' }), open: () => {} },
  settings: { get: async () => ({}), update: async () => ({}) },
  chat: { stream: async () => ({}), stop: async () => ({}) },
  mcp: { listServers: async () => [], listTools: async () => [], getConfig: async () => ({ mcpServers: {} }) },
  git: { info: async () => ({ isRepo: true, branch: 'main', dirty: 2 }), status: async () => '', diff: async () => '' },
  exec: { run: async () => ({ success: true, stdout: 'Test Files  3 passed\nTests  42 passed\n', stderr: '', exitCode: 0 }) },
  computer: { status: async () => ({ enabled: false, supported: false }), act: async () => ({ ok: false, message: 'Preview only' }) },
  fs: {
    readFile: async (path: string) => files.get(path) ?? null,
    writeFile: async (path: string, content: string) => { files.set(path, content); return true; },
    exists: async (path: string) => files.has(path),
    createDir: async () => true,
    deleteFile: async (path: string) => files.delete(path),
    deleteDir: async () => true,
    rename,
    copy: async (from: string, to: string) => { const value = files.get(from); if (value === undefined) return false; files.set(to, value); return true; },
    glob: async () => [], search: async () => [], readDir: async () => [], stat: async () => ({ isDirectory: () => false, size: 10 }),
    readFileBase64: async () => '',
  },
  skill: { list: async () => ({ global: [], project: [] }) },
  dialog: { openFolder: async () => null, openFile: async () => null },
};

useWorkspaceStore.setState({ rootPath: root, fileList: [], selectedFile: null });
const models: AIModel[] = [{
  id: 'preview-1', name: 'Claude Sonnet 4.5', providerId: 'preview', supportsText: true,
  supportsVision: true, supportsFunctionCalling: true, supportsReasoning: true,
  supportsImageGeneration: false, supportsAudioInput: false, supportsAudioOutput: false,
  contextWindow: 200000, maxOutputTokens: 8192, enabled: true,
}];
useModelStore.setState({ models: new Map([['preview', models]]), selectedModelId: models[0].id, selectedProviderId: 'preview' });
useProviderStore.setState({ providers: [{ id: 'preview', name: 'Preview', type: 'openai', baseUrl: '', apiKey: '', defaultModel: models[0].id, timeout: 60000, enabled: true, createdAt: now, updatedAt: now }] });
useUIStore.setState({ viewMode: 'work', sidebarOpen: false, terminalOpen: false, previewOpen: false });

const conversation: Conversation = {
  id: 'chat-island', title: '对话修改卡片与悬浮岛', providerId: 'preview', modelId: models[0].id, rootPath: root,
  createdAt: now - 600000, updatedAt: now, agentMode: 'standard', isChatMode: false,
};

const beforeChat = `function ChatView() {\n  return (\n    <div className="chat">\n      <InlineChanges />\n      <DiffStatPill />\n      <ChatInput />\n    </div>\n  );\n}\n`;
const midChat = `function ChatView() {\n  return (\n    <div className="chat">\n      <DiffStatPill />\n      <TodoList />\n      <ChatInput />\n    </div>\n  );\n}\n`;
const afterChat = `function ChatView() {\n  return (\n    <div className="chat">\n      <TodoList />\n      <ChatInput />\n    </div>\n  );\n}\n`;
const beforeIsland = `export default function DiffStatPill() {\n  return <button>{files.size} files changed</button>;\n}\n`;
const afterIsland = `export default function DiffStatPill() {\n  return (\n    <div className="changes-island">\n      <ReviewSummary />\n      <InlineDiffDrawer />\n    </div>\n  );\n}\n`;
files.set(`${root}/src/components/chat/ChatView.tsx`, afterChat);
files.set(`${root}/src/components/chat/DiffStatPill.tsx`, afterIsland);

const history: Message[] = [
  { id: 'u1', conversationId: conversation.id, role: 'user', content: '把对话里面的修改卡片都去除，所有修改的都在下方悬浮岛，然后把连续的过程整理成小块。', createdAt: now - 120000 },
  {
    id: 'b1', conversationId: conversation.id, role: 'assistant', modelId: models[0].id, providerId: 'preview',
    content: '先定位对话里修改卡片的渲染位置和底部胶囊的数据来源。',
    toolCalls: [
      { id: 't1', name: 'read_file', arguments: { path: `${root}/src/components/chat/ChatView.tsx` } },
      { id: 't2', name: 'search', arguments: { query: 'InlineChanges' } },
    ], createdAt: now - 110000,
  },
  { id: 'r1', conversationId: conversation.id, role: 'tool', isToolResult: true, toolCallId: 't1', toolName: 'read_file', content: beforeChat, createdAt: now - 109000 },
  { id: 'r2', conversationId: conversation.id, role: 'tool', isToolResult: true, toolCallId: 't2', toolName: 'search', content: 'Found 3 matches in src/components/chat/ChatView.tsx', createdAt: now - 108000 },
  {
    id: 'b2', conversationId: conversation.id, role: 'assistant', modelId: models[0].id, providerId: 'preview', content: '',
    toolCalls: [
      { id: 't3', name: 'edit_file', arguments: { path: `${root}/src/components/chat/ChatView.tsx` } },
      { id: 't4', name: 'edit_file', arguments: { path: `${root}/src/components/chat/DiffStatPill.tsx` } },
    ], createdAt: now - 100000,
  },
  { id: 'r3', conversationId: conversation.id, role: 'tool', isToolResult: true, toolCallId: 't3', toolName: 'edit_file', content: 'Updated ChatView.tsx', createdAt: now - 99000 },
  { id: 'r4', conversationId: conversation.id, role: 'tool', isToolResult: true, toolCallId: 't4', toolName: 'edit_file', content: 'Updated DiffStatPill.tsx', createdAt: now - 98000 },
  {
    id: 'b3', conversationId: conversation.id, role: 'assistant', modelId: models[0].id, providerId: 'preview', content: '',
    toolCalls: [{ id: 't5', name: 'exec', arguments: { command: 'npx vitest run src/components/chat' } }], createdAt: now - 90000,
  },
  { id: 'r5', conversationId: conversation.id, role: 'tool', isToolResult: true, toolCallId: 't5', toolName: 'exec', content: 'Test Files  3 passed (3)\nTests  42 passed (42)', createdAt: now - 88000 },
  {
    id: 'a-final', conversationId: conversation.id, role: 'assistant', modelId: models[0].id, providerId: 'preview',
    content: '已完成调整：\n\n- 对话流里的修改卡片已全部移除，连续的读取、修改与测试合并成上方一个紧凑过程块，展开可查看每一步。\n- 所有文件改动与命令记录统一收进底部悬浮岛，支持内联查看 diff、撤销与回滚。',
    thinkingTime: 4200, tokensUsed: 1840, createdAt: now - 80000,
  },
];

const changes: CodeChange[] = [
  { id: 'c1', conversationId: conversation.id, messageId: 'b2', providerId: 'preview', modelId: models[0].id, kind: 'edit', filePath: `${root}/src/components/chat/ChatView.tsx`, originalCode: beforeChat, newCode: midChat, status: 'applied', createdAt: now - 101000, description: '移除对话内联修改卡片' },
  { id: 'c2', conversationId: conversation.id, messageId: 'b2', providerId: 'preview', modelId: models[0].id, kind: 'edit', filePath: `${root}/src/components/chat/ChatView.tsx`, originalCode: midChat, newCode: afterChat, status: 'applied', createdAt: now - 100000, description: '接入底部修改悬浮岛' },
  { id: 'c3', conversationId: conversation.id, messageId: 'b2', providerId: 'preview', modelId: models[0].id, kind: 'edit', filePath: `${root}/src/components/chat/DiffStatPill.tsx`, originalCode: beforeIsland, newCode: afterIsland, status: 'applied', createdAt: now - 99000, description: '升级为可展开的修改审阅岛' },
  { id: 'c4', conversationId: conversation.id, messageId: 'b3', providerId: 'preview', modelId: models[0].id, kind: 'exec', filePath: '[Command]', originalCode: '', newCode: 'npx vitest run src/components/chat', status: 'applied', createdAt: now - 90000, description: '运行组件测试' },
];
if (params.has('pending')) {
  const pendingBefore = 'export function status() {\n  return "idle";\n}\n';
  const pendingAfter = 'export function status() {\n  return "review";\n}\n';
  files.set(`${root}/src/core/status.ts`, pendingBefore);
  changes.unshift(
    { id: 'cp1', conversationId: conversation.id, messageId: 'b2', providerId: 'preview', modelId: models[0].id, kind: 'edit', filePath: `${root}/src/core/status.ts`, originalCode: pendingBefore, newCode: pendingAfter, status: 'pending', createdAt: now - 5000, description: '新增审阅状态' },
    { id: 'cp2', conversationId: conversation.id, messageId: 'b3', providerId: 'preview', modelId: models[0].id, kind: 'exec', filePath: '[Command]', originalCode: '', newCode: 'npm run typecheck', status: 'pending', createdAt: now - 4000, description: '类型检查' },
  );
}

useCodeChangesStore.setState({ changes });
useChatStore.setState({
  conversations: [conversation], activeConversationId: conversation.id, messages: history, agentMode: 'standard',
  streamingRuns: params.has('streaming') ? {
    [conversation.id]: { runKey: 'r1', content: '', reasoningContent: '正在检查悬浮岛与对话过程的交互细节……', status: 'thinking', toolName: 'edit_file', retry: null },
  } as any : {},
  stopGeneration: () => {},
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[var(--bg-0)] text-[var(--text-primary)]">
    <ChatView />
  </div>,
);
