import { describe, expect, it } from 'vitest';
import { remoteMessage } from './conversation';

describe('legacy remote questions', () => {
  it('preserves the transcript without restoring interactive questions', () => {
    const message = remoteMessage({
      id: 'q', conversationId: 'chat', role: 'assistant', createdAt: 1, content: 'Choose a title',
      isQuestion: true, questionOptions: ['Option 1'],
      toolCalls: [{ id: 'a', name: 'ask_user', arguments: {} }, { id: 'b', name: 'list_dir', arguments: {} }],
    });
    expect(message.content).toBe('Choose a title');
    expect(message.toolCalls).toEqual([{ id: 'b', name: 'list_dir' }]);
    expect(message).not.toHaveProperty('isQuestion');
    expect(message).not.toHaveProperty('questionOptions');
  });
});
