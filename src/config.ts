import type { Env, RuntimeConfig } from './types.js';
import { normalizeOrigin } from './validation.js';

export const SERVICE_VERSION = '1.0.0';
export const MAX_REQUEST_BODY_BYTES = 16 * 1024; // 16KB

function parsePositiveInt(value: string | undefined, fallback: number, min = 1, max = 1_000_000): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

function parseCommaList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function loadConfig(env: Env): RuntimeConfig {
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() || null;
  const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim() || null;
  const turnstileEnabled = Boolean(turnstileSiteKey && turnstileSecretKey);

  const adminAllowedOrigins = parseCommaList(env.ADMIN_ALLOWED_ORIGINS)
    .map((origin) => normalizeOrigin(origin))
    .filter((origin): origin is string => origin !== null);

  return {
    serviceVersion: SERVICE_VERSION,
    publicBaseUrl: (env.PUBLIC_BASE_URL?.trim() || 'https://api.example.com').replace(/\/+$/, ''),
    defaultAnonymousName: env.DEFAULT_ANONYMOUS_NAME?.trim() || '匿名',
    maxAuthorLength: parsePositiveInt(env.MAX_AUTHOR_LENGTH, 24, 1, 64),
    maxContentLength: parsePositiveInt(env.MAX_CONTENT_LENGTH, 300, 1, 2000),
    maxRequestBodyBytes: MAX_REQUEST_BODY_BYTES,
    maxPendingPerSite: parsePositiveInt(env.MAX_PENDING_PER_SITE, 200, 1, 100_000),
    rateLimits: {
      submit: {
        max: parsePositiveInt(env.RATE_LIMIT_SUBMIT_MAX, 5, 1, 10_000),
        windowSeconds: parsePositiveInt(env.RATE_LIMIT_SUBMIT_WINDOW_SECONDS, 600, 1, 86_400),
      },
      like: {
        max: parsePositiveInt(env.RATE_LIMIT_LIKE_MAX, 30, 1, 10_000),
        windowSeconds: parsePositiveInt(env.RATE_LIMIT_LIKE_WINDOW_SECONDS, 60, 1, 86_400),
      },
      report: {
        max: parsePositiveInt(env.RATE_LIMIT_REPORT_MAX, 10, 1, 10_000),
        windowSeconds: parsePositiveInt(env.RATE_LIMIT_REPORT_WINDOW_SECONDS, 600, 1, 86_400),
      },
    },
    duplicateWindowSeconds: parsePositiveInt(env.DUPLICATE_WINDOW_SECONDS, 600, 1, 86_400),
    reportDedupWindowSeconds: parsePositiveInt(env.REPORT_DEDUP_WINDOW_SECONDS, 86_400, 1, 2_592_000),
    reportAutoPendingThreshold: parsePositiveInt(env.REPORT_AUTO_PENDING_THRESHOLD, 5, 1, 1000),
    blockContactInfoDefault: parseBool(env.BLOCK_CONTACT_INFO_DEFAULT, true),
    publicCacheMaxAge: parsePositiveInt(env.PUBLIC_CACHE_MAX_AGE, 15, 0, 3600),
    turnstileEnabled,
    turnstileSiteKey,
    turnstileSecretKey,
    envBlockedWords: parseCommaList(env.BLOCKED_WORDS),
    adminAllowedOrigins,
  };
}
