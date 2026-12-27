import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountSettingsPanel from './AccountSettingsPanel';
import { useLanguageStore } from '../../stores/language.store';

vi.mock('../../stores/theme.store', () => ({
  useThemeStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector({ mode: 'system' }),
    { getState: () => ({ mode: 'system' }) },
  ),
}));

describe('AccountSettingsPanel', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => store.clear(),
    });
    // Keep the rendering assertions stable while the app supports multiple locales.
    useLanguageStore.getState().setLocale('zh');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the account & profile tab with hero, profile form and member directory', () => {
    const html = renderToStaticMarkup(createElement(AccountSettingsPanel, { initialTab: 'overview' }));
    expect(html).toContain('账号与资料');
    expect(html).toContain('组织与团队');
    expect(html).toContain('同步与连接器');
    expect(html).toContain('个人资料');
    expect(html).toContain('本机成员目录');
    expect(html).toContain('登录 / 连接企业账号');
  });

  it('renders the organization and team tab without a cloud session', () => {
    const html = renderToStaticMarkup(createElement(AccountSettingsPanel, { initialTab: 'orgs' }));
    expect(html).toContain('组织群与团队空间');
    expect(html).toContain('新建组织群');
  });

  it('renders the sync & connectors tab with encryption, backup and third-party sections', () => {
    const html = renderToStaticMarkup(createElement(AccountSettingsPanel, { initialTab: 'sync' }));
    expect(html).toContain('云端同步与偏好');
    expect(html).toContain('端到端加密');
    expect(html).toContain('离线备份');
    expect(html).toContain('GitHub 工作区代码同步');
    expect(html).toContain('Google Drive 快照');
    expect(html).toContain('任务自动执行流水线');
    expect(html).toContain('任务文件夹父目录');
  });
});
