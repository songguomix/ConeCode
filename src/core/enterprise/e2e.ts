/**
 * Enterprise Teams end-to-end encryption.
 *
 * The server only receives the envelope returned by this module. The key is
 * derived in the desktop client and never crosses the network. Workspace IDs
 * are used as authenticated associated data so ciphertext cannot be moved to
 * another workspace without failing decryption.
 */

const PREFIX = 'e2e-teams:v1';
const SALT = new TextEncoder().encode('conecode-teams-e2e-v1');
const enc = new TextEncoder();
const dec = new TextDecoder();
const ITERATIONS = 310_000;
const keyCache = new Map<string, Promise<CryptoKey>>();

function toB64(bytes: Uint8Array): string {
  let value = '';
  for (const byte of bytes) value += String.fromCharCode(byte);
  return btoa(value);
}

function fromB64(value: string): Uint8Array {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

function toCryptoBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function getCrypto(): Crypto {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('当前环境不支持端到端加密');
  return crypto;
}

function keyFor(passphrase: string): Promise<CryptoKey> {
  const cached = keyCache.get(passphrase);
  if (cached) return cached;
  const derived = (async () => {
    const webCrypto = getCrypto();
    const material = await webCrypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return webCrypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: SALT, iterations: ITERATIONS, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  })();
  keyCache.set(passphrase, derived);
  derived.catch(() => keyCache.delete(passphrase));
  return derived;
}

export function isE2EEnvelope(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(`${PREFIX}:`);
}

export async function encryptJson(value: unknown, passphrase: string, associatedData: string): Promise<string> {
  if (!passphrase || passphrase.length < 12) throw new Error('端到端加密口令至少需要 12 个字符');
  const webCrypto = getCrypto();
  const iv = webCrypto.getRandomValues(new Uint8Array(12));
  const cipher = await webCrypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(associatedData) },
    await keyFor(passphrase),
    enc.encode(JSON.stringify(value)),
  );
  return `${PREFIX}:${toB64(iv)}:${toB64(new Uint8Array(cipher))}`;
}

export async function decryptJson<T>(envelope: string, passphrase: string, associatedData: string): Promise<T> {
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== 'e2e-teams' || parts[1] !== 'v1') {
    throw new Error('工作区密文格式无效');
  }
  try {
    const plain = await getCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv: toCryptoBuffer(fromB64(parts[2])), additionalData: toCryptoBuffer(enc.encode(associatedData)) },
      await keyFor(passphrase),
      toCryptoBuffer(fromB64(parts[3])),
    );
    return JSON.parse(dec.decode(plain)) as T;
  } catch {
    throw new Error('端到端加密口令不正确或工作区密文已损坏');
  }
}

export async function passphraseFingerprint(passphrase: string): Promise<string> {
  const digest = await getCrypto().subtle.digest('SHA-256', enc.encode(`${PREFIX}:${passphrase}`));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

export function clearE2EKeyCache(): void {
  keyCache.clear();
}

