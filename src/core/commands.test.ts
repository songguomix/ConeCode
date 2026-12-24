import { describe, it, expect } from 'vitest';
import { parseSlashInput, matchCommands, matchModeSwitchOptions, resolveSlashPalette, findCommand, expandTemplate, BUILTIN_COMMANDS, MODE_SWITCH_OPTIONS, type SlashCommand } from './commands';
import { useLanguageStore } from '../stores/language.store';

describe('parseSlashInput', () => {
  it('parses a bare command', () => {
    expect(parseSlashInput('/help')).toEqual({ name: 'help', args: '' });
  });
  it('parses a command with arguments', () => {
    expect(parseSlashInput('/commit fix the bug')).toEqual({ name: 'commit', args: 'fix the bug' });
  });
  it('lowercases the command name', () => {
    expect(parseSlashInput('/INIT')?.name).toBe('init');
  });
  it('returns null for non-slash input', () => {
    expect(parseSlashInput('hello')).toBeNull();
    expect(parseSlashInput('a/b')).toBeNull();
  });
});

describe('matchCommands', () => {
  it('filters builtins by prefix', () => {
    const names = matchCommands('c', []).map((c) => c.name);
    expect(names).toContain('clear');
    expect(names).toContain('compact');
    expect(names).toContain('commit');
    expect(names).not.toContain('help');
  });
  it('returns everything for an empty prefix', () => {
    expect(matchCommands('', []).length).toBe(BUILTIN_COMMANDS.length);
  });
  it('includes custom commands', () => {
    const custom: SlashCommand[] = [{ name: 'deploy', description: 'ship it', kind: 'prompt', custom: true }];
    expect(matchCommands('de', custom).map((c) => c.name)).toEqual(['deploy']);
  });
});

describe('mode slash options', () => {
  it('matches modes by id prefix and localized label in the active locale', () => {
    useLanguageStore.getState().setLocale('zh');
    const t = (key: string) => useLanguageStore.getState().t(key);
    expect(matchModeSwitchOptions('', t).map((o) => o.mode)).toEqual(['standard', 'goal']);
    expect(matchModeSwitchOptions('sta', t).map((o) => o.mode)).toEqual(['standard']);
    expect(matchModeSwitchOptions('目标', t).map((o) => o.mode)).toEqual(['goal']);
    expect(matchModeSwitchOptions('标准', t).map((o) => o.mode)).toEqual(['standard']);
    useLanguageStore.getState().setLocale('en');
    expect(matchModeSwitchOptions('goal', t).map((o) => o.mode)).toEqual(['goal']);
  });

  it('keeps the mode picker open across `/mode ` and filters by localized query', () => {
    useLanguageStore.getState().setLocale('zh');
    const t = (key: string) => useLanguageStore.getState().t(key);
    const root = resolveSlashPalette('/', [], t);
    expect(root?.kind).toBe('commands');
    const bareMode = resolveSlashPalette('/mode', [], t);
    expect(bareMode?.kind === 'commands' ? bareMode.matches.map((m) => m.name) : []).toEqual(['mode', 'model']);
    const openPicker = resolveSlashPalette('/mode ', [], t);
    expect(openPicker?.kind).toBe('mode');
    expect(openPicker && openPicker.kind === 'mode' ? openPicker.matches.map((m) => m.mode) : []).toEqual(['standard', 'goal']);
    const filtered = resolveSlashPalette('/mode 目', [], t);
    expect(filtered && filtered.kind === 'mode' ? filtered.matches.map((m) => m.mode) : []).toEqual(['goal']);
    // Ordinary command arguments still close the palette.
    expect(resolveSlashPalette('/goal 完成目标', [], t)).toBeNull();
    expect(resolveSlashPalette('普通文本', [], t)).toBeNull();
    useLanguageStore.getState().setLocale('en');
  });

  it('provides localized cmdMode and mode labels/hints in all four locales', () => {
    for (const locale of ['en', 'zh', 'zhHant', 'ja'] as const) {
      useLanguageStore.getState().setLocale(locale);
      const t = (key: string) => useLanguageStore.getState().t(key);
      expect(t('cmdMode')).not.toContain('standard |');
      expect(t('cmdMode')).not.toBe('cmdMode');
      for (const opt of MODE_SWITCH_OPTIONS) {
        expect(t(opt.labelKey)).not.toBe(opt.labelKey);
        expect(t(opt.hintKey)).not.toBe(opt.hintKey);
      }
    }
    useLanguageStore.getState().setLocale('en');
  });
});

describe('findCommand', () => {
  it('finds a builtin and reports its kind', () => {
    expect(findCommand('help', [])?.kind).toBe('client');
    expect(findCommand('init', [])?.kind).toBe('prompt');
  });
  it('is case-insensitive', () => {
    expect(findCommand('HELP', [])?.name).toBe('help');
  });
  it('returns undefined for an unknown command', () => {
    expect(findCommand('nope', [])).toBeUndefined();
  });
});

describe('expandTemplate', () => {
  it('substitutes $ARGUMENTS', () => {
    expect(expandTemplate('do $ARGUMENTS now', 'X')).toBe('do X now');
  });
  it('appends args when there is no placeholder', () => {
    expect(expandTemplate('base', 'extra')).toBe('base\n\nextra');
  });
  it('returns the template unchanged when no args and no placeholder', () => {
    expect(expandTemplate('base', '')).toBe('base');
  });
});
