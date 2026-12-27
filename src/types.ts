export type EntryStatus = 'pending' | 'approved' | 'rejected' | 'deleted';

export const ENTRY_STATUSES: readonly EntryStatus[] = [
  'pending',
  'approved',
  'rejected',
  'deleted',
] as const;

export interface Env {
  DB: D1Database;
  ADMIN_TOKEN?: string;
  IP_HASH_SALT?: string;
  FEISHU_WEBHOOK_URL?: string;
  FEISHU_WEBHOOK_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  BLOCKED_WORDS?: string;
  ADMIN_ALLOWED_ORIGINS?: string;
  PUBLIC_BASE_URL?: string;
  DEFAULT_ANONYMOUS_NAME?: string;
  MAX_AUTHOR_LENGTH?: string;
  MAX_CONTENT_LENGTH?: string;
  MAX_PENDING_PER_SITE?: string;
  RATE_LIMIT_SUBMIT_MAX?: string;
  RATE_LIMIT_SUBMIT_WINDOW_SECONDS?: string;
  RATE_LIMIT_LIKE_MAX?: string;
  RATE_LIMIT_LIKE_WINDOW_SECONDS?: string;
  RATE_LIMIT_REPORT_MAX?: string;
  RATE_LIMIT_REPORT_WINDOW_SECONDS?: string;
  DUPLICATE_WINDOW_SECONDS?: string;
  REPORT_DEDUP_WINDOW_SECONDS?: string;
  REPORT_AUTO_PENDING_THRESHOLD?: string;
  BLOCK_CONTACT_INFO_DEFAULT?: string;
  PUBLIC_CACHE_MAX_AGE?: string;
}

export interface RuntimeConfig {
  serviceVersion: string;
  publicBaseUrl: string;
  defaultAnonymousName: string;
  maxAuthorLength: number;
  maxContentLength: number;
  maxRequestBodyBytes: number;
  maxPendingPerSite: number;
  rateLimits: {
    submit: { max: number; windowSeconds: number };
    like: { max: number; windowSeconds: number };
    report: { max: number; windowSeconds: number };
  };
  duplicateWindowSeconds: number;
  reportDedupWindowSeconds: number;
  reportAutoPendingThreshold: number;
  blockContactInfoDefault: boolean;
  publicCacheMaxAge: number;
  turnstileEnabled: boolean;
  turnstileSiteKey: string | null;
  turnstileSecretKey: string | null;
  envBlockedWords: string[];
  adminAllowedOrigins: string[];
}

export interface SiteRecord {
  slug: string;
  name: string;
  enabled: boolean;
  allowedOrigins: string[];
  tags: string[];
  blockContactInfo: boolean;
  pendingLimit: number | null;
  anonymousName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SiteWithStats extends SiteRecord {
  stats: {
    pending: number;
    approved: number;
    rejected: number;
    deleted: number;
  };
}

export interface PublicEntry {
  id: string;
  author: string;
  tag: string | null;
  content: string;
  likes: number;
  createdAt: string;
}

export interface AdminEntry {
  id: string;
  site: string;
  siteName: string;
  author: string;
  tag: string | null;
  content: string;
  status: EntryStatus;
  likes: number;
  reportsCount: number;
  moderationReason: string | null;
  moderatedBy: string | null;
  moderatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: string;
  site: string | null;
  actor: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface BlockedWordRecord {
  id: string;
  site: string | null;
  word: string;
  createdAt: string;
}

export interface AppDependencies {
  now?: () => Date;
  fetchFn?: typeof fetch;
}
