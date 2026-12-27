import { afterEach, describe, expect, it } from 'vitest';
import { createTestHarness, TEST_ADMIN_TOKEN, type TestHarness } from './helpers/d1Mock.js';

describe('Moderation Lifecycle, Admin Auth, Audit Logs, Pagination & Export', () => {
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

  it('enforces full pre-moderation workflow: pending -> hidden, approved -> public, rejected/deleted -> hidden', async () => {
    const h = setup();

    const submitRes = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ author: 'Alice', tag: 'luck', content: '希望今天中大奖' }),
    });
    expect(submitRes.status).toBe(201);
    expect(submitRes.headers.get('Cache-Control')).toBe('no-store');
    const created = (await submitRes.json()) as {
      id: string;
      status: string;
      message: string;
      deleteToken: string;
    };
    expect(created.status).toBe('pending');
    expect(created.deleteToken.length).toBeGreaterThanOrEqual(32);

    // Must NOT be visible publicly while pending
    const pubBefore = (await (await h.request('/v1/sites/site-a/guestbook')).json()) as {
      items: unknown[];
    };
    expect(pubBefore.items).toHaveLength(0);

    // Cannot like or report pending entry
    expect(
      (await h.request(`/v1/sites/site-a/guestbook/${created.id}/like`, { method: 'POST' }))
        .status,
    ).toBe(404);
    expect(
      (await h.request(`/v1/sites/site-a/guestbook/${created.id}/report`, { method: 'POST' }))
        .status,
    ).toBe(404);

    // Admin sees it in pending queue (without deleteToken!)
    const adminPending = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-a&status=pending')
    ).json()) as { items: Array<Record<string, unknown>> };
    expect(adminPending.items).toHaveLength(1);
    expect(adminPending.items[0]!.id).toBe(created.id);
    expect(adminPending.items[0]!.site).toBe('site-a');
    expect(adminPending.items[0]!.deleteToken).toBeUndefined();
    expect(adminPending.items[0]!.deleteTokenHash).toBeUndefined();

    // Approve
    const approveRes = await h.adminRequest(`/v1/admin/guestbook/${created.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved', reason: '内容正常' }),
    });
    expect(approveRes.status).toBe(200);

    // Now visible publicly with cache header
    const pubAfterRes = await h.request('/v1/sites/site-a/guestbook');
    expect(pubAfterRes.status).toBe(200);
    expect(pubAfterRes.headers.get('Cache-Control')).toBe('public, max-age=15');
    const pubAfter = (await pubAfterRes.json()) as { items: Array<{ id: string; likes: number }> };
    expect(pubAfter.items).toHaveLength(1);
    expect(pubAfter.items[0]!.id).toBe(created.id);

    // Like succeeds when approved
    const likeRes = await h.request(`/v1/sites/site-a/guestbook/${created.id}/like`, {
      method: 'POST',
    });
    expect(likeRes.status).toBe(200);
    expect(await likeRes.json()).toEqual({ id: created.id, likes: 1 });

    // Reject -> disappears from public list
    const rejectRes = await h.adminRequest(`/v1/admin/guestbook/${created.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected', reason: '复审不通过' }),
    });
    expect(rejectRes.status).toBe(200);
    expect(
      ((await (await h.request('/v1/sites/site-a/guestbook')).json()) as { items: unknown[] })
        .items,
    ).toHaveLength(0);

    // Invalid status rejected with 400
    const badStatus = await h.adminRequest(`/v1/admin/guestbook/${created.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'published' }),
    });
    expect(badStatus.status).toBe(400);

    // Admin soft delete with custom reason
    const delRes = await h.adminRequest(`/v1/admin/guestbook/${created.id}?site=site-a`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '人工确认违规删除' }),
    });
    expect(delRes.status).toBe(200);
    expect(
      ((await (await h.request('/v1/sites/site-a/guestbook')).json()) as { items: unknown[] })
        .items,
    ).toHaveLength(0);
    const deletedList = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-a&status=deleted')
    ).json()) as { items: Array<{ id: string; moderationReason: string | null }> };
    expect(deletedList.items[0]!.id).toBe(created.id);
    expect(deletedList.items[0]!.moderationReason).toBe('人工确认违规删除');
  });

  it('enforces admin authentication (401/503/query-token forbidden) and serves hardened /admin shell', async () => {
    const h = setup();

    // Missing token -> 401
    expect((await h.request('/v1/admin/sites')).status).toBe(401);
    expect((await h.request('/v1/admin/guestbook')).status).toBe(401);
    expect((await h.request('/v1/admin/export')).status).toBe(401);

    // Wrong token -> 401
    expect(
      (
        await h.request('/v1/admin/sites', {
          headers: { Authorization: 'Bearer wrong-token' },
        })
      ).status,
    ).toBe(401);

    // Query string token explicitly rejected (400)
    expect(
      (await h.request(`/v1/admin/sites?token=${encodeURIComponent(TEST_ADMIN_TOKEN)}`)).status,
    ).toBe(400);

    // Untrusted cross-origin on admin API -> 403
    expect(
      (
        await h.adminRequest('/v1/admin/sites', {
          headers: { Origin: 'https://evil.example.com' },
        })
      ).status,
    ).toBe(403);

    // Fail-closed 503 when ADMIN_TOKEN is missing
    const hUnconfigured = setup({ ADMIN_TOKEN: '' });
    const unconfRes = await hUnconfigured.request('/v1/admin/sites', {
      headers: { Authorization: 'Bearer anything' },
    });
    expect(unconfRes.status).toBe(503);

    // /admin page returns hardened HTML login shell with noindex, CSP nonce, no guestbook data
    const adminHtmlRes = await h.request('/admin');
    expect(adminHtmlRes.status).toBe(200);
    expect(adminHtmlRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(adminHtmlRes.headers.get('Cache-Control')).toBe('no-store');
    expect(adminHtmlRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(adminHtmlRes.headers.get('X-Frame-Options')).toBe('DENY');
    const csp = adminHtmlRes.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'/);
    const html = await adminHtmlRes.text();
    expect(html).toContain('sessionStorage');
    expect(html).not.toContain('localStorage');
    expect(html).not.toContain(TEST_ADMIN_TOKEN);
    expect(html).not.toContain('cdn.');
    // Defaults to first site filter instead of cross-site all view, and supports mobile table scroll
    expect(html).toContain('selectedSiteFilter = sitesCache.length > 0 ? sitesCache[0].slug :');
    expect(html).toContain('table-wrap');

    // HEAD /admin returns 200 with X-Robots-Tag: noindex, nofollow and empty body
    const headAdminRes = await h.request('/admin', { method: 'HEAD' });
    expect(headAdminRes.status).toBe(200);
    expect(headAdminRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(await headAdminRes.text()).toBe('');

    // Allowed admin cross-origin receives CORS headers even on 401 error
    const hAdminCors = setup({ ADMIN_ALLOWED_ORIGINS: 'https://ops.example.com' });
    const adminCors401 = await hAdminCors.request('/v1/admin/sites', {
      headers: { Origin: 'https://ops.example.com' },
    });
    expect(adminCors401.status).toBe(401);
    expect(adminCors401.headers.get('Access-Control-Allow-Origin')).toBe('https://ops.example.com');
  });

  it('prevents duplicate site slug overwrite, records audit logs without tokens, and supports pagination, tag filter, search & safe CSV export', async () => {
    const h = setup();

    // Duplicate site slug MUST return 409 and NOT overwrite existing site
    const dupSite = await h.adminRequest('/v1/admin/sites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'site-a',
        name: 'Hijacked Name',
        allowedOrigins: ['https://evil.example.com'],
      }),
    });
    expect(dupSite.status).toBe(409);

    const metaAfterDup = (await (await h.request('/v1/sites/site-a/meta')).json()) as {
      name: string;
    };
    expect(metaAfterDup.name).toBe('Example Site A');

    // Create 3 entries on site-a with different tags, timestamps, and CSV-tricky characters
    const payloads = [
      { author: 'User1', tag: 'math', content: 'First entry about 100% probability' },
      { author: '=HYPERLINK("bad")', tag: 'idea', content: 'Second entry, with "quotes"' },
      { author: 'User3', tag: 'math', content: 'Third entry with _underscore_' },
    ];
    const createdIds: string[] = [];
    for (const p of payloads) {
      h.advanceSeconds(10);
      const res = await h.request('/v1/sites/site-a/guestbook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify(p),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      createdIds.push(body.id);

      await h.adminRequest(`/v1/admin/guestbook/${body.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'approved' }),
      });
    }

    // Cursor pagination (limit=2 -> 2 items + cursor -> 1 item + null)
    const p1 = (await (
      await h.request('/v1/sites/site-a/guestbook?limit=2')
    ).json()) as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(p1.items.map((x) => x.id)).toEqual([createdIds[2], createdIds[1]]);
    expect(p1.nextCursor).toBeTruthy();

    const p2 = (await (
      await h.request(`/v1/sites/site-a/guestbook?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`)
    ).json()) as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(p2.items.map((x) => x.id)).toEqual([createdIds[0]]);
    expect(p2.nextCursor).toBeNull();

    // Tag filter
    const mathOnly = (await (
      await h.request('/v1/sites/site-a/guestbook?tag=math')
    ).json()) as { items: Array<{ id: string; tag: string }> };
    expect(mathOnly.items.map((x) => x.id)).toEqual([createdIds[2], createdIds[0]]);

    // Admin search with LIKE special characters (% and _) must match literally
    const searchPct = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-a&q=100%25')
    ).json()) as { items: Array<{ id: string }> };
    expect(searchPct.items.map((x) => x.id)).toEqual([createdIds[0]]);

    const searchUnderscore = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-a&q=_underscore_')
    ).json()) as { items: Array<{ id: string }> };
    expect(searchUnderscore.items.map((x) => x.id)).toEqual([createdIds[2]]);

    // CSV export: UTF-8 BOM bytes, formula injection neutralized, RFC4180 quotes
    const csvRes = await h.adminRequest('/v1/admin/export?site=site-a&format=csv');
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('Content-Type')).toContain('text/csv');
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(csvBytes);
    expect(csvText.startsWith('\uFEFFid,site,siteName,author')).toBe(true);
    expect(csvText).toContain(`"'=HYPERLINK(""bad"")"`);
    expect(csvText).toContain(`"Second entry, with ""quotes"""`);

    // Audit log recorded moderation + export and NEVER contains admin token
    const auditRes = await h.adminRequest('/v1/admin/audit?site=site-a&limit=20');
    expect(auditRes.status).toBe(200);
    const auditText = await auditRes.text();
    expect(auditText).not.toContain(TEST_ADMIN_TOKEN);
    const auditData = JSON.parse(auditText) as { items: Array<{ action: string }> };
    const actions = auditData.items.map((a) => a.action);
    expect(actions).toContain('entry_status_change');
    expect(actions).toContain('export_csv');
  });
});
