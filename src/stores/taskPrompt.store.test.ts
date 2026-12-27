import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useModelStore } from './model.store';
import { useTaskPromptStore } from './taskPrompt.store';
import { useWorkspaceStore } from './workspace.store';

describe('task prompt generation', () => {
  beforeEach(() => {
    useTaskPromptStore.getState().reset();
    useWorkspaceStore.setState({ rootPath: '/task-project' });
    useModelStore.setState({
      models: new Map([['provider', [{ id: 'model', providerId: 'provider', maxOutputTokens: 4096 }]]]) as any,
      selectedModelId: 'model',
      selectedProviderId: 'provider',
    });
  });

  it('reads the project, returns a plain-text prompt, and shows completed progress', async () => {
    const stream = vi.fn(async (_request: unknown) => ({
      choices: [{
        message: {
          content: JSON.stringify({
            title: '登录异常',
            prompt: '# 先阅读项目\n\n- 修复 **token 过期** 提示。\n```ts\nconst value = true\n```',
          }),
        },
      }],
    }));
    (globalThis as any).window = {
      electronAPI: {
        fs: {
          readDir: async (dirPath: string) => dirPath === '/task-project'
            ? [{ name: 'package.json', path: '/task-project/package.json' }, { name: 'src', isDirectory: true, path: '/task-project/src' }]
            : [{ name: 'auth.ts', path: '/task-project/src/auth.ts' }],
          readFile: async (filePath: string) => filePath.endsWith('package.json') ? '{"scripts":{"test":"vitest"}}' : 'export const auth = true;',
        },
        chat: { stream },
      },
    };

    const result = await useTaskPromptStore.getState().generate(
      { title: '登录异常', prompt: '处理 token 过期提示', functionName: '前端工程' },
      'provider',
      'model',
      'zh',
    );

    expect(result?.prompt).toContain('先阅读项目');
    expect(result?.prompt).not.toMatch(/^\s*#/m);
    expect(result?.prompt).not.toMatch(/^\s*[-*+]\s/m);
    expect(result?.prompt).not.toContain('```');
    expect(stream).toHaveBeenCalledTimes(1);
    const request = stream.mock.calls[0][0] as { messages: Array<{ content: string }> };
    expect(request.messages[1].content).toContain('Existing project snapshot');
    expect(useTaskPromptStore.getState().progress?.stage).toBe('done');
    expect(useTaskPromptStore.getState().progress?.percent).toBe(100);
  });

  it('returns a cached result immediately for the same task input', async () => {
    const stream = vi.fn(async (_request: unknown) => ({ choices: [{ message: { content: JSON.stringify({ title: '缓存', prompt: '读取项目后验证。' }) } }] }));
    (globalThis as any).window = {
      electronAPI: {
        fs: { readDir: async () => [], readFile: async () => null },
        chat: { stream },
      },
    };
    const input = { title: '缓存任务', prompt: '检查缓存命中' };
    await useTaskPromptStore.getState().generate(input, 'provider', 'model', 'zh');
    await useTaskPromptStore.getState().generate(input, 'provider', 'model', 'zh');
    expect(stream).toHaveBeenCalledTimes(1);
    expect(useTaskPromptStore.getState().progress?.detail).toContain('缓存');
  });
});
