import type { AppDependencies, Env, RuntimeConfig, SiteRecord } from '../types.js';
import {
  ApiError,
  buildCorsHeaders,
  enforceCors,
  extractClientIp,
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
  containsContactOrExternalLink,
  containsControlCharacters,
  containsHtmlOrScript,
  decodeCursor,
  matchesBlockedWord,
  normalizePlainText,
  parseLimit,
} from '../validation.js';
import {
  constantTimeEqual,
  generateDeleteToken,
  generateId,
  hashClientIp,
  sha256Hex,
} from '../crypto.js';
import {
  countPendingEntriesForSite,
  createPendingEntry,
  getBlockedWordsForSite,
  getEnabledSiteBySlug,
  getEntryForAuthorDelete,
  hasRecentDuplicateSubmission,
  incrementApprovedEntryLikes,
  listPublicApprovedEntries,
  markEntryDeletedByAuthor,
  pingDatabase,
  recordReportForApprovedEntry,
} from '../db.js';
import { checkAndConsumeRateLimit } from '../rateLimit.js';
import { verifyTurnstileIfEnabled } from '../turnstile.js';
import { notifyFeishuPendingEntry, notifyFeishuPendingQueueFull } from '../notify.js';

const SUBMIT_ALLOWED_FIELDS = [
  'author',
  'tag',
  'content',
  'website',
  'turnstileToken',
] as const;

const REPORT_ALLOWED_FIELDS = ['reason'] as const;
const DELETE_ALLOWED_FIELDS = ['deleteToken'] as const;

function requireIpHashSalt(env: Env): string {
  const salt = env.IP_HASH_SALT?.trim();
  if (!salt) {
    throw new ApiError(503, 'SERVICE_MISCONFIGURED', 'Service is temporarily unavailable');
  }
  return salt;
}

async function resolvePublicSiteAndCors(
  request: Request,
  env: Env,
  rawSiteSlug: string,
): Promise<{ site: SiteRecord; corsHeaders: Record<string, string>; allowedOrigin: string | null }> {
  const slug = assertValidSiteSlug(rawSiteSlug);
  const site = await getEnabledSiteBySlug(env.DB, slug);
  if (!site) {
    throw new ApiError(404, 'SITE_NOT_FOUND', 'Site not found or disabled');
  }
  const allowedOrigin = enforceCors(request, site.allowedOrigins);
  return { site, corsHeaders: buildCorsHeaders(allowedOrigin), allowedOrigin };
}

export async function handleHealthz(
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
): Promise<Response> {
  try {
    await pingDatabase(env.DB);
  } catch {
    throw new ApiError(503, 'UNHEALTHY', 'Database dependency unavailable');
  }
  const now = (deps.now ? deps.now() : new Date()).toISOString();
  return jsonResponse(
    {
      status: 'ok',
      service: 'site-guestbook-api',
      version: config.serviceVersion,
      timestamp: now,
    },
    200,
    {},
    'no-store',
  );
}

export async function handlePublicSiteOptions(
  request: Request,
  env: Env,
  rawSiteSlug: string,
): Promise<Response> {
  const { allowedOrigin } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  return preflightResponse(
    allowedOrigin,
    'GET, POST, DELETE, OPTIONS',
    'Content-Type, X-Delete-Token',
  );
}

export async function handleGetSiteMeta(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  rawSiteSlug: string,
): Promise<Response> {
  const { site, corsHeaders } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  const cacheHeader =
    config.publicCacheMaxAge > 0 ? `public, max-age=${config.publicCacheMaxAge}` : 'no-store';

  return jsonResponse(
    {
      site: site.slug,
      name: site.name,
      enabled: site.enabled,
      tags: site.tags,
      anonymousName: site.anonymousName ?? config.defaultAnonymousName,
      limits: {
        maxAuthorLength: config.maxAuthorLength,
        maxContentLength: config.maxContentLength,
      },
      turnstile: {
        enabled: config.turnstileEnabled,
        siteKey: config.turnstileEnabled ? config.turnstileSiteKey : null,
      },
    },
    200,
    corsHeaders,
    cacheHeader,
  );
}

export async function handleListPublicGuestbook(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  rawSiteSlug: string,
): Promise<Response> {
  const { site, corsHeaders } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  return runWithCors(corsHeaders, async () => {
    const url = new URL(request.url);
    const limit = parseLimit(url.searchParams.get('limit'), 20, 50);

    const rawTag = url.searchParams.get('tag')?.trim() || undefined;
    if (rawTag !== undefined && rawTag.length > 24) {
      throw new ApiError(400, 'INVALID_TAG', 'Invalid tag parameter');
    }

    const rawCursor = url.searchParams.get('cursor')?.trim();
    const cursor = rawCursor ? decodeCursor(rawCursor, site.slug) : undefined;

    const { items, nextCursor } = await listPublicApprovedEntries(env.DB, {
      siteId: site.slug,
      limit,
      tag: rawTag,
      cursor,
    });

    const cacheHeader =
      config.publicCacheMaxAge > 0 ? `public, max-age=${config.publicCacheMaxAge}` : 'no-store';

    return jsonResponse({ items, nextCursor }, 200, corsHeaders, cacheHeader);
  });
}

export async function handleCreateGuestbookEntry(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  ctx: ExecutionContext,
  deps: AppDependencies,
  rawSiteSlug: string,
): Promise<Response> {
  const { site, corsHeaders } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  return runWithCors(corsHeaders, async () => {
    const ipHashSalt = requireIpHashSalt(env);

    const body = await readJsonObjectBody(request, {
      maxBytes: config.maxRequestBodyBytes,
      maxDepth: 3,
      requireContentType: true,
    });

    assertAllowedFields(body, SUBMIT_ALLOWED_FIELDS);

    for (const field of SUBMIT_ALLOWED_FIELDS) {
      const value = body[field];
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new ApiError(400, 'INVALID_FIELD_TYPE', `Field "${field}" must be a string`);
      }
    }

    const website = typeof body.website === 'string' ? body.website.trim() : '';
    if (website.length > 0) {
      throw new ApiError(422, 'SPAM_DETECTED', '提交未通过校验');
    }

    const nowDate = deps.now ? deps.now() : new Date();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const clientIp = extractClientIp(request);
    const ipHash = await hashClientIp(ipHashSalt, site.slug, clientIp);

    // Enforce per-site + IP hash rate limit for submissions
    await checkAndConsumeRateLimit(
      env.DB,
      site.slug,
      ipHash,
      'submit',
      config.rateLimits.submit,
      nowMs,
    );

    // Validate author
    const rawAuthor = typeof body.author === 'string' ? normalizePlainText(body.author) : '';
    let author: string;
    if (rawAuthor.length === 0) {
      author = site.anonymousName ?? config.defaultAnonymousName;
    } else {
      if (containsControlCharacters(rawAuthor, false)) {
        throw new ApiError(422, 'INVALID_AUTHOR', '昵称包含不允许的控制字符');
      }
      if (codePointLength(rawAuthor) > config.maxAuthorLength) {
        throw new ApiError(
          422,
          'AUTHOR_TOO_LONG',
          `昵称不能超过 ${config.maxAuthorLength} 个字符`,
        );
      }
      if (containsHtmlOrScript(rawAuthor)) {
        throw new ApiError(422, 'DISALLOWED_CONTENT', '昵称包含不允许的 HTML 或脚本内容');
      }
      author = rawAuthor;
    }

    // Validate tag against site's allowed tags
    const rawTag = typeof body.tag === 'string' ? body.tag.trim() : '';
    let tag: string | null = null;
    if (rawTag.length > 0) {
      if (site.tags.length === 0 || !site.tags.includes(rawTag)) {
        throw new ApiError(400, 'INVALID_TAG', '标签不在当前站点允许的列表中');
      }
      tag = rawTag;
    }

    // Validate content
    const rawContent = typeof body.content === 'string' ? normalizePlainText(body.content) : '';
    if (rawContent.length === 0) {
      throw new ApiError(422, 'CONTENT_REQUIRED', '留言内容不能为空');
    }
    if (containsControlCharacters(rawContent, true)) {
      throw new ApiError(422, 'INVALID_CONTENT', '留言内容包含不允许的控制字符');
    }
    if (codePointLength(rawContent) > config.maxContentLength) {
      throw new ApiError(
        422,
        'CONTENT_TOO_LONG',
        `留言内容不能超过 ${config.maxContentLength} 个字符`,
      );
    }
    if (containsHtmlOrScript(rawContent)) {
      throw new ApiError(422, 'DISALLOWED_CONTENT', '留言内容不能包含 HTML 标签或脚本');
    }

    // Contact info / external link check
    if (site.blockContactInfo) {
      if (containsContactOrExternalLink(rawContent) || containsContactOrExternalLink(author)) {
        throw new ApiError(
          422,
          'DISALLOWED_CONTENT',
          '内容包含不允许的外链或联系方式，请修改后重试',
        );
      }
    }

    // Configurable blocked words check (env + DB global/site-specific)
    const dbBlockedWords = await getBlockedWordsForSite(env.DB, site.slug);
    const allBlockedWords =
      config.envBlockedWords.length > 0
        ? [...config.envBlockedWords, ...dbBlockedWords]
        : dbBlockedWords;
    if (
      matchesBlockedWord(rawContent, allBlockedWords) ||
      matchesBlockedWord(author, allBlockedWords)
    ) {
      throw new ApiError(422, 'CONTENT_NOT_ALLOWED', '内容未通过自动安全检查，请修改后重试');
    }

    // Optional Turnstile verification
    const turnstileToken =
      typeof body.turnstileToken === 'string' ? body.turnstileToken : undefined;
    await verifyTurnstileIfEnabled(config, turnstileToken, clientIp, deps.fetchFn);

    // Duplicate submission suppression (same site + IP hash + normalized content within window)
    const contentHash = await sha256Hex(rawContent.toLowerCase());
    const dupSinceIso = new Date(nowMs - config.duplicateWindowSeconds * 1000).toISOString();
    const isDuplicate = await hasRecentDuplicateSubmission(
      env.DB,
      site.slug,
      ipHash,
      contentHash,
      dupSinceIso,
    );
    if (isDuplicate) {
      throw new ApiError(409, 'DUPLICATE_SUBMISSION', '请勿在短时间内重复提交相同留言');
    }

    // Per-site pending queue limit
    const pendingLimit = site.pendingLimit ?? config.maxPendingPerSite;
    const pendingCount = await countPendingEntriesForSite(env.DB, site.slug);
    if (pendingCount >= pendingLimit) {
      ctx.waitUntil(
        notifyFeishuPendingQueueFull(
          env,
          config,
          {
            siteSlug: site.slug,
            siteName: site.name,
            pendingCount,
            limit: pendingLimit,
            timestamp: nowIso,
          },
          deps.fetchFn,
          nowMs,
        ),
      );
      throw new ApiError(
        503,
        'PENDING_QUEUE_FULL',
        '当前站点待审核留言已达上限，请稍后再试',
        { 'Retry-After': '300' },
      );
    }

    // Create entry (ALWAYS pending; never directly approved)
    const entryId = generateId('gb');
    const deleteToken = generateDeleteToken();
    const deleteTokenHash = await sha256Hex(deleteToken);

    await createPendingEntry(env.DB, {
      id: entryId,
      siteId: site.slug,
      author,
      tag,
      content: rawContent,
      contentHash,
      ipHash,
      deleteTokenHash,
      nowIso,
    });

    ctx.waitUntil(
      notifyFeishuPendingEntry(
        env,
        config,
        {
          siteSlug: site.slug,
          siteName: site.name,
          entryId,
          author,
          tag,
          content: rawContent,
          createdAt: nowIso,
        },
        deps.fetchFn,
        nowMs,
      ),
    );

    return jsonResponse(
      {
        id: entryId,
        status: 'pending',
        message: '已提交，审核后显示',
        deleteToken,
      },
      201,
      corsHeaders,
      'no-store',
    );
  });
}

export async function handleLikeEntry(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
  rawSiteSlug: string,
  entryId: string,
): Promise<Response> {
  const { site, corsHeaders } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  return runWithCors(corsHeaders, async () => {
    const ipHashSalt = requireIpHashSalt(env);

    const nowDate = deps.now ? deps.now() : new Date();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const clientIp = extractClientIp(request);
    const ipHash = await hashClientIp(ipHashSalt, site.slug, clientIp);

    await checkAndConsumeRateLimit(env.DB, site.slug, ipHash, 'like', config.rateLimits.like, nowMs);

    const updated = await incrementApprovedEntryLikes(env.DB, site.slug, entryId, nowIso);
    if (!updated) {
      throw new ApiError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
    }

    return jsonResponse({ id: updated.id, likes: updated.likes }, 200, corsHeaders, 'no-store');
  });
}

export async function handleReportEntry(
  request: Request,
  env: Env,
  config: RuntimeConfig,
  deps: AppDependencies,
  rawSiteSlug: string,
  entryId: string,
): Promise<Response> {
  const { site, corsHeaders } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  return runWithCors(corsHeaders, async () => {
    const ipHashSalt = requireIpHashSalt(env);

    let reason: string | null = null;
    const contentType = request.headers.get('Content-Type') ?? '';
    const contentLength = request.headers.get('Content-Length');
    const hasJsonBody =
      contentType.toLowerCase().includes('application/json') && contentLength !== '0';

    if (hasJsonBody) {
      const body = await readOptionalJsonObjectBody(request, {
        maxBytes: 4096,
        maxDepth: 2,
        requireContentType: true,
      });
      if (body) {
        assertAllowedFields(body, REPORT_ALLOWED_FIELDS);
        if (body.reason !== undefined && body.reason !== null) {
          if (typeof body.reason !== 'string') {
            throw new ApiError(400, 'INVALID_FIELD_TYPE', 'Field "reason" must be a string');
          }
          const normalized = normalizePlainText(body.reason);
          if (containsControlCharacters(normalized, false)) {
            throw new ApiError(422, 'INVALID_REASON', '举报原因包含不允许的控制字符');
          }
          if (codePointLength(normalized) > 200) {
            throw new ApiError(422, 'REASON_TOO_LONG', '举报原因不能超过 200 个字符');
          }
          reason = normalized.length > 0 ? normalized : null;
        }
      }
    }

    const nowDate = deps.now ? deps.now() : new Date();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const clientIp = extractClientIp(request);
    const ipHash = await hashClientIp(ipHashSalt, site.slug, clientIp);

    await checkAndConsumeRateLimit(
      env.DB,
      site.slug,
      ipHash,
      'report',
      config.rateLimits.report,
      nowMs,
    );

    const dedupSinceIso = new Date(nowMs - config.reportDedupWindowSeconds * 1000).toISOString();
    const result = await recordReportForApprovedEntry(env.DB, {
      siteId: site.slug,
      entryId,
      ipHash,
      reason,
      dedupSinceIso,
      autoPendingThreshold: config.reportAutoPendingThreshold,
      nowIso,
    });

    if (!result.found) {
      throw new ApiError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
    }

    return jsonResponse(
      { accepted: true, message: '已收到举报，我们将尽快复核' },
      202,
      corsHeaders,
      'no-store',
    );
  });
}

export async function handleAuthorDeleteEntry(
  request: Request,
  env: Env,
  deps: AppDependencies,
  rawSiteSlug: string,
  entryId: string,
): Promise<Response> {
  const { site, corsHeaders } = await resolvePublicSiteAndCors(request, env, rawSiteSlug);
  return runWithCors(corsHeaders, async () => {
    // Extract deleteToken from X-Delete-Token header (primary) or JSON body (fallback)
    let deleteToken = request.headers.get('X-Delete-Token')?.trim() ?? '';
    if (!deleteToken) {
      const contentType = request.headers.get('Content-Type') ?? '';
      if (contentType.toLowerCase().includes('application/json')) {
        const body = await readOptionalJsonObjectBody(request, {
          maxBytes: 4096,
          maxDepth: 2,
          requireContentType: true,
        });
        if (body) {
          assertAllowedFields(body, DELETE_ALLOWED_FIELDS);
          if (typeof body.deleteToken === 'string') {
            deleteToken = body.deleteToken.trim();
          }
        }
      }
    }

    if (!deleteToken) {
      throw new ApiError(401, 'MISSING_DELETE_TOKEN', '缺少删除凭证（X-Delete-Token）');
    }

    // Strictly scoped to this site: cross-site entry IDs return 404
    const entry = await getEntryForAuthorDelete(env.DB, site.slug, entryId);
    if (!entry) {
      throw new ApiError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
    }

    const providedHash = await sha256Hex(deleteToken);
    const matched = await constantTimeEqual(providedHash, entry.deleteTokenHash);
    if (!matched) {
      throw new ApiError(403, 'INVALID_DELETE_TOKEN', '删除凭证无效');
    }

    // Idempotent soft delete
    if (entry.status !== 'deleted') {
      const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
      await markEntryDeletedByAuthor(env.DB, site.slug, entry.id, nowIso);
    }

    return jsonResponse(
      { id: entry.id, status: 'deleted', deleted: true },
      200,
      corsHeaders,
      'no-store',
    );
  });
}
