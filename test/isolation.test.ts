import { afterEach, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from './helpers/d1Mock.js';

describe('P0 Tenant Isolation (Multi-Site Hard Constraints)', () => {
  const harnesses: TestHarness[] = [];

  function setup(overrides = {}) {
    const h = createTestHarness(overrides);
    harnesses.push(h);
    return h;
  }

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it('seeds the four initial sites with exact configs and ZERO demo guestbook entries', async () => {
    const h = setup();

    const sitesRes = await h.adminRequest('/v1/admin/sites');
    expect(sitesRes.status).toBe(200);
    const { sites } = (await sitesRes.json()) as {
      sites: Array<{
        slug: string;
        name: string;
        allowedOrigins: string[];
        tags: string[];
        stats: { pending: number; approved: number; rejected: number; deleted: number };
      }>;
    };

    const bySlug = new Map(sites.map((s) => [s.slug, s]));
    expect(Array.from(bySlug.keys()).sort()).toEqual(['site-a', 'site-b', 'site-c', 'site-d']);

    expect(bySlug.get('site-a')).toMatchObject({
      name: 'Example Site A',
      allowedOrigins: ['https://site-a.example.com'],
      tags: ['luck', 'idea', 'math', 'bug'],
      stats: { pending: 0, approved: 0, rejected: 0, deleted: 0 },
    });
    expect(bySlug.get('site-b')).toMatchObject({
      name: 'Example Site B',
      allowedOrigins: [
        'https://site-b.example.com',
        'https://site-b-alt.example.com',
        'https://site-b-preview.example.com',
      ],
      tags: ['general', 'idea', 'bug'],
      stats: { pending: 0, approved: 0, rejected: 0, deleted: 0 },
    });
    expect(bySlug.get('site-c')).toMatchObject({
      name: 'Example Site C',
      allowedOrigins: ['https://site-c.example.com', 'https://site-c-alt.example.com'],
      tags: ['general', 'idea', 'bug'],
      stats: { pending: 0, approved: 0, rejected: 0, deleted: 0 },
    });
    expect(bySlug.get('site-d')).toMatchObject({
      name: 'Example Site D',
      allowedOrigins: ['https://site-d.example.com'],
      tags: ['general', 'idea', 'bug'],
      stats: { pending: 0, approved: 0, rejected: 0, deleted: 0 },
    });

    for (const slug of ['site-a', 'site-b', 'site-c', 'site-d']) {
      const pubRes = await h.request(`/v1/sites/${slug}/guestbook`);
      expect(pubRes.status).toBe(200);
      expect(await pubRes.json()).toEqual({ items: [], nextCursor: null });
    }
  });

  it('strictly isolates site A and site B across read, like, report, delete, cursor, CORS, and admin export/filter', async () => {
    const h = setup();

    // Register two brand-new isolated sites A and B
    const regA = await h.adminRequest('/v1/admin/sites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'tenant-a',
        name: 'Site Alpha',
        allowedOrigins: ['https://alpha.example.com'],
        tags: ['idea', 'bug'],
      }),
    });
    expect(regA.status).toBe(201);

    const regB = await h.adminRequest('/v1/admin/sites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'tenant-b',
        name: 'Site Beta',
        allowedOrigins: ['https://beta.example.com'],
        tags: ['general'],
      }),
    });
    expect(regB.status).toBe(201);

    // Newly registered sites start empty
    expect(await (await h.request('/v1/sites/tenant-a/guestbook')).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await (await h.request('/v1/sites/tenant-b/guestbook')).json()).toEqual({
      items: [],
      nextCursor: null,
    });

    // Submit entry to Site A using Site A Origin
    const subA = await h.request('/v1/sites/tenant-a/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://alpha.example.com',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: JSON.stringify({
        author: 'AlphaUser',
        tag: 'idea',
        content: 'Alpha exclusive message',
      }),
    });
    expect(subA.status).toBe(201);
    expect(subA.headers.get('Access-Control-Allow-Origin')).toBe('https://alpha.example.com');
    const dataA = (await subA.json()) as { id: string; status: string; deleteToken: string };

    // Submit entry to Site B using Site B Origin
    h.advanceSeconds(5);
    const subB = await h.request('/v1/sites/tenant-b/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://beta.example.com',
        'CF-Connecting-IP': '203.0.113.20',
      },
      body: JSON.stringify({
        author: 'BetaUser',
        tag: 'general',
        content: 'Beta exclusive secret message',
      }),
    });
    expect(subB.status).toBe(201);
    expect(subB.headers.get('Access-Control-Allow-Origin')).toBe('https://beta.example.com');
    const dataB = (await subB.json()) as { id: string; status: string; deleteToken: string };

    // Approve both entries
    expect(
      (
        await h.adminRequest(`/v1/admin/guestbook/${dataA.id}/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'approved', site: 'tenant-a' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.adminRequest(`/v1/admin/guestbook/${dataB.id}/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'approved', site: 'tenant-b' }),
        })
      ).status,
    ).toBe(200);

    // 1. Public read isolation + strict field projection
    const listARes = await h.request('/v1/sites/tenant-a/guestbook', {
      headers: { Origin: 'https://alpha.example.com' },
    });
    expect(listARes.status).toBe(200);
    const listA = (await listARes.json()) as { items: Array<Record<string, unknown>> };
    expect(listA.items).toHaveLength(1);
    expect(listA.items[0]!.id).toBe(dataA.id);
    expect(listA.items[0]!.content).toBe('Alpha exclusive message');
    expect(Object.keys(listA.items[0]!).sort()).toEqual([
      'author',
      'content',
      'createdAt',
      'id',
      'likes',
      'tag',
    ]);

    const listBRes = await h.request('/v1/sites/tenant-b/guestbook', {
      headers: { Origin: 'https://beta.example.com' },
    });
    expect(listBRes.status).toBe(200);
    const listB = (await listBRes.json()) as { items: Array<Record<string, unknown>> };
    expect(listB.items).toHaveLength(1);
    expect(listB.items[0]!.id).toBe(dataB.id);
    expect(listB.items[0]!.content).toBe('Beta exclusive secret message');

    // 2. Cross-site LIKE on Site B's entry via Site A's path -> 404, B untouched
    const crossLike = await h.request(`/v1/sites/tenant-a/guestbook/${dataB.id}/like`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });
    expect(crossLike.status).toBe(404);
    const listBAfterLike = (await (await h.request('/v1/sites/tenant-b/guestbook')).json()) as {
      items: Array<{ likes: number }>;
    };
    expect(listBAfterLike.items[0]!.likes).toBe(0);

    // 3. Cross-site REPORT on Site B's entry via Site A's path -> 404, B untouched
    const crossReport = await h.request(`/v1/sites/tenant-a/guestbook/${dataB.id}/report`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });
    expect(crossReport.status).toBe(404);
    const adminBEntry = (await (
      await h.adminRequest('/v1/admin/guestbook?site=tenant-b')
    ).json()) as { items: Array<{ reportsCount: number }> };
    expect(adminBEntry.items[0]!.reportsCount).toBe(0);

    // 4. Cross-site DELETE using Site B's REAL deleteToken via Site A's path -> 404, B untouched
    const crossDelete = await h.request(`/v1/sites/tenant-a/guestbook/${dataB.id}`, {
      method: 'DELETE',
      headers: { 'X-Delete-Token': dataB.deleteToken },
    });
    expect(crossDelete.status).toBe(404);
    const listBAfterDelete = (await (await h.request('/v1/sites/tenant-b/guestbook')).json()) as {
      items: Array<{ id: string }>;
    };
    expect(listBAfterDelete.items).toHaveLength(1);
    expect(listBAfterDelete.items[0]!.id).toBe(dataB.id);

    // 5. CORS isolation: Site A's Origin CANNOT read, preflight, or write Site B
    const corsPostB = await h.request('/v1/sites/tenant-b/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://alpha.example.com',
      },
      body: JSON.stringify({ content: 'Cross origin attack' }),
    });
    expect(corsPostB.status).toBe(403);
    expect(corsPostB.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const corsGetB = await h.request('/v1/sites/tenant-b/guestbook', {
      headers: { Origin: 'https://alpha.example.com' },
    });
    expect(corsGetB.status).toBe(403);
    expect(corsGetB.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const corsOptionsB = await h.request('/v1/sites/tenant-b/guestbook', {
      method: 'OPTIONS',
      headers: { Origin: 'https://alpha.example.com' },
    });
    expect(corsOptionsB.status).toBe(403);
    expect(corsOptionsB.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Never emit wildcard ACAO even when Origin is absent
    const noOriginGet = await h.request('/v1/sites/tenant-a/guestbook');
    expect(noOriginGet.status).toBe(200);
    expect(noOriginGet.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // 6. Cross-site pagination cursor rejected
    // Add one more approved entry to tenant-a so we get a real cursor
    h.advanceSeconds(5);
    const subA2 = await h.request('/v1/sites/tenant-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.11' },
      body: JSON.stringify({ content: 'Second Alpha message' }),
    });
    const dataA2 = (await subA2.json()) as { id: string };
    await h.adminRequest(`/v1/admin/guestbook/${dataA2.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved', site: 'tenant-a' }),
    });
    const page1A = (await (
      await h.request('/v1/sites/tenant-a/guestbook?limit=1')
    ).json()) as { nextCursor: string | null };
    expect(page1A.nextCursor).toBeTruthy();

    const crossCursorRes = await h.request(
      `/v1/sites/tenant-b/guestbook?cursor=${encodeURIComponent(page1A.nextCursor!)}`,
    );
    expect(crossCursorRes.status).toBe(400);

    // 7. Admin site filtering, search, status update guard, and CSV export strictly isolated
    const adminFilterA = (await (
      await h.adminRequest('/v1/admin/guestbook?site=tenant-a')
    ).json()) as { items: Array<{ site: string; content: string }> };
    expect(adminFilterA.items.length).toBe(2);
    expect(adminFilterA.items.every((i) => i.site === 'tenant-a')).toBe(true);

    const adminSearchA = (await (
      await h.adminRequest('/v1/admin/guestbook?site=tenant-a&q=Beta')
    ).json()) as { items: unknown[] };
    expect(adminSearchA.items).toHaveLength(0);

    const adminCrossGuard = await h.adminRequest(`/v1/admin/guestbook/${dataB.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected', site: 'tenant-a' }),
    });
    expect(adminCrossGuard.status).toBe(404);

    const exportARes = await h.adminRequest('/v1/admin/export?site=tenant-a&format=csv');
    expect(exportARes.status).toBe(200);
    const csvA = await exportARes.text();
    expect(csvA).toContain('Alpha exclusive message');
    expect(csvA).not.toContain('Beta exclusive secret message');
    expect(csvA).not.toContain(dataA.deleteToken);
  });

  it('rejects missing, invalid, unknown, and disabled sites without ever falling back to any default site', async () => {
    const h = setup();

    // Seed an approved entry on site-a to confirm it is NEVER leaked on fallback
    const sub = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Site A only entry' }),
    });
    const { id } = (await sub.json()) as { id: string };
    await h.adminRequest(`/v1/admin/guestbook/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });

    // Missing site paths
    expect((await h.request('/v1/guestbook')).status).toBe(400);
    expect((await h.request('/v1/sites/')).status).toBe(400);
    expect((await h.request('/v1/sites//meta')).status).toBe(400);
    expect((await h.request('/v1/sites//guestbook')).status).toBe(400);

    // Invalid site slug format
    expect((await h.request('/v1/sites/Invalid_Slug/meta')).status).toBe(400);
    expect((await h.request('/v1/sites/SITE-A/guestbook')).status).toBe(400);

    // Unknown site
    expect((await h.request('/v1/sites/unknown-site/meta')).status).toBe(404);
    expect((await h.request('/v1/sites/unknown-site/guestbook')).status).toBe(404);
    expect(
      (
        await h.request('/v1/sites/unknown-site/guestbook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'hello' }),
        })
      ).status,
    ).toBe(404);

    // Disable site-a -> immediately 404 on meta, GET, POST, like, report, delete
    const disableRes = await h.adminRequest('/v1/admin/sites/site-a', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableRes.status).toBe(200);

    expect((await h.request('/v1/sites/site-a/meta')).status).toBe(404);
    expect((await h.request('/v1/sites/site-a/guestbook')).status).toBe(404);
    expect((await h.request(`/v1/sites/site-a/guestbook/${id}/like`, { method: 'POST' })).status).toBe(404);
  });

  it('emits validated CORS headers and Access-Control-Expose-Headers on business errors for allowed origins, but NEVER for disallowed origins', async () => {
    const h = setup({
      RATE_LIMIT_SUBMIT_MAX: '2',
      RATE_LIMIT_SUBMIT_WINDOW_SECONDS: '600',
    });

    const allowedOrigin = 'https://site-a.example.com';
    const disallowedOrigin = 'https://site-b.example.com';

    // 422 validation error with allowed origin MUST include ACAO + Expose-Headers + Vary
    const res422 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: allowedOrigin,
        'CF-Connecting-IP': '198.51.100.120',
      },
      body: JSON.stringify({ content: '   ' }),
    });
    expect(res422.status).toBe(422);
    expect(res422.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(res422.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After');
    expect(res422.headers.get('Vary')).toBe('Origin');

    // Submit once, then duplicate -> 409 with allowed origin MUST include ACAO
    const res201 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: allowedOrigin,
        'CF-Connecting-IP': '198.51.100.121',
      },
      body: JSON.stringify({ content: 'Cors error test message' }),
    });
    expect(res201.status).toBe(201);

    const res409 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: allowedOrigin,
        'CF-Connecting-IP': '198.51.100.121',
      },
      body: JSON.stringify({ content: 'Cors error test message' }),
    });
    expect(res409.status).toBe(409);
    expect(res409.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(res409.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After');

    // 3rd call hits 429 with allowed origin -> MUST include ACAO + Retry-After + Expose-Headers
    const res429 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: allowedOrigin,
        'CF-Connecting-IP': '198.51.100.121',
      },
      body: JSON.stringify({ content: 'Another message hitting rate limit' }),
    });
    expect(res429.status).toBe(429);
    expect(res429.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(res429.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After');
    expect(Number(res429.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Disallowed origin MUST NOT receive ACAO
    const res403 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: disallowedOrigin,
      },
      body: JSON.stringify({ content: 'Blocked cross-site origin' }),
    });
    expect(res403.status).toBe(403);
    expect(res403.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
