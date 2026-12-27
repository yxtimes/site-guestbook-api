import type { AppDependencies, EntryStatus, Env, RuntimeConfig } from '../types.js';
import {
  ApiError,
  applyBaseSecurityHeaders,
  buildCorsHeaders,
  enforceCors,
  jsonResponse,
  preflightResponse,
  readJsonObjectBody,
  readOptionalJsonObjectBody,
  runWithCors,
} from '../http.js';
import {
  assertAllowedFields,
  assertValidSiteSlug,
  codePointLength,
  containsControlCharacters,
  decodeCursor,
  escapeCsvCell,
  isValidEntryStatus,
  normalizeAllowedOrigins,
  normalizePlainText,
  normalizeSiteTags,
  parseLimit,
} from '../validation.js';
import { constantTimeEqual } from '../crypto.js';
import {
  addBlockedWord,
  createSite,
  deleteBlockedWord,
  exportAdminEntries,
  getSiteBySlug,
  insertAuditLog,
  listAllSitesWithStats,
  listAuditLogs,
  listBlockedWords,
  listAdminEntries,
  updateEntryStatusByAdmin,
  updateSite,
} from '../db.js';

const CREATE_SITE_FIELDS = [
  'slug',
  'name',
  'enabled',
  'allowedOrigins',
  'tags',
  'blockContactInfo',
  'pendingLimit',
  'anonymousName',
] as const;

const UPDATE_SITE_FIELDS = [
  'name',
  'enabled',
  'allowedOrigins',
  'tags',
  'blockContactInfo',
  'pendingLimit',
  'anonymousName',
] as const;

const UPDATE_STATUS_FIELDS = ['status', 'reason', 'site'] as const;
const DELETE_ENTRY_FIELDS = ['reason'] as const;
const BLOCKED_WORD_FIELDS = ['word', 'site'] as const;

function getAdminAllowedOrigins(request: Request, config: RuntimeConfig): string[] {
  const selfOrigin = new URL(request.url).origin;
  return Array.from(new Set([selfOrigin, ...config.adminAllowedOrigins]));
}

export function handleAdminOptions(request: Request, config: RuntimeConfig): Response {
  const allowedOrigin = enforceCors(request, getAdminAllowedOrigins(request, config));
  return preflightResponse(
    allowedOrigin,
    'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Authorization, Content-Type',
  );
}

/**
 * Enforces admin CORS first (rejecting disallowed origins without ACAO), then
 * runs constant-time Bearer token auth and the handler inside runWithCors() so
 * allowed admin origins always receive CORS headers on both success and errors.
 */
async function withAdminAuth(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  handler: (corsHeaders: Record<string, string>) => Promise<Response>,
): Promise<Response> {
  const allowedOrigin = enforceCors(request, getAdminAllowedOrigins(request, config));
  const corsHeaders = buildCorsHeaders(allowedOrigin);

  return runWithCors(corsHeaders, async () => {
    // Never allow admin token in URL query string
    const url = new URL(request.url);
    for (const forbiddenParam of ['token', 'admin_token', 'access_token', 'auth']) {
      if (url.searchParams.has(forbiddenParam)) {
        throw new ApiError(
          400,
          'TOKEN_IN_QUERY_FORBIDDEN',
          'Admin token must be passed via Authorization: Bearer header, never in URL query string',
        );
      }
    }

    const configuredToken = env.ADMIN_TOKEN?.trim();
    if (!configuredToken) {
      throw new ApiError(503, 'ADMIN_NOT_CONFIGURED', 'Admin access is disabled');
    }

    const authHeader = request.headers.get('Authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match || !match[1]) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization Bearer token');
    }

    const providedToken = match[1].trim();
    const valid = await constantTimeEqual(providedToken, configuredToken);
    if (!valid) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Invalid admin token');
    }

    return handler(corsHeaders);
  });
}

function parseOptionalPendingLimit(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 100_000) {
    throw new ApiError(400, 'INVALID_PENDING_LIMIT', 'pendingLimit must be an integer between 1 and 100000 or null');
  }
  return raw;
}

function parseOptionalAnonymousName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_ANONYMOUS_NAME', 'anonymousName must be a string or null');
  }
  const normalized = normalizePlainText(raw);
  if (normalized.length === 0) return null;
  if (containsControlCharacters(normalized, false) || codePointLength(normalized) > 24) {
    throw new ApiError(400, 'INVALID_ANONYMOUS_NAME', 'anonymousName must be 1-24 plain characters');
  }
  return normalized;
}

function parseSiteName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_SITE_NAME', 'name must be a non-empty string');
  }
  const normalized = normalizePlainText(raw);
  if (normalized.length === 0 || codePointLength(normalized) > 80 || containsControlCharacters(normalized, false)) {
    throw new ApiError(400, 'INVALID_SITE_NAME', 'name must be 1-80 plain characters');
  }
  return normalized;
}

export async function handleAdminListSites(
  request: Request,
  env: Env,
  config: RuntimeConfig,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const sites = await listAllSitesWithStats(env.DB);
    return jsonResponse({ sites }, 200, corsHeaders, 'no-store');
  });
}

export async function handleAdminCreateSite(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const body = await readJsonObjectBody(request, { maxBytes: config.maxRequestBodyBytes, maxDepth: 4 });
    assertAllowedFields(body, CREATE_SITE_FIELDS);

    if (typeof body.slug !== 'string') {
      throw new ApiError(400, 'INVALID_SITE_SLUG', 'slug must be a string');
    }
    const slug = assertValidSiteSlug(body.slug.trim());

    // Prevent duplicate creation or overwriting an existing site
    const existing = await getSiteBySlug(env.DB, slug);
    if (existing) {
      throw new ApiError(409, 'SITE_ALREADY_EXISTS', `Site "${slug}" already exists`);
    }

    const name = parseSiteName(body.name);
    const enabled = body.enabled === undefined ? true : body.enabled;
    if (typeof enabled !== 'boolean') {
      throw new ApiError(400, 'INVALID_ENABLED', 'enabled must be a boolean');
    }

    const allowedOrigins =
      body.allowedOrigins === undefined ? [] : normalizeAllowedOrigins(body.allowedOrigins);
    const tags = body.tags === undefined ? [] : normalizeSiteTags(body.tags);

    const blockContactInfo =
      body.blockContactInfo === undefined ? config.blockContactInfoDefault : body.blockContactInfo;
    if (typeof blockContactInfo !== 'boolean') {
      throw new ApiError(400, 'INVALID_BLOCK_CONTACT_INFO', 'blockContactInfo must be a boolean');
    }

    const pendingLimit = parseOptionalPendingLimit(body.pendingLimit);
    const anonymousName = parseOptionalAnonymousName(body.anonymousName);
    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();

    const created = await createSite(env.DB, {
      slug,
      name,
      enabled,
      allowedOrigins,
      tags,
      blockContactInfo,
      pendingLimit,
      anonymousName,
      nowIso,
    });

    await insertAuditLog(env.DB, {
      siteId: created.slug,
      actor: 'admin',
      action: 'site_create',
      targetType: 'site',
      targetId: created.slug,
      detail: {
        name: created.name,
        enabled: created.enabled,
        allowedOrigins: created.allowedOrigins,
        tags: created.tags,
      },
      nowIso,
    });

    return jsonResponse({ site: created }, 201, corsHeaders, 'no-store');
  });
}

export async function handleAdminUpdateSite(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
  rawSlug: string,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const slug = assertValidSiteSlug(rawSlug);
    const existing = await getSiteBySlug(env.DB, slug);
    if (!existing) {
      throw new ApiError(404, 'SITE_NOT_FOUND', `Site "${slug}" not found`);
    }

    const body = await readJsonObjectBody(request, { maxBytes: config.maxRequestBodyBytes, maxDepth: 4 });
    assertAllowedFields(body, UPDATE_SITE_FIELDS);

    const name = body.name === undefined ? existing.name : parseSiteName(body.name);

    let enabled = existing.enabled;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        throw new ApiError(400, 'INVALID_ENABLED', 'enabled must be a boolean');
      }
      enabled = body.enabled;
    }

    const allowedOrigins =
      body.allowedOrigins === undefined
        ? existing.allowedOrigins
        : normalizeAllowedOrigins(body.allowedOrigins);

    const tags = body.tags === undefined ? existing.tags : normalizeSiteTags(body.tags);

    let blockContactInfo = existing.blockContactInfo;
    if (body.blockContactInfo !== undefined) {
      if (typeof body.blockContactInfo !== 'boolean') {
        throw new ApiError(400, 'INVALID_BLOCK_CONTACT_INFO', 'blockContactInfo must be a boolean');
      }
      blockContactInfo = body.blockContactInfo;
    }

    const pendingLimit =
      body.pendingLimit === undefined
        ? existing.pendingLimit
        : parseOptionalPendingLimit(body.pendingLimit);

    const anonymousName =
      body.anonymousName === undefined
        ? existing.anonymousName
        : parseOptionalAnonymousName(body.anonymousName);

    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();

    const updated = await updateSite(env.DB, {
      slug,
      name,
      enabled,
      allowedOrigins,
      tags,
      blockContactInfo,
      pendingLimit,
      anonymousName,
      nowIso,
    });

    if (!updated) {
      throw new ApiError(404, 'SITE_NOT_FOUND', `Site "${slug}" not found`);
    }

    await insertAuditLog(env.DB, {
      siteId: updated.slug,
      actor: 'admin',
      action: 'site_update',
      targetType: 'site',
      targetId: updated.slug,
      detail: {
        name: updated.name,
        enabled: updated.enabled,
        allowedOrigins: updated.allowedOrigins,
        tags: updated.tags,
        blockContactInfo: updated.blockContactInfo,
      },
      nowIso,
    });

    return jsonResponse({ site: updated }, 200, corsHeaders, 'no-store');
  });
}

async function resolveOptionalAdminSiteFilter(
  db: D1Database,
  rawSite: string | null,
): Promise<string | undefined> {
  const trimmed = rawSite?.trim();
  if (!trimmed) return undefined;
  const slug = assertValidSiteSlug(trimmed);
  const site = await getSiteBySlug(db, slug);
  if (!site) {
    throw new ApiError(404, 'SITE_NOT_FOUND', `Site "${slug}" not found`);
  }
  return site.slug;
}

function parseOptionalStatusFilter(rawStatus: string | null): EntryStatus | undefined {
  const trimmed = rawStatus?.trim();
  if (!trimmed || trimmed === 'all') return undefined;
  if (!isValidEntryStatus(trimmed)) {
    throw new ApiError(
      400,
      'INVALID_STATUS',
      'status must be one of pending, approved, rejected, deleted',
    );
  }
  return trimmed;
}

export async function handleAdminListGuestbook(
  request: Request,
  env: Env,
  config: RuntimeConfig,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const url = new URL(request.url);

    const siteId = await resolveOptionalAdminSiteFilter(env.DB, url.searchParams.get('site'));
    const status = parseOptionalStatusFilter(url.searchParams.get('status'));
    const q = url.searchParams.get('q')?.trim() || undefined;
    if (q && q.length > 100) {
      throw new ApiError(400, 'INVALID_QUERY', 'Search query cannot exceed 100 characters');
    }
    const limit = parseLimit(url.searchParams.get('limit'), 20, 100);
    const rawCursor = url.searchParams.get('cursor')?.trim();
    const cursor = rawCursor ? decodeCursor(rawCursor, siteId ?? null) : undefined;

    const { items, nextCursor } = await listAdminEntries(env.DB, {
      siteId,
      status,
      q,
      limit,
      cursor,
    });

    return jsonResponse({ items, nextCursor }, 200, corsHeaders, 'no-store');
  });
}

export async function handleAdminUpdateEntryStatus(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
  entryId: string,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const body = await readJsonObjectBody(request, { maxBytes: 8192, maxDepth: 3 });
    assertAllowedFields(body, UPDATE_STATUS_FIELDS);

    if (typeof body.status !== 'string' || !isValidEntryStatus(body.status)) {
      throw new ApiError(
        400,
        'INVALID_STATUS',
        'status must be one of pending, approved, rejected, deleted',
      );
    }

    let reason: string | null = null;
    if (body.reason !== undefined && body.reason !== null) {
      if (typeof body.reason !== 'string') {
        throw new ApiError(400, 'INVALID_REASON', 'reason must be a string');
      }
      const normalized = normalizePlainText(body.reason);
      if (containsControlCharacters(normalized, false) || codePointLength(normalized) > 200) {
        throw new ApiError(400, 'INVALID_REASON', 'reason must be up to 200 plain characters');
      }
      reason = normalized.length > 0 ? normalized : null;
    }

    let siteFilter: string | undefined;
    if (body.site !== undefined && body.site !== null && body.site !== '') {
      if (typeof body.site !== 'string') {
        throw new ApiError(400, 'INVALID_SITE_SLUG', 'site must be a string');
      }
      siteFilter = assertValidSiteSlug(body.site.trim());
    }

    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
    const result = await updateEntryStatusByAdmin(env.DB, {
      entryId,
      siteId: siteFilter,
      status: body.status,
      reason,
      nowIso,
    });

    if (!result) {
      throw new ApiError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
    }

    await insertAuditLog(env.DB, {
      siteId: result.entry.site,
      actor: 'admin',
      action: 'entry_status_change',
      targetType: 'guestbook_entry',
      targetId: result.entry.id,
      detail: {
        fromStatus: result.previousStatus,
        toStatus: result.entry.status,
        reason,
      },
      nowIso,
    });

    return jsonResponse({ entry: result.entry }, 200, corsHeaders, 'no-store');
  });
}

export async function handleAdminDeleteEntry(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
  entryId: string,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const url = new URL(request.url);
    const rawSite = url.searchParams.get('site')?.trim();
    const siteFilter = rawSite ? assertValidSiteSlug(rawSite) : undefined;

    let reason = '管理员删除';
    const contentType = request.headers.get('Content-Type') ?? '';
    const contentLength = request.headers.get('Content-Length');
    if (contentType.toLowerCase().includes('application/json') && contentLength !== '0') {
      const body = await readOptionalJsonObjectBody(request, {
        maxBytes: 4096,
        maxDepth: 2,
        requireContentType: true,
      });
      if (body) {
        assertAllowedFields(body, DELETE_ENTRY_FIELDS);
        if (body.reason !== undefined && body.reason !== null) {
          if (typeof body.reason !== 'string') {
            throw new ApiError(400, 'INVALID_REASON', 'reason must be a string');
          }
          const normalized = normalizePlainText(body.reason);
          if (containsControlCharacters(normalized, false) || codePointLength(normalized) > 200) {
            throw new ApiError(400, 'INVALID_REASON', 'reason must be up to 200 plain characters');
          }
          if (normalized.length > 0) {
            reason = normalized;
          }
        }
      }
    }

    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
    const result = await updateEntryStatusByAdmin(env.DB, {
      entryId,
      siteId: siteFilter,
      status: 'deleted',
      reason,
      nowIso,
    });

    if (!result) {
      throw new ApiError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
    }

    await insertAuditLog(env.DB, {
      siteId: result.entry.site,
      actor: 'admin',
      action: 'entry_delete',
      targetType: 'guestbook_entry',
      targetId: result.entry.id,
      detail: { fromStatus: result.previousStatus, reason },
      nowIso,
    });

    return jsonResponse({ id: result.entry.id, status: 'deleted', deleted: true }, 200, corsHeaders, 'no-store');
  });
}

export async function handleAdminExport(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const url = new URL(request.url);

    const format = (url.searchParams.get('format')?.trim() || 'csv').toLowerCase();
    if (format !== 'csv') {
      throw new ApiError(400, 'INVALID_FORMAT', 'Only format=csv is supported');
    }

    const siteId = await resolveOptionalAdminSiteFilter(env.DB, url.searchParams.get('site'));
    const status = parseOptionalStatusFilter(url.searchParams.get('status'));
    const q = url.searchParams.get('q')?.trim() || undefined;
    if (q && q.length > 100) {
      throw new ApiError(400, 'INVALID_QUERY', 'Search query cannot exceed 100 characters');
    }

    const entries = await exportAdminEntries(env.DB, { siteId, status, q });

    const headerRow = [
      'id',
      'site',
      'siteName',
      'author',
      'tag',
      'content',
      'status',
      'likes',
      'reportsCount',
      'createdAt',
      'updatedAt',
      'moderationReason',
    ].join(',');

    const lines = [headerRow];
    for (const e of entries) {
      lines.push(
        [
          escapeCsvCell(e.id),
          escapeCsvCell(e.site),
          escapeCsvCell(e.siteName),
          escapeCsvCell(e.author),
          escapeCsvCell(e.tag ?? ''),
          escapeCsvCell(e.content),
          escapeCsvCell(e.status),
          escapeCsvCell(e.likes),
          escapeCsvCell(e.reportsCount),
          escapeCsvCell(e.createdAt),
          escapeCsvCell(e.updatedAt),
          escapeCsvCell(e.moderationReason ?? ''),
        ].join(','),
      );
    }

    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
    await insertAuditLog(env.DB, {
      siteId: siteId ?? null,
      actor: 'admin',
      action: 'export_csv',
      targetType: 'guestbook_export',
      targetId: siteId ?? 'all',
      detail: { status: status ?? 'all', q: q ?? null, rowCount: entries.length },
      nowIso,
    });

    const csvContent = `\uFEFF${lines.join('\r\n')}\r\n`;
    const filename = `guestbook-${siteId ?? 'all'}.csv`;

    const headers = new Headers();
    headers.set('Content-Type', 'text/csv; charset=utf-8');
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
    headers.set('Cache-Control', 'no-store');
    applyBaseSecurityHeaders(headers);
    for (const [key, value] of Object.entries(corsHeaders)) {
      headers.set(key, value);
    }

    return new Response(csvContent, { status: 200, headers });
  });
}

export async function handleAdminListAudit(
  request: Request,
  env: Env,
  config: RuntimeConfig,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const url = new URL(request.url);
    const siteId = await resolveOptionalAdminSiteFilter(env.DB, url.searchParams.get('site'));
    const limit = parseLimit(url.searchParams.get('limit'), 50, 200);
    const logs = await listAuditLogs(env.DB, { siteId, limit });
    return jsonResponse({ items: logs }, 200, corsHeaders, 'no-store');
  });
}

export async function handleAdminListBlockedWords(
  request: Request,
  env: Env,
  config: RuntimeConfig,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const url = new URL(request.url);
    const siteId = await resolveOptionalAdminSiteFilter(env.DB, url.searchParams.get('site'));
    const items = await listBlockedWords(env.DB, siteId);
    return jsonResponse({ items }, 200, corsHeaders, 'no-store');
  });
}

export async function handleAdminAddBlockedWord(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const body = await readJsonObjectBody(request, { maxBytes: 4096, maxDepth: 2 });
    assertAllowedFields(body, BLOCKED_WORD_FIELDS);

    if (typeof body.word !== 'string') {
      throw new ApiError(400, 'INVALID_WORD', 'word must be a non-empty string');
    }
    const word = normalizePlainText(body.word);
    if (word.length === 0 || codePointLength(word) > 64 || containsControlCharacters(word, false)) {
      throw new ApiError(400, 'INVALID_WORD', 'word must be 1-64 plain characters');
    }

    let siteId: string | null = null;
    if (body.site !== undefined && body.site !== null && body.site !== '') {
      if (typeof body.site !== 'string') {
        throw new ApiError(400, 'INVALID_SITE_SLUG', 'site must be a string or null');
      }
      const slug = assertValidSiteSlug(body.site.trim());
      const site = await getSiteBySlug(env.DB, slug);
      if (!site) {
        throw new ApiError(404, 'SITE_NOT_FOUND', `Site "${slug}" not found`);
      }
      siteId = site.slug;
    }

    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
    try {
      const created = await addBlockedWord(env.DB, { siteId, word, nowIso });
      await insertAuditLog(env.DB, {
        siteId,
        actor: 'admin',
        action: 'blocked_word_add',
        targetType: 'blocked_word',
        targetId: created.id,
        detail: { site: siteId ?? 'global' },
        nowIso,
      });
      return jsonResponse({ item: created }, 201, corsHeaders, 'no-store');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('unique')) {
        throw new ApiError(409, 'BLOCKED_WORD_EXISTS', '该屏蔽词已存在');
      }
      throw err;
    }
  });
}

export async function handleAdminDeleteBlockedWord(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
  wordId: string,
): Promise<Response> {
  return withAdminAuth(request, env, config, async (corsHeaders) => {
    const deleted = await deleteBlockedWord(env.DB, wordId);
    if (!deleted) {
      throw new ApiError(404, 'BLOCKED_WORD_NOT_FOUND', 'Blocked word not found');
    }
    const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
    await insertAuditLog(env.DB, {
      siteId: deleted.site,
      actor: 'admin',
      action: 'blocked_word_delete',
      targetType: 'blocked_word',
      targetId: deleted.id,
      detail: { site: deleted.site ?? 'global' },
      nowIso,
    });
    return jsonResponse({ id: deleted.id, deleted: true }, 200, corsHeaders, 'no-store');
  });
}
