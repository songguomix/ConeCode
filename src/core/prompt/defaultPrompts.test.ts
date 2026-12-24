import { describe, expect, it } from 'vitest';
import { BUILTIN_PROMPTS_META } from './defaultPrompts';
import { useLanguageStore, type Locale } from '../../stores/language.store';

const LOCALES: Locale[] = ['en', 'zh', 'zhHant', 'ja'];

describe('BUILTIN_PROMPTS_META i18n', () => {
  it('resolves localized titles and descriptions in every locale without Xiaomi branding', () => {
    for (const locale of LOCALES) {
      useLanguageStore.getState().setLocale(locale);
      const { t } = useLanguageStore.getState();
      for (const meta of BUILTIN_PROMPTS_META) {
        const title = t(meta.titleKey);
        const desc = t(meta.descKey);
        expect(title, `${locale}:${meta.titleKey}`).not.toBe(meta.titleKey);
        expect(desc, `${locale}:${meta.descKey}`).not.toBe(meta.descKey);
        expect(title + desc).not.toMatch(/小米|xiaomi/i);
      }
    }
    useLanguageStore.getState().setLocale('zh');
    expect(useLanguageStore.getState().t('prompt_goal_desc')).toBe('长程目标追求协议：确立可衡量客观完成标准与清单，不达目的不罢休。');
    useLanguageStore.getState().setLocale('en');
    expect(useLanguageStore.getState().t('prompt_goal_desc')).not.toMatch(/[一-龥]/);
  });
});
