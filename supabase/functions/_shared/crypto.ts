// Account-number protection for debit orders.
// - encryptAccount / decryptAccount: AES-256-GCM. The key lives only in Edge Function secrets,
//   so a database leak exposes ciphertext, not account numbers.
// - accountFingerprint: HMAC-SHA256 of the normalised account. Lets the database compare
//   "is this payout going to the debit-order account?" without storing the number.
// Uses Web Crypto only, so it runs on Deno (Edge Functions) and Node 22 (tests).

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function keyBytes(base64Key: string, label: string): Uint8Array {
  const bytes = fromBase64(base64Key);
  if (bytes.length !== 32) throw new Error(`${label} must be 32 bytes, base64-encoded.`);
  return bytes;
}

export type StoredAccount = {
  bank: string;
  branchCode: string;
  accountNumber: string;
  accountType: 'cheque' | 'savings' | 'transmission';
};

export function normaliseAccount(account: StoredAccount): string {
  return [account.bank.trim().toLowerCase(), account.branchCode.replace(/\D/g, ''), account.accountNumber.replace(/\D/g, '')].join('|');
}

export async function accountFingerprint(account: StoredAccount, base64Key: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', keyBytes(base64Key, 'BUDDY_ACCOUNT_FINGERPRINT_KEY'),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(normaliseAccount(account))));
}

export async function encryptAccount(account: StoredAccount, base64Key: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', keyBytes(base64Key, 'BUDDY_ACCOUNT_ENCRYPTION_KEY'),
    { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(account)));
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptAccount(stored: string, base64Key: string): Promise<StoredAccount> {
  const [version, ivPart, dataPart] = stored.split('.');
  if (version !== 'v1' || !ivPart || !dataPart) throw new Error('Unsupported account ciphertext.');
  const key = await crypto.subtle.importKey('raw', keyBytes(base64Key, 'BUDDY_ACCOUNT_ENCRYPTION_KEY'),
    { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(ivPart) }, key, fromBase64(dataPart));
  return JSON.parse(decoder.decode(plain)) as StoredAccount;
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

export async function hmacSha256Base64(secretBytes: Uint8Array, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))));
}

// Constant-time comparison so signature checks don't leak timing.
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

export { fromBase64, toBase64 };
