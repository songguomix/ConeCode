import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import GroupResourcesPanel from './GroupResourcesPanel';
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
  it('shows the group model management entry, availability state and member scope to managers', () => {
    const html = renderToStaticMarkup(createElement(GroupResourcesPanel, {
      ...baseProps(true),
      models: [model, disabledModel],
    }));
    expect(html).toContain('群共享模型');
    expect(html).toContain('添加模型');
    expect(html).toContain('本机模型');
    expect(html).toContain('成员甲');
    expect(html).toContain('编辑共享模型 代码评审模型');
    expect(html).toContain('已停用');
  });

  it('keeps management controls hidden for regular members while preserving use action', () => {
    const html = renderToStaticMarkup(createElement(GroupResourcesPanel, baseProps(false)));
    expect(html).toContain('群共享模型');
    expect(html).toContain('在群聊中使用');
    expect(html).not.toContain('添加模型');
    expect(html).not.toContain('编辑共享模型 代码评审模型');
    expect(html).not.toContain('移除共享模型 代码评审模型');
  });
});
