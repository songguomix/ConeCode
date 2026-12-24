import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conversationCommandMode, runConversationCommand } from './conversationCommands';
import { findCommand } from './commands';
import { useChatStore } from '../stores/chat.store';
import { useLanguageStore } from '../stores/language.store';

beforeEach(() => {
  useLanguageStore.getState().setLocale('en');
  useChatStore.setState({ agentMode: 'standard', planMode: false });
});

afterEach(() => {
  useLanguageStore.getState().setLocale('en');
  useChatStore.setState({ agentMode: 'standard', planMode: false });
});

describe('/mode switching', () => {
  it('resolves English ids and localized mode labels in the active locale', () => {
    expect(conversationCommandMode('goal')).toBe('goal');
    useLanguageStore.getState().setLocale('zh');
    expect(conversationCommandMode('标准')).toBe('standard');
    expect(conversationCommandMode(' 目标 ')).toBe('goal');
    useLanguageStore.getState().setLocale('zhHant');
    expect(conversationCommandMode('目標')).toBe('goal');
  });

  it('switches agentMode through runConversationCommand without sending a message', async () => {
    const command = findCommand('mode', []);
    expect(command).toBeDefined();
    await runConversationCommand(command!, 'goal');
    expect(useChatStore.getState().agentMode).toBe('goal');
    useLanguageStore.getState().setLocale('zh');
    await runConversationCommand(command!, '标准');
    expect(useChatStore.getState().agentMode).toBe('standard');
  });
});
