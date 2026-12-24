import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// SSR otherwise reads Zustand's initial snapshot rather than arranged state.
vi.mock('../../stores/preview.store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/preview.store')>();
  const snap = Object.assign((sel?: any) => sel ? sel(actual.usePreviewStore.getState()) : actual.usePreviewStore.getState(), actual.usePreviewStore);
  return { ...actual, usePreviewStore: snap };
});
vi.mock('../../stores/language.store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/language.store')>();
  const snap = Object.assign((sel?: any) => sel ? sel(actual.useLanguageStore.getState()) : actual.useLanguageStore.getState(), actual.useLanguageStore);
  return { ...actual, useLanguageStore: snap };
});

import PreviewDraftBadge from './PreviewDraftBadge';
import { usePreviewStore } from '../../stores/preview.store';
import { useLanguageStore } from '../../stores/language.store';

beforeEach(() => {
  usePreviewStore.getState().clearDraftAnnotations();
  usePreviewStore.setState({ draftDetailOpen: false });
  useLanguageStore.getState().setLocale('zh');
});

describe('PreviewDraftBadge', () => {
  it('renders nothing when there are no pending pins or elements', () => {
    expect(renderToStaticMarkup(<PreviewDraftBadge />)).toBe('');
  });

  it('collapses pins and elements into one small icon button with a count', () => {
    usePreviewStore.getState().addDraftPin({ id: 'p1', x: 0.25, y: 0.4, label: '点1' });
    usePreviewStore.getState().addDraftPin({ id: 'p2', x: 0.5, y: 0.5, label: '点2' });
    usePreviewStore.getState().addDraftElement({ id: 'e1', selector: 'button.composer-choice', tag: 'button', text: '标准', html: '<button></button>' });

    const html = renderToStaticMarkup(<PreviewDraftBadge />);
    expect(html).toContain('composer-preview-badge');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/<span[^>]*>3<\/span>/);
    expect(html).not.toContain('composer-preview-pop'); // collapsed by default
  });

  it('shows localized coordinate & element details with remove and clear controls when open', () => {
    const s = usePreviewStore.getState();
    s.addDraftPin({ id: 'p1', x: 0.25, y: 0.4, label: '点1' });
    s.addDraftElement({ id: 'e1', selector: 'div.chat-composer', tag: 'div', text: '聊天框', html: '<div/>' });
    s.setDraftDetailOpen(true);

    const html = renderToStaticMarkup(<PreviewDraftBadge />);
    expect(html).toContain('composer-preview-pop');
    expect(html).toContain('坐标钉选');
    expect(html).toContain('25% × 40%');
    expect(html).toContain('选取元素');
    expect(html).toContain('div.chat-composer');
    expect(html).toContain('aria-label="关闭 点1"');
    expect(html).toContain('aria-label="关闭 div.chat-composer"');
  });

  it('supports removing individual pins/elements, clearing only pins, and clearing all', () => {
    const s = usePreviewStore.getState();
    s.addDraftPin({ id: 'p1', x: 0.1, y: 0.2, label: '点1' });
    s.addDraftPin({ id: 'p2', x: 0.3, y: 0.4, label: '点2' });
    s.addDraftElement({ id: 'e1', selector: 'a', tag: 'a', text: '', html: '' });

    s.removeDraftPin('p1');
    expect(usePreviewStore.getState().draftPins.map((p) => p.id)).toEqual(['p2']);
    s.clearDraftPins();
    expect(usePreviewStore.getState().draftPins).toHaveLength(0);
    expect(usePreviewStore.getState().draftElements).toHaveLength(1);
    s.removeDraftElement('e1');
    expect(renderToStaticMarkup(<PreviewDraftBadge />)).toBe('');

    usePreviewStore.getState().addDraftPin({ id: 'p3', x: 0.2, y: 0.2, label: '点1' });
    usePreviewStore.getState().clearDraftAnnotations();
    expect(usePreviewStore.getState().draftPins).toHaveLength(0);
    expect(usePreviewStore.getState().draftElements).toHaveLength(0);
  });

  it('localizes badge and popover labels across four locales', () => {
    usePreviewStore.getState().addDraftPin({ id: 'p1', x: 0.1, y: 0.2, label: '点1' });
    usePreviewStore.getState().addDraftElement({ id: 'e1', selector: 'main', tag: 'main', text: '', html: '' });
    usePreviewStore.getState().setDraftDetailOpen(true);
    const titles: Record<string, [string, string]> = {
      en: ['Coordinate pins', 'Picked elements'],
      zh: ['坐标钉选', '选取元素'],
      zhHant: ['座標釘選', '選取元素'],
      ja: ['座標ピン', '選択要素'],
    };
    for (const [locale, [pinTitle, elTitle]] of Object.entries(titles)) {
      useLanguageStore.getState().setLocale(locale as 'en' | 'zh' | 'zhHant' | 'ja');
      const html = renderToStaticMarkup(<PreviewDraftBadge />);
      expect(html).toContain(pinTitle);
      expect(html).toContain(elTitle);
    }
  });
});
