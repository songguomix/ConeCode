import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// Pure Node module (no top-level `electron` import) so Vitest can exercise the
// encryption/persistence rules directly; main.ts injects safeStorage's codec.

export type CredentialCategory = 'server' | 'website' | 'database' | 'api' | 'other';

export const CREDENTIAL_CATEGORIES: readonly CredentialCategory[] = ['server', 'website', 'database', 'api', 'other'];

export interface CredentialEntry {
  id: string;
  name: string;
  category: CredentialCategory;
  host: string;
  port: string;
  username: string;
  password: string;
  url: string;
  notes: string;
  allowAi: boolean;
  createdAt: number;
  updatedAt: number;
}

export type CredentialSummary = Omit<CredentialEntry, 'password'> & { hasPassword: boolean };

export interface CredentialInput {
  id?: string;
  name?: string;
  category?: string;
  host?: string;
  port?: string;
  username?: string;
  password?: string;
  url?: string;
  notes?: string;
  allowAi?: boolean;
}

export type CredentialGetForAiResult =
  | { ok: true; credential: CredentialEntry }
  | { ok: false; error: string };

interface StoredCredential extends Omit<CredentialEntry, 'password'> {
  /** `enc:v1:<base64>` when OS safeStorage is active, `plain:<text>` only as fallback. */
  passwordEnc: string;
}

export interface SecretCodec {
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

const ENC_PREFIX = 'enc:v1:';
const PLAIN_PREFIX = 'plain:';
const MAX_FIELD = 2048;
const MAX_SECRET = 8192;
const MAX_NOTES = 8192;

function toText(value: unknown, max: number): string {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, max);
}

export class CredentialVault {
  constructor(
    private filePath: string,
    private codec?: SecretCodec,
  ) {}

  isEncrypted(): boolean {
    return Boolean(this.codec);
  }

  private readStored(): StoredCredential[] {
    try {
      if (!fs.existsSync(this.filePath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (!raw || !Array.isArray(raw.items)) return [];
      return raw.items.filter((it: unknown): it is StoredCredential =>
        !!it && typeof it === 'object' && typeof (it as StoredCredential).id === 'string' &&
        typeof (it as StoredCredential).name === 'string' && typeof (it as StoredCredential).passwordEnc === 'string',
      );
    } catch {
      return [];
    }
  }

  private writeStored(items: StoredCredential[]): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.credentials-${process.pid}-${Date.now()}.tmp`);
    const body = JSON.stringify({ version: 1, items }, null, 2);
    fs.writeFileSync(tmp, body, { encoding: 'utf-8', mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* Windows ignores POSIX modes */ }
    fs.renameSync(tmp, this.filePath);
  }

  private encodePassword(plain: string): string {
    if (!plain) return '';
    if (!this.codec) return `${PLAIN_PREFIX}${plain}`;
    return `${ENC_PREFIX}${this.codec.encrypt(plain)}`;
  }

  private decodePassword(stored: StoredCredential): string {
    const value = stored.passwordEnc || '';
    if (!value) return '';
    try {
      if (value.startsWith(ENC_PREFIX)) return this.codec ? this.codec.decrypt(value.slice(ENC_PREFIX.length)) : '';
      if (value.startsWith(PLAIN_PREFIX)) return value.slice(PLAIN_PREFIX.length);
      return '';
    } catch {
      return '';
    }
  }

  private toSummary(stored: StoredCredential): CredentialSummary {
    const { passwordEnc: _passwordEnc, ...rest } = stored;
    return { ...rest, hasPassword: Boolean(this.decodePassword(stored)) };
  }

  list(): { items: CredentialSummary[]; encrypted: boolean } {
    const items = this.readStored()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((item) => this.toSummary(item));
    return { items, encrypted: this.isEncrypted() };
  }

  get(id: string): CredentialEntry | null {
    const stored = this.readStored().find((item) => item.id === id);
    if (!stored) return null;
    const { passwordEnc: _passwordEnc, ...rest } = stored;
    return { ...rest, password: this.decodePassword(stored) };
  }

  save(input: CredentialInput): { ok: true; item: CredentialSummary } | { ok: false; error: string } {
    if (!input || typeof input !== 'object') return { ok: false, error: 'Invalid credential input.' };
    const name = toText(input.name, 200).trim();
    if (!name) return { ok: false, error: 'Credential name is required.' };
    const all = this.readStored();
    const existing = input.id ? all.find((item) => item.id === input.id) : undefined;
    // Partial updates (e.g. toggling allowAi from a card) omit fields; keep stored values.
    const host = input.host !== undefined ? toText(input.host, 500).trim() : (existing?.host || '');
    const port = input.port !== undefined ? toText(input.port, 20).trim() : (existing?.port || '');
    if (port && !/^\d{1,5}$/.test(port)) return { ok: false, error: 'Port must be a number between 1 and 65535.' };
    if (port && (Number(port) < 1 || Number(port) > 65535)) return { ok: false, error: 'Port must be between 1 and 65535.' };

    const category = CREDENTIAL_CATEGORIES.includes(input.category as CredentialCategory)
      ? (input.category as CredentialCategory)
      : (existing?.category || 'server');
    const now = Date.now();
    const next: StoredCredential = {
      id: existing?.id || crypto.randomUUID(),
      name,
      category,
      host,
      port,
      username: input.username !== undefined ? toText(input.username, MAX_FIELD) : (existing?.username || ''),
      passwordEnc: input.password === undefined
        ? (existing?.passwordEnc || '')
        : this.encodePassword(toText(input.password, MAX_SECRET)),
      url: input.url !== undefined ? toText(input.url, MAX_FIELD) : (existing?.url || ''),
      notes: input.notes !== undefined ? toText(input.notes, MAX_NOTES) : (existing?.notes || ''),
      allowAi: input.allowAi === undefined ? (existing?.allowAi ?? true) : Boolean(input.allowAi),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    const updated = existing ? all.map((item) => (item.id === existing.id ? next : item)) : [next, ...all];
    try {
      this.writeStored(updated);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    return { ok: true, item: this.toSummary(next) };
  }

  remove(id: string): { ok: boolean } {
    const all = this.readStored();
    const next = all.filter((item) => item.id !== id);
    if (next.length === all.length) return { ok: false };
    this.writeStored(next);
    return { ok: true };
  }

  listForAi(query?: string): CredentialSummary[] {
    const q = toText(query, 200).trim().toLowerCase();
    return this.readStored()
      .filter((item) => item.allowAi)
      .filter((item) => {
        if (!q) return true;
        return [item.name, item.category, item.host, item.username, item.url, item.notes]
          .some((field) => field.toLowerCase().includes(q));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((item) => this.toSummary(item));
  }

  getForAi(id: string): CredentialGetForAiResult {
    const entry = this.get(toText(id, 100));
    if (!entry) return { ok: false, error: 'Credential not found.' };
    if (!entry.allowAi) {
      return { ok: false, error: `Credential "${entry.name}" is not authorized for AI access. Ask the user to enable "Allow AI access" in Settings → Passwords.` };
    }
    return { ok: true, credential: entry };
  }
}
