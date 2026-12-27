import { describe, expect, it } from 'vitest';
import { decryptJson, encryptJson, isE2EEnvelope } from './e2e';

describe('enterprise E2E envelope', () => {
  it('encrypts and decrypts a workspace payload with authenticated workspace binding', async () => {
    const payload = { title: '任务', prompt: '只在客户端可见', nested: { ok: true } };
    const envelope = await encryptJson(payload, 'a-team-passphrase-123', 'workspace:ws-a');
    expect(isE2EEnvelope(envelope)).toBe(true);
    await expect(decryptJson(envelope, 'a-team-passphrase-123', 'workspace:ws-a')).resolves.toEqual(payload);
    await expect(decryptJson(envelope, 'a-team-passphrase-123', 'workspace:ws-b')).rejects.toThrow();
    await expect(decryptJson(envelope, 'wrong-team-passphrase', 'workspace:ws-a')).rejects.toThrow();
  });

  it('rejects short team passphrases before creating ciphertext', async () => {
    await expect(encryptJson({ ok: true }, 'short', 'workspace:ws-a')).rejects.toThrow('至少需要 12 个字符');
  });
});

