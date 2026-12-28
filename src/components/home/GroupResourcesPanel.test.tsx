import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import GroupResourcesPanel, { groupLocalModelOptions } from './GroupResourcesPanel';
import type { CloudWorkspace, GroupSharedModel } from './enterpriseStore';

const group: CloudWorkspace = {
  id: 'group-1',
  name: '研发群',
  rootPath: '',
  owner: '群主',
  ownerId: 'owner-1',
  memberIds: ['owner-1', 'member-1'],
  deviceLabel: 'Desktop',
  lastSyncedAt: 1,
  updatedAt: 1,
};

const model: GroupSharedModel = {
  id: 'shared-model-1',
  workspaceId: group.id,
  name: '代码评审模型',
  provider: 'openai',
  model: 'gpt-review',
  endpoint: '',
  enabled: true,
  assignedUserIds: ['member-1'],
  updatedAt: 1,
};

const disabledModel: GroupSharedModel = {
  ...model,
  id: 'shared-model-disabled',
  name: '停用模型',
  enabled: false,
  assignedUserIds: [],
};

const baseProps = (canManage: boolean) => ({
  kind: 'model' as const,
  group,
  canManage,
  remoteConnected: true,
  members: [
    { id: 'owner-1', name: '群主' },
    { id: 'member-1', name: '成员甲' },
  ],
  models: [model],
  localModels: [{ providerId: 'openai', providerType: 'openai', providerName: 'OpenAI', modelId: 'gpt-4.1', modelName: 'GPT-4.1' }],
  skills: [],
  installedSkillNames: [],
  busy: false,
  onSaveModel: vi.fn(async () => {}),
  onRemoveModel: vi.fn(async () => {}),
  onSaveSkill: vi.fn(async () => {}),
  onRemoveSkill: vi.fn(async () => {}),
  onInstallSkill: vi.fn(async () => true),
  onUseInChat: vi.fn(),
  onOpenLocalModels: vi.fn(),
});

describe('GroupResourcesPanel shared model management entry', () => {
  it('filters local models by provider or model text and groups them by provider', () => {
    const groups = groupLocalModelOptions([
      { providerId: 'openai', providerType: 'openai', providerName: 'OpenAI', modelId: 'gpt-4.1', modelName: 'GPT-4.1' },
      { providerId: 'openai', providerType: 'openai', providerName: 'OpenAI', modelId: 'gpt-4o', modelName: 'GPT-4o' },
      { providerId: 'anthropic', providerType: 'anthropic', providerName: 'Anthropic', modelId: 'claude-3-7', modelName: 'Claude 3.7' },
    ], 'anthropic');
    expect(groups).toHaveLength(1);
    expect(groups[0].providerName).toBe('Anthropic');
    expect(groups[0].items.map((item) => item.modelId)).toEqual(['claude-3-7']);
    expect(groupLocalModelOptions([
      { providerId: 'openai', providerType: 'openai', providerName: 'OpenAI', modelId: 'gpt-4.1', modelName: 'GPT-4.1' },
      { providerId: 'openai', providerType: 'openai', providerName: 'OpenAI', modelId: 'gpt-4o', modelName: 'GPT-4o' },
      { providerId: 'anthropic', providerType: 'anthropic', providerName: 'Anthropic', modelId: 'claude-3-7', modelName: 'Claude 3.7' },
    ]).map((group) => group.providerId)).toEqual(['openai', 'anthropic']);
  });

  it('shows the group model management entry, availability state and member scope to managers', () => {
    const html = renderToStaticMarkup(createElement(GroupResourcesPanel, {
      ...baseProps(true),
      models: [model, disabledModel],
    }));
    expect(html).toMatch(/群共享模型|Shared models/);
    expect(html).toMatch(/添加模型|Add model/);
    expect(html).toMatch(/本机模型|Local models/);
    expect(html).toContain('成员甲');
    expect(html).toMatch(/编辑共享模型 代码评审模型|Edit shared model 代码评审模型/);
    expect(html).toMatch(/已停用|Disabled/);
  });

  it('keeps management controls hidden for regular members while preserving use action', () => {
    const html = renderToStaticMarkup(createElement(GroupResourcesPanel, baseProps(false)));
    expect(html).toMatch(/群共享模型|Shared models/);
    expect(html).toMatch(/在群聊中使用|Use in group chat/);
    expect(html).not.toMatch(/添加模型|Add model/);
    expect(html).not.toMatch(/编辑共享模型 代码评审模型|Edit shared model 代码评审模型/);
    expect(html).not.toMatch(/移除共享模型 代码评审模型|Remove shared model 代码评审模型/);
  });
});
