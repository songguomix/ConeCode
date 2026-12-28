import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CredentialVault, type SecretCodec } from './credentialVault';

// Deterministic fake OS-keychain codec so tests verify ciphertext-at-rest
// without importing Electron's safeStorage.
const fakeCodec: SecretCodec = {
  encrypt: (plain) => Buffer.from(`sealed:${plain}`, 'utf-8').toString('base64'),
  decrypt: (cipher) => {
    const decoded = Buffer.from(cipher, 'base64').toString('utf-8');
    if (!decoded.startsWith('sealed:')) throw new Error('bad ciphertext');
    return decoded.slice('sealed:'.length);
  },
};

describe('CredentialVault', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conecode-cred-vault-'));
    file = path.join(dir, 'credentials.vault.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('encrypts passwords on disk and never returns them from list()', () => {
    const vault = new CredentialVault(file, fakeCodec);
    const saved = vault.save({
      name: '生产服务器', category: 'server', host: '203.0.113.10', port: '22',
      username: 'demo-user', password: 'test-password-1', notes: '测试凭据', allowAi: true,
    });
    expect(saved.ok).toBe(true);

    const raw = fs.readFileSync(file, 'utf-8');
    expect(raw).not.toContain('test-password-1');
    expect(raw).toContain('enc:v1:');

    const listed = vault.list();
    expect(listed.encrypted).toBe(true);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ name: '生产服务器', host: '203.0.113.10', port: '22', hasPassword: true });
    expect('password' in listed.items[0]).toBe(false);

    const entry = vault.get(listed.items[0].id);
    expect(entry?.password).toBe('test-password-1');
  });

  it('keeps existing password when update omits password, and clears it when set to empty string', () => {
    const vault = new CredentialVault(file, fakeCodec);
    const saved = vault.save({ name: 'Web', password: 'pw-1' });
    const id = (saved as { ok: true; item: { id: string } }).item.id;

    vault.save({ id, name: 'Web Updated', allowAi: false });
    expect(vault.get(id)?.password).toBe('pw-1');
    expect(vault.get(id)?.name).toBe('Web Updated');
    expect(vault.get(id)?.allowAi).toBe(false);

    vault.save({ id, name: 'Web Updated', password: '' });
    expect(vault.get(id)?.password).toBe('');
    expect(vault.list().items[0].hasPassword).toBe(false);
  });

  it('preserves omitted fields when toggling allowAi via partial update', () => {
    const vault = new CredentialVault(file, fakeCodec);
    const saved = vault.save({
      name: 'Prod SSH', category: 'server', host: '203.0.113.9', port: '2222',
      username: 'deploy', password: 'keepme', url: 'https://ssh.example.com', notes: 'jump via bastion', allowAi: true,
    });
    const id = (saved as { ok: true; item: { id: string } }).item.id;

    vault.save({ id, name: 'Prod SSH', allowAi: false });
    const after = vault.get(id);
    expect(after).toMatchObject({
      host: '203.0.113.9', port: '2222', username: 'deploy', password: 'keepme',
      url: 'https://ssh.example.com', notes: 'jump via bastion', allowAi: false, category: 'server',
    });
  });

  it('validates required name and port range, and persists across instances', () => {
    const vault = new CredentialVault(file, fakeCodec);
    expect(vault.save({ name: '   ' }).ok).toBe(false);
    expect(vault.save({ name: 'SSH', port: '99999' }).ok).toBe(false);
    expect(vault.save({ name: 'SSH', port: 'abc' }).ok).toBe(false);

    vault.save({ name: 'DB', category: 'database', host: '10.0.0.5', port: '5432', username: 'postgres', password: 'pgpw' });
    const reopened = new CredentialVault(file, fakeCodec);
    expect(reopened.list().items).toHaveLength(1);
    expect(reopened.list().items[0].category).toBe('database');
    expect(reopened.get(reopened.list().items[0].id)?.password).toBe('pgpw');
  });

  it('enforces allowAi on AI list/get and matches queries by name, IP and username', () => {
    const vault = new CredentialVault(file, fakeCodec);
    const pub = vault.save({ name: 'Prod SSH', host: '198.51.100.7', username: 'deploy', password: 'pwA', allowAi: true });
    const pubId = (pub as { ok: true; item: { id: string } }).item.id;
    const priv = vault.save({ name: 'Bank Login', host: 'bank.example.com', username: 'me', password: 'pwB', allowAi: false });
    const privId = (priv as { ok: true; item: { id: string } }).item.id;

    expect(vault.listForAi().map((i) => i.id)).toEqual([pubId]);
    expect(vault.listForAi('198.51.100.7').map((i) => i.id)).toEqual([pubId]);
    expect(vault.listForAi('deploy').map((i) => i.id)).toEqual([pubId]);
    expect(vault.listForAi('bank')).toHaveLength(0);

    const allowed = vault.getForAi(pubId);
    expect(allowed.ok && allowed.credential.password).toBe('pwA');

    const blocked = vault.getForAi(privId);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain('not authorized for AI access');

    expect(vault.getForAi('missing-id').ok).toBe(false);
  });

  it('removes entries and tolerates corrupt vault files or failed decryption', () => {
    const vault = new CredentialVault(file, fakeCodec);
    const saved = vault.save({ name: 'Temp', password: 'secret' });
    const id = (saved as { ok: true; item: { id: string } }).item.id;
    expect(vault.remove(id)).toEqual({ ok: true });
    expect(vault.remove(id)).toEqual({ ok: false });
    expect(vault.list().items).toHaveLength(0);

    fs.writeFileSync(file, '{not json', 'utf-8');
    expect(vault.list().items).toEqual([]);

    vault.save({ name: 'Restored', password: 'topsecret' });
    const brokenCodecVault = new CredentialVault(file, {
      encrypt: fakeCodec.encrypt,
      decrypt: () => { throw new Error('key mismatch'); },
    });
    expect(brokenCodecVault.get(vault.list().items[0].id)?.password).toBe('');
    // Password never leaks into list or thrown error.
    expect(JSON.stringify(brokenCodecVault.list())).not.toContain('topsecret');
  });
});
