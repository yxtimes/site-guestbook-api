import { ENTRY_STATUSES, type EntryStatus } from './types.js';
import { ApiError } from './http.js';

const SITE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const TAG_RE = /^[a-zA-Z0-9_-]{1,24}$/;

// Control chars excluding \n (0x0A), plus Unicode bidi override chars
const FORBIDDEN_CONTROL_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;
const ZERO_WIDTH_RE = /[\u200B-\u200F\u2060\uFEFF]/g;

// HTML / script / XSS patterns
const HTML_TAG_RE = /<\/?[a-z][a-z0-9-]*(?:[\s/][^>]*)?>/i;
const HTML_COMMENT_RE = /<!--/;
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data)\s*:/i;
const EVENT_HANDLER_RE = /\bon[a-z]{3,24}\s*=/i;

// External links & contact info (promotional / solicitation patterns)
const URL_SCHEME_RE = /\bhttps?:\/\/\S+/i;
const WWW_URL_RE = /\bwww\.[a-z0-9-]+(?:\.[a-z]{2,})+/i;
const DOMAIN_LINK_RE =
  /(?:^|[\s(（【\[])(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|me|cc|tv|xyz|top|vip|shop|site|work|app|dev|gg|ly|co|info|biz|uk|jp|hk|tw)(?:\/\S*|\b)/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const CN_PHONE_RE = /(?<!\d)1[3-9]\d[\s-]*\d{4}[\s-]*\d{4}(?!\d)/;
const INTL_PHONE_RE = /\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}/;
const IM_HANDLE_RE =
  /(?:微信|v信|vx|wx|加v|加我v|微信号|扣扣|企鹅号|(?<![a-z])qq(?![a-z])|(?<![a-z])tg(?![a-z])|telegram|whatsapp|discord\.gg|t\.me)\s*[:：号\s/-]*[a-z0-9_@.-]{4,}/i;

export function isValidSiteSlug(slug: string): boolean {
  return SITE_SLUG_RE.test(slug);
}

export function assertValidSiteSlug(slug: string): string {
  if (!isValidSiteSlug(slug)) {
    throw new ApiError(
      400,
      'INVALID_SITE_SLUG',
      'Site slug must be 1-32 lowercase alphanumeric characters or hyphens',
    );
  }
  return slug;
}

export function normalizeOrigin(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed === '*' || trimmed.includes('*')) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    // Disallow origins with paths/queries/fragments (except bare trailing slash)
    return null;
  }
  if (parsed.username || parsed.password) return null;
  return parsed.origin;
}

export function normalizeAllowedOrigins(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, 'INVALID_ORIGINS', 'allowedOrigins must be an array of origin strings');
  }
  if (input.length > 50) {
    throw new ApiError(400, 'INVALID_ORIGINS', 'allowedOrigins cannot exceed 50 entries');
  }
  const unique = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') {
      throw new ApiError(400, 'INVALID_ORIGINS', 'Every origin must be a string');
    }
    const normalized = normalizeOrigin(item);
    if (!normalized) {
      throw new ApiError(
        400,
        'INVALID_ORIGINS',
        `Invalid origin "${item}". Must be http(s)://host[:port] with no wildcard or path`,
      );
    }
    unique.add(normalized);
  }
  return Array.from(unique);
}

export function normalizeSiteTags(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, 'INVALID_TAGS', 'tags must be an array of strings');
  }
  if (input.length > 30) {
    throw new ApiError(400, 'INVALID_TAGS', 'tags cannot exceed 30 entries');
  }
  const unique = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') {
      throw new ApiError(400, 'INVALID_TAGS', 'Every tag must be a string');
    }
    const trimmed = item.trim();
    if (!TAG_RE.test(trimmed)) {
      throw new ApiError(
        400,
        'INVALID_TAGS',
        `Invalid tag "${trimmed}". Allowed: 1-24 alphanumeric, underscore, or hyphen characters`,
      );
    }
    unique.add(trimmed);
  }
  return Array.from(unique);
}

export function codePointLength(str: string): number {
  return Array.from(str).length;
}

export function normalizePlainText(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

export function containsControlCharacters(str: string, allowNewline: boolean): boolean {
  if (!allowNewline && str.includes('\n')) return true;
  return FORBIDDEN_CONTROL_RE.test(str);
}

export function containsHtmlOrScript(str: string): boolean {
  const cleaned = str.replace(ZERO_WIDTH_RE, '');
  return (
    HTML_TAG_RE.test(cleaned) ||
    HTML_COMMENT_RE.test(cleaned) ||
    DANGEROUS_SCHEME_RE.test(cleaned) ||
    EVENT_HANDLER_RE.test(cleaned)
  );
}

export function containsContactOrExternalLink(str: string): boolean {
  const cleaned = str.replace(ZERO_WIDTH_RE, '');
  return (
    URL_SCHEME_RE.test(cleaned) ||
    WWW_URL_RE.test(cleaned) ||
    DOMAIN_LINK_RE.test(cleaned) ||
    EMAIL_RE.test(cleaned) ||
    CN_PHONE_RE.test(cleaned) ||
    INTL_PHONE_RE.test(cleaned) ||
    IM_HANDLE_RE.test(cleaned)
  );
}

export function matchesBlockedWord(str: string, blockedWords: readonly string[]): boolean {
  if (blockedWords.length === 0) return false;
  const normalized = str.replace(ZERO_WIDTH_RE, '').toLowerCase();
  for (const word of blockedWords) {
    const needle = word.trim().toLowerCase();
    if (needle.length > 0 && normalized.includes(needle)) {
      return true;
    }
  }
  return false;
}

export function assertAllowedFields(
  obj: Record<string, unknown>,
  allowedFields: readonly string[],
): void {
  const allowed = new Set(allowedFields);
  const unknown = Object.keys(obj).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new ApiError(400, 'UNKNOWN_FIELDS', `Unexpected fields: ${unknown.join(', ')}`);
  }
}

export function isValidEntryStatus(value: string): value is EntryStatus {
  return (ENTRY_STATUSES as readonly string[]).includes(value);
}

export interface CursorPayload {
  createdAt: string;
  id: string;
  site?: string | null;
}

export function encodeCursor(payload: CursorPayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCursor(
  raw: string,
  expectedSite?: string | null,
): { createdAt: string; id: string } {
  if (!raw || raw.length > 512) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
  }
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(raw.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'string' ||
      parsed.createdAt.length === 0 ||
      parsed.id.length === 0
    ) {
      throw new Error('Malformed cursor payload');
    }
    if (expectedSite !== undefined && parsed.site !== expectedSite) {
      throw new Error('Cursor site mismatch');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new ApiError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
  }
}

export function parseLimit(
  raw: string | null,
  defaultLimit: number,
  maxLimit: number,
): number {
  if (raw === null || raw.trim() === '') return defaultLimit;
  if (!/^\d+$/.test(raw.trim())) {
    throw new ApiError(400, 'INVALID_LIMIT', `limit must be an integer between 1 and ${maxLimit}`);
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (parsed < 1) {
    throw new ApiError(400, 'INVALID_LIMIT', `limit must be an integer between 1 and ${maxLimit}`);
  }
  return Math.min(parsed, maxLimit);
}

/**
 * Escapes SQL LIKE wildcards so user search queries are matched literally.
 */
export function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * RFC 4180 CSV cell escaping + spreadsheet formula injection defense.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
