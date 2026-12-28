// Visual harness for the settings modal (left rail + right pane).
import React from 'react';
import ReactDOM from 'react-dom/client';
import '../src/index.css';
import SettingsModal from '../src/components/provider/SettingsModal';
import { useProviderStore } from '../src/stores/provider.store';
import { useModelStore } from '../src/stores/model.store';
import { useSkillsStore } from '../src/stores/skills.store';
import { useMemoryStore } from '../src/stores/memory.store';
import { useWorkspaceStore } from '../src/stores/workspace.store';

const mockCredentials = [
  { id: 'cred-demo-1', name: '示例服务器', category: 'server', host: '192.0.2.24', port: '22', username: 'demo-user', password: 'demo-password-1', url: '', notes: '示例凭据，不对应真实服务', allowAi: true, createdAt: 1, updatedAt: 3 },
  { id: 'cred-demo-2', name: '示例数据库', category: 'database', host: '198.51.100.16', port: '3306', username: 'demo-readonly', password: 'demo-password-2', url: '', notes: '示例凭据，不对应真实服务', allowAi: true, createdAt: 2, updatedAt: 2 },
  { id: 'cred-demo-3', name: '示例网站', category: 'website', host: '', port: '', username: 'demo@example.invalid', password: 'demo-password-3', url: 'https://example.invalid/login', notes: '示例凭据，不对应真实服务', allowAi: false, createdAt: 3, updatedAt: 1 },
];
const toSummary = ({ password, ...rest }: any) => ({ ...rest, hasPassword: Boolean(password) });

(window as any).electronAPI = {
  credentials: {
    list: async () => ({ items: mockCredentials.map(toSummary), encrypted: true }),
    get: async (id: string) => mockCredentials.find((c) => c.id === id) || null,
    save: async (input: any) => {
      const now = Date.now();
      const idx = mockCredentials.findIndex((c) => c.id === input.id);
      const existing = idx >= 0 ? mockCredentials[idx] : undefined;
      const next = {
        id: existing?.id || `cred-${now}`,
        name: input.name || '',
        category: input.category || existing?.category || 'server',
        host: input.host !== undefined ? input.host : (existing?.host || ''),
        port: input.port !== undefined ? input.port : (existing?.port || ''),
        username: input.username !== undefined ? input.username : (existing?.username || ''),
        password: input.password === undefined ? (existing?.password || '') : input.password,
        url: input.url !== undefined ? input.url : (existing?.url || ''),
        notes: input.notes !== undefined ? input.notes : (existing?.notes || ''),
        allowAi: input.allowAi ?? true,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      if (idx >= 0) mockCredentials[idx] = next; else mockCredentials.unshift(next);
      return { ok: true, item: toSummary(next) };
    },
    remove: async (id: string) => {
      const idx = mockCredentials.findIndex((c) => c.id === id);
      if (idx >= 0) mockCredentials.splice(idx, 1);
      return { ok: idx >= 0 };
    },
    listForAi: async () => mockCredentials.filter((c) => c.allowAi).map(toSummary),
    getForAi: async (id: string) => ({ ok: true, credential: mockCredentials.find((c) => c.id === id) }),
  },
  skill: { list: async () => ({ global: [], project: [] }), install: async () => ({ ok: true }), remove: async () => ({ ok: true }) },
  memory: { list: async () => [], save: async () => true },
  mcp: { getConfig: async () => ({}), list: async () => [], setConfig: async () => [] },
  settings: { update: async () => ({}) },
  model: { probe: async () => ({ ok: true, models: [] }) },
};
useWorkspaceStore.setState({ rootPath: '/Users/dev/proj' });
useProviderStore.setState({
  providers: [
    { id: 'p1', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: '', defaultModel: 'claude-sonnet-4-5', timeout: 60000, enabled: true, createdAt: 0, updatedAt: 0 },
    { id: 'p2', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com', apiKey: '', defaultModel: 'gpt-5', timeout: 60000, enabled: false, createdAt: 0, updatedAt: 0 },
  ] as any,
});
useModelStore.setState({
  models: new Map([['p1', [{
    id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', providerId: 'p1', supportsText: true,
    supportsVision: true, supportsImageGeneration: false, supportsAudioInput: false, supportsAudioOutput: false,
    supportsFunctionCalling: true, supportsReasoning: true, contextWindow: 200000, maxOutputTokens: 8192, enabled: true,
  } as any]]]),
  selectedModelId: 'claude-sonnet-4-5',
});
useSkillsStore.setState({ installed: [], loaded: true, busy: null, error: null });
useMemoryStore.setState({ entries: [], enabled: true, loaded: true, extracting: false, turnsSinceExtraction: 0 });

ReactDOM.createRoot(document.getElementById('root')!).render(
  <div className="min-h-screen bg-[var(--bg-1)]"><SettingsModal /></div>,
);
