const encoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function generateId(prefix: string): string {
  return `${prefix}_${bytesToBase64Url(randomBytes(16))}`;
}

export function generateDeleteToken(): string {
  return bytesToBase64Url(randomBytes(32));
}

export function generateNonce(): string {
  return bytesToBase64Url(randomBytes(16));
}

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  return bytesToHex(await sha256Bytes(input));
}

export async function hmacSha256Bytes(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return new Uint8Array(sig);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  return bytesToHex(await hmacSha256Bytes(secret, message));
}

/**
 * Constant-time string comparison using fixed-length SHA-256 digests so neither
 * string length nor content leaks via timing side-channels.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < hashA.length; i++) {
    diff |= hashA[i]! ^ hashB[i]!;
  }
  return diff === 0;
}

/**
 * One-way tenant-scoped salted IP hash. Raw IP is never stored or logged.
 */
export async function hashClientIp(salt: string, siteSlug: string, clientIp: string): Promise<string> {
  return hmacSha256Hex(salt, `${siteSlug}:${clientIp}`);
}

/**
 * Feishu custom bot v2 HMAC-SHA256 signature.
 * Key = `${timestamp}\n${secret}`, message = empty buffer, Base64-encoded.
 */
export async function signFeishuWebhook(timestampSeconds: string, secret: string): Promise<string> {
  const stringToSign = `${timestampSeconds}\n${secret}`;
  const sig = await hmacSha256Bytes(stringToSign, '');
  return bytesToBase64(sig);
}
