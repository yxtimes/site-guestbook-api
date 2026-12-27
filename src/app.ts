import type { AppDependencies, Env } from './types.js';
import { loadConfig } from './config.js';
import { ApiError, errorResponse } from './http.js';
import {
  handleAuthorDeleteEntry,
  handleCreateGuestbookEntry,
  handleGetSiteMeta,
  handleHealthz,
  handleLikeEntry,
  handleListPublicGuestbook,
  handlePublicSiteOptions,
  handleReportEntry,
} from './handlers/public.js';
import {
  handleAdminAddBlockedWord,
  handleAdminCreateSite,
  handleAdminDeleteBlockedWord,
  handleAdminDeleteEntry,
  handleAdminExport,
  handleAdminListAudit,
  handleAdminListBlockedWords,
  handleAdminListGuestbook,
  handleAdminListSites,
  handleAdminOptions,
  handleAdminUpdateEntryStatus,
  handleAdminUpdateSite,
} from './handlers/admin.js';
import { renderAdminPage } from './adminPage.js';

function decodePathSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ApiError(400, 'INVALID_PATH', 'Malformed URL path encoding');
  }
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  deps: AppDependencies = {},
): Promise<Response> {
  const config = loadConfig(env);
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  try {
    // Health endpoint (no site context required; supports GET and HEAD)
    if (pathname === '/healthz') {
      if (method !== 'GET' && method !== 'HEAD') {
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }
      const res = await handleHealthz(env, config, deps);
      return method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    // Admin UI shell (noindex, no guestbook data embedded; supports GET and HEAD)
    if (pathname === '/admin' || pathname === '/admin/') {
      if (method !== 'GET' && method !== 'HEAD') {
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }
      const res = renderAdminPage();
      return method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    // Admin API routes: /v1/admin/...
    if (pathname.startsWith('/v1/admin/')) {
      if (method === 'OPTIONS') {
        return handleAdminOptions(request, config);
      }

      if (pathname === '/v1/admin/sites') {
        if (method === 'GET') return await handleAdminListSites(request, env, config);
        if (method === 'POST') return await handleAdminCreateSite(request, env, config, deps);
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      const adminSiteMatch = /^\/v1\/admin\/sites\/([^/]+)$/.exec(pathname);
      if (adminSiteMatch) {
        const slug = decodePathSegment(adminSiteMatch[1]!);
        if (method === 'PATCH' || method === 'PUT') {
          return await handleAdminUpdateSite(request, env, config, deps, slug);
        }
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      if (pathname === '/v1/admin/guestbook') {
        if (method === 'GET') return await handleAdminListGuestbook(request, env, config);
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      const adminStatusMatch = /^\/v1\/admin\/guestbook\/([^/]+)\/status$/.exec(pathname);
      if (adminStatusMatch) {
        const entryId = decodePathSegment(adminStatusMatch[1]!);
        if (method === 'POST') {
          return await handleAdminUpdateEntryStatus(request, env, config, deps, entryId);
        }
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      const adminDeleteMatch = /^\/v1\/admin\/guestbook\/([^/]+)$/.exec(pathname);
      if (adminDeleteMatch) {
        const entryId = decodePathSegment(adminDeleteMatch[1]!);
        if (method === 'DELETE') {
          return await handleAdminDeleteEntry(request, env, config, deps, entryId);
        }
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      if (pathname === '/v1/admin/export') {
        if (method === 'GET') return await handleAdminExport(request, env, config, deps);
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      if (pathname === '/v1/admin/audit') {
        if (method === 'GET') return await handleAdminListAudit(request, env, config);
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      if (pathname === '/v1/admin/blocked-words') {
        if (method === 'GET') return await handleAdminListBlockedWords(request, env, config);
        if (method === 'POST') return await handleAdminAddBlockedWord(request, env, config, deps);
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      const blockedWordDeleteMatch = /^\/v1\/admin\/blocked-words\/([^/]+)$/.exec(pathname);
      if (blockedWordDeleteMatch) {
        const wordId = decodePathSegment(blockedWordDeleteMatch[1]!);
        if (method === 'DELETE') {
          return await handleAdminDeleteBlockedWord(request, env, config, deps, wordId);
        }
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      }

      throw new ApiError(404, 'NOT_FOUND', 'Endpoint not found');
    }

    // Explicitly reject missing-site public routes (NEVER fallback to default site)
    if (pathname === '/v1/guestbook' || pathname === '/v1/sites' || pathname === '/v1/sites/') {
      throw new ApiError(400, 'SITE_REQUIRED', 'Explicit site slug is required in /v1/sites/{site}/...');
    }

    // Public site-scoped routes: /v1/sites/{site}/...
    const siteMetaMatch = /^\/v1\/sites\/([^/]+)\/meta$/.exec(pathname);
    if (siteMetaMatch) {
      const siteSlug = decodePathSegment(siteMetaMatch[1]!);
      if (method === 'OPTIONS') return await handlePublicSiteOptions(request, env, siteSlug);
      if (method === 'GET') return await handleGetSiteMeta(request, env, config, siteSlug);
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }

    const siteGuestbookMatch = /^\/v1\/sites\/([^/]+)\/guestbook$/.exec(pathname);
    if (siteGuestbookMatch) {
      const siteSlug = decodePathSegment(siteGuestbookMatch[1]!);
      if (method === 'OPTIONS') return await handlePublicSiteOptions(request, env, siteSlug);
      if (method === 'GET') {
        return await handleListPublicGuestbook(request, env, config, siteSlug);
      }
      if (method === 'POST') {
        return await handleCreateGuestbookEntry(request, env, config, ctx, deps, siteSlug);
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }

    const siteLikeMatch = /^\/v1\/sites\/([^/]+)\/guestbook\/([^/]+)\/like$/.exec(pathname);
    if (siteLikeMatch) {
      const siteSlug = decodePathSegment(siteLikeMatch[1]!);
      const entryId = decodePathSegment(siteLikeMatch[2]!);
      if (method === 'OPTIONS') return await handlePublicSiteOptions(request, env, siteSlug);
      if (method === 'POST') {
        return await handleLikeEntry(request, env, config, deps, siteSlug, entryId);
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }

    const siteReportMatch = /^\/v1\/sites\/([^/]+)\/guestbook\/([^/]+)\/report$/.exec(pathname);
    if (siteReportMatch) {
      const siteSlug = decodePathSegment(siteReportMatch[1]!);
      const entryId = decodePathSegment(siteReportMatch[2]!);
      if (method === 'OPTIONS') return await handlePublicSiteOptions(request, env, siteSlug);
      if (method === 'POST') {
        return await handleReportEntry(request, env, config, deps, siteSlug, entryId);
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }

    const siteDeleteMatch = /^\/v1\/sites\/([^/]+)\/guestbook\/([^/]+)$/.exec(pathname);
    if (siteDeleteMatch) {
      const siteSlug = decodePathSegment(siteDeleteMatch[1]!);
      const entryId = decodePathSegment(siteDeleteMatch[2]!);
      if (method === 'OPTIONS') return await handlePublicSiteOptions(request, env, siteSlug);
      if (method === 'DELETE') {
        return await handleAuthorDeleteEntry(request, env, deps, siteSlug, entryId);
      }
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }

    // Reject empty site segment like /v1/sites//meta or /v1/sites//guestbook
    if (pathname.startsWith('/v1/sites//')) {
      throw new ApiError(400, 'SITE_REQUIRED', 'Site slug cannot be empty');
    }

    throw new ApiError(404, 'NOT_FOUND', 'Endpoint not found');
  } catch (err) {
    if (err instanceof ApiError) {
      return errorResponse(err.status, err.code, err.message, err.headers);
    }
    // Never leak internal error messages, stack traces, or secrets to clients.
    return errorResponse(500, 'INTERNAL_ERROR', 'Internal server error');
  }
}
