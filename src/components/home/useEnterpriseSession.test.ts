import { describe, expect, it } from 'vitest';
import { applyRemoteAccountMetadata } from './remoteSync';

describe('remote account refresh metadata', () => {
  it('refreshes the display name used by derived avatars and keeps accountId separate', () => {
    const current = {
      baseUrl: 'https://account.example.com',
      email: 'old@example.com',
      token: 'token',
      userName: 'Old Name',
      userId: 'old-user',
      accountId: 'old-account',
    };
    const next = applyRemoteAccountMetadata(current, {
      id: 'new-user',
      email: 'new@example.com',
      name: 'New Name',
      accountId: 'new-account',
      role: 'member',
    });

    expect(next.userName).toBe('New Name');
    expect(next.userId).toBe('new-user');
    expect(next.accountId).toBe('new-account');
    expect(next.email).toBe('new@example.com');
    expect(applyRemoteAccountMetadata(next, {
      id: 'new-user',
      email: 'new@example.com',
      name: 'New Name',
      accountId: 'new-account',
      role: 'member',
    })).toBe(next);
  });
});
