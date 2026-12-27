import { afterEach, describe, expect, it } from 'vitest';
import { createTestHarness, TEST_ADMIN_TOKEN, type TestHarness } from './helpers/d1Mock.js';

describe('Validation, Anti-Abuse, Rate Limit, Reports, Author Delete, Turnstile, Feishu & Health', () => {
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

  it('validates content, author, tag, control chars, HTML/XSS, contact info, blocked words, honeypot, JSON & payload size', async () => {
    const h = setup({ BLOCKED_WORDS: 'forbiddenphrase', RATE_LIMIT_SUBMIT_MAX: '100' });

    const post = (body: unknown, headers: Record<string, string> = {}) =>
      h.request('/v1/sites/site-a/guestbook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.50', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });

    // Empty / whitespace content
    expect((await post({ content: '   ' })).status).toBe(422);

    // Author > 24 chars, content > 300 chars
    expect((await post({ author: 'a'.repeat(25), content: 'ok' })).status).toBe(422);
    expect((await post({ content: '字'.repeat(301) })).status).toBe(422);

    // Invalid tag not in site's allowed list
    expect((await post({ tag: 'not-allowed', content: 'valid content' })).status).toBe(400);

    // Control character
    expect((await post({ content: 'hello\u0000world' })).status).toBe(422);
    expect((await post({ author: 'bad\u001bname', content: 'valid' })).status).toBe(422);

    // HTML / script / XSS (including slash-separated tags, HTML comments, zero-width obfuscation, arbitrary on* handlers)
    expect((await post({ content: '<script>alert(1)</script>' })).status).toBe(422);
    expect((await post({ content: '<img src=x onerror=alert(1)>' })).status).toBe(422);
    expect((await post({ content: '<svg/onpointerenter=alert(1)>' })).status).toBe(422);
    expect((await post({ content: '<img/src=x>' })).status).toBe(422);
    expect((await post({ content: 'hello <!-- hidden --> world' })).status).toBe(422);
    expect((await post({ content: 'click javascript:alert(1)' })).status).toBe(422);
    expect((await post({ content: 'click java\u200bscript:alert(1)' })).status).toBe(422);
    expect((await post({ content: 'test onpointerenter=alert(1)' })).status).toBe(422);
    expect((await post({ author: '<b>Bob</b>', content: 'normal text' })).status).toBe(422);

    // External URL, email, phone, IM handles (including compact qq/tg and slash invite links)
    expect((await post({ content: 'visit https://promo.example.com now' })).status).toBe(422);
    expect((await post({ content: 'mail me at spam@example.com' })).status).toBe(422);
    expect((await post({ content: 'call 13812345678 for deals' })).status).toBe(422);
    expect((await post({ content: '加我微信 wx_abc12345 领福利' })).status).toBe(422);
    expect((await post({ content: '加我qq12345678领攻略' })).status).toBe(422);
    expect((await post({ content: '联系tg123456交流' })).status).toBe(422);
    expect((await post({ content: '进群 discord.gg/abc1234' })).status).toBe(422);
    expect((await post({ content: '频道 t.me/mychannel' })).status).toBe(422);

    // Env blocked word rejected with generic message (does not reveal matched word)
    const blockedRes = await post({ content: 'This has FoRbIdDeNpHrAsE inside' });
    expect(blockedRes.status).toBe(422);
    const blockedBody = await blockedRes.text();
    expect(blockedBody.toLowerCase()).not.toContain('forbiddenphrase');

    // Admin-configured DB blocked word (scoped to site-a)
    const addWordRes = await h.adminRequest('/v1/admin/blocked-words', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'sitecustombad', site: 'site-a' }),
    });
    expect(addWordRes.status).toBe(201);
    expect((await post({ content: 'contains sitecustombad here' })).status).toBe(422);
    // Does not affect another site (site-b)
    const coreAllowed = await h.request('/v1/sites/site-b/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.51' },
      body: JSON.stringify({ content: 'contains sitecustombad here' }),
    });
    expect(coreAllowed.status).toBe(201);

    // Honeypot non-empty -> 422 and not inserted
    const honeyRes = await post({ content: 'Looks normal', website: 'http://bot.example' });
    expect(honeyRes.status).toBe(422);
    const siteAPending = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-a')
    ).json()) as { items: unknown[] };
    expect(siteAPending.items).toHaveLength(0);

    // Wrong Content-Type, malformed JSON, non-object JSON, deeply nested JSON, unknown fields, wrong field type
    expect((await post('{"content":"hi"}', { 'Content-Type': 'text/plain' })).status).toBe(400);
    expect((await post('{broken json')).status).toBe(400);
    expect((await post('["array"]')).status).toBe(400);
    expect((await post({ a: { b: { c: { d: { e: 'too deep' } } } } })).status).toBe(400);
    expect((await post({ content: 'hi', extraField: 'nope' })).status).toBe(400);
    expect((await post({ content: 12345 })).status).toBe(400);

    // Oversized body (> 16KB) -> 413
    const hugeBody = JSON.stringify({ content: 'x'.repeat(17 * 1024) });
    expect((await post(hugeBody)).status).toBe(413);

    // Valid submission with empty author uses default anonymous name ("匿名")
    const okRes = await post({ content: '普通纯文本留言，支持换行\n第二行正常' }, { 'CF-Connecting-IP': '198.51.100.99' });
    expect(okRes.status).toBe(201);
    const { id } = (await okRes.json()) as { id: string };
    await h.adminRequest(`/v1/admin/guestbook/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });
    const list = (await (await h.request('/v1/sites/site-a/guestbook')).json()) as {
      items: Array<{ author: string; content: string }>;
    };
    expect(list.items[0]!.author).toBe('匿名');

    // Verify raw IP is NEVER persisted in DB
    const rawIp = '198.51.100.99';
    const dumpRows = h.rawDb
      .prepare('SELECT ip_hash FROM guestbook_entries')
      .all() as Array<{ ip_hash: string }>;
    expect(dumpRows.length).toBeGreaterThan(0);
    for (const r of dumpRows) {
      expect(r.ip_hash).not.toContain(rawIp);
    }
  });

  it('enforces per-site rate limits (429 + Retry-After), duplicate suppression (409), and pending queue limit (503)', async () => {
    const h = setup({
      RATE_LIMIT_SUBMIT_MAX: '2',
      RATE_LIMIT_SUBMIT_WINDOW_SECONDS: '600',
      RATE_LIMIT_LIKE_MAX: '2',
      RATE_LIMIT_LIKE_WINDOW_SECONDS: '60',
      MAX_PENDING_PER_SITE: '3',
    });

    const ipHeaders = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.77' };

    // 1st submission OK
    const r1 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ content: 'Unique message one' }),
    });
    expect(r1.status).toBe(201);

    // Duplicate content within window -> 409
    const rDup = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ content: 'unique message one' }),
    });
    expect(rDup.status).toBe(409);

    // 3rd request (after 2 consumed: r1 + rDup) hits rate limit -> 429 + Retry-After
    const rLimit = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ content: 'Unique message two' }),
    });
    expect(rLimit.status).toBe(429);
    expect(Number(rLimit.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Rate limit is isolated per site: same IP can still submit to `site-b`!
    const coreRes = await h.request('/v1/sites/site-b/guestbook', {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ content: 'Message on site-b site' }),
    });
    expect(coreRes.status).toBe(201);

    // Advance past window -> same IP can submit to site-a again
    h.advanceSeconds(601);
    const r2 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ content: 'Message after window reset' }),
    });
    expect(r2.status).toBe(201);

    // Fill pending queue to MAX_PENDING_PER_SITE = 3 (already 2 pending on site-a)
    const r3 = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.78' },
      body: JSON.stringify({ content: 'Third pending entry' }),
    });
    expect(r3.status).toBe(201);

    const rFull = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.79' },
      body: JSON.stringify({ content: 'Fourth pending entry rejected' }),
    });
    expect(rFull.status).toBe(503);
    expect(Number(rFull.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Like rate limit (max 2 / 60s)
    const { id } = (await r1.json()) as { id: string };
    await h.adminRequest(`/v1/admin/guestbook/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });
    const likeHeaders = { 'CF-Connecting-IP': '203.0.113.88' };
    expect((await h.request(`/v1/sites/site-a/guestbook/${id}/like`, { method: 'POST', headers: likeHeaders })).status).toBe(200);
    expect((await h.request(`/v1/sites/site-a/guestbook/${id}/like`, { method: 'POST', headers: likeHeaders })).status).toBe(200);
    const like429 = await h.request(`/v1/sites/site-a/guestbook/${id}/like`, { method: 'POST', headers: likeHeaders });
    expect(like429.status).toBe(429);
    expect(Number(like429.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Report rate limit (configure max 2 / 600s)
    const hReportLimit = setup({
      RATE_LIMIT_REPORT_MAX: '2',
      RATE_LIMIT_REPORT_WINDOW_SECONDS: '600',
    });
    const rSub = await hReportLimit.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Report rate limit test' }),
    });
    const { id: repId } = (await rSub.json()) as { id: string };
    await hReportLimit.adminRequest(`/v1/admin/guestbook/${repId}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });
    const repHeaders = { 'CF-Connecting-IP': '203.0.113.99' };
    expect((await hReportLimit.request(`/v1/sites/site-a/guestbook/${repId}/report`, { method: 'POST', headers: repHeaders })).status).toBe(202);
    expect((await hReportLimit.request(`/v1/sites/site-a/guestbook/${repId}/report`, { method: 'POST', headers: repHeaders })).status).toBe(202);
    const rep429 = await hReportLimit.request(`/v1/sites/site-a/guestbook/${repId}/report`, { method: 'POST', headers: repHeaders });
    expect(rep429.status).toBe(429);
    expect(Number(rep429.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('deduplicates reports per IP and moves entry back to pending (never deleted) at threshold', async () => {
    const h = setup({ REPORT_AUTO_PENDING_THRESHOLD: '2' });

    const sub = await h.request('/v1/sites/site-c/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'An entry that will get reported' }),
    });
    const { id } = (await sub.json()) as { id: string };
    await h.adminRequest(`/v1/admin/guestbook/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });

    // Same IP reports twice -> deduplicated, count stays 1, still approved
    expect(
      (
        await h.request(`/v1/sites/site-c/guestbook/${id}/report`, {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '198.51.100.1' },
        })
      ).status,
    ).toBe(202);
    expect(
      (
        await h.request(`/v1/sites/site-c/guestbook/${id}/report`, {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '198.51.100.1' },
        })
      ).status,
    ).toBe(202);

    const afterDup = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-c')
    ).json()) as { items: Array<{ status: string; reportsCount: number }> };
    expect(afterDup.items[0]!.reportsCount).toBe(1);
    expect(afterDup.items[0]!.status).toBe('approved');

    // Second distinct IP reports -> reaches threshold 2 -> automatically moved to pending (NOT deleted)
    expect(
      (
        await h.request(`/v1/sites/site-c/guestbook/${id}/report`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.2',
          },
          body: JSON.stringify({ reason: '疑似广告' }),
        })
      ).status,
    ).toBe(202);

    const afterThreshold = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-c')
    ).json()) as { items: Array<{ status: string; reportsCount: number }> };
    expect(afterThreshold.items[0]!.reportsCount).toBe(2);
    expect(afterThreshold.items[0]!.status).toBe('pending');
    expect(
      ((await (await h.request('/v1/sites/site-c/guestbook')).json()) as { items: unknown[] }).items,
    ).toHaveLength(0);

    // Admin re-approves after review -> a single new report must NOT immediately re-hide it,
    // while reaching threshold (2 new reports since re-approval) moves it back to pending again.
    await h.adminRequest(`/v1/admin/guestbook/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved', reason: '人工复核无违规' }),
    });

    expect(
      (
        await h.request(`/v1/sites/site-c/guestbook/${id}/report`, {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '198.51.100.3' },
        })
      ).status,
    ).toBe(202);
    const afterOneNewReport = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-c')
    ).json()) as { items: Array<{ status: string; reportsCount: number }> };
    expect(afterOneNewReport.items[0]!.reportsCount).toBe(3);
    expect(afterOneNewReport.items[0]!.status).toBe('approved');

    expect(
      (
        await h.request(`/v1/sites/site-c/guestbook/${id}/report`, {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '198.51.100.4' },
        })
      ).status,
    ).toBe(202);
    const afterTwoNewReports = (await (
      await h.adminRequest('/v1/admin/guestbook?site=site-c')
    ).json()) as { items: Array<{ status: string; reportsCount: number }> };
    expect(afterTwoNewReports.items[0]!.reportsCount).toBe(4);
    expect(afterTwoNewReports.items[0]!.status).toBe('pending');
  });

  it('enforces author self-delete strictly with deleteToken (401 missing, 403 wrong, 200 idempotent)', async () => {
    const h = setup();

    const sub = await h.request('/v1/sites/site-d/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'My removable entry' }),
    });
    const { id, deleteToken } = (await sub.json()) as { id: string; deleteToken: string };
    await h.adminRequest(`/v1/admin/guestbook/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'approved' }),
    });

    // Missing token -> 401
    expect((await h.request(`/v1/sites/site-d/guestbook/${id}`, { method: 'DELETE' })).status).toBe(401);

    // Wrong token -> 403
    expect(
      (
        await h.request(`/v1/sites/site-d/guestbook/${id}`, {
          method: 'DELETE',
          headers: { 'X-Delete-Token': 'wrong-token-value' },
        })
      ).status,
    ).toBe(403);

    // Correct token via header -> 200
    const del1 = await h.request(`/v1/sites/site-d/guestbook/${id}`, {
      method: 'DELETE',
      headers: { 'X-Delete-Token': deleteToken },
    });
    expect(del1.status).toBe(200);
    expect(await del1.json()).toEqual({ id, status: 'deleted', deleted: true });

    // No longer visible publicly
    expect(
      ((await (await h.request('/v1/sites/site-d/guestbook')).json()) as { items: unknown[] })
        .items,
    ).toHaveLength(0);

    // Idempotent repeat delete (via JSON body fallback) -> 200
    const del2 = await h.request(`/v1/sites/site-d/guestbook/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteToken }),
    });
    expect(del2.status).toBe(200);
  });

  it('supports optional Turnstile verification and optional Feishu webhook notifications safely', async () => {
    const h = setup({
      TURNSTILE_SITE_KEY: '0x4AAAAAA_test_site_key',
      TURNSTILE_SECRET_KEY: '0x4AAAAAA_test_secret_key',
      FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook',
      FEISHU_WEBHOOK_SECRET: 'feishu-signing-secret',
    });

    // Meta exposes siteKey only, never secretKey
    const metaText = await (await h.request('/v1/sites/site-a/meta')).text();
    expect(metaText).toContain('0x4AAAAAA_test_site_key');
    expect(metaText).not.toContain('0x4AAAAAA_test_secret_key');

    // Missing Turnstile token -> 422
    const missingTs = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'No captcha token' }),
    });
    expect(missingTs.status).toBe(422);

    // Mock Turnstile failure vs success + Feishu webhook failure resilience
    h.setFetchImpl(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('turnstile')) {
        const body = String(init?.body ?? '');
        const ok = body.includes('response=valid-ts-token');
        return new Response(JSON.stringify({ success: ok }), { status: 200 });
      }
      if (url.includes('feishu')) {
        // Simulate Feishu network error; must NOT break submission!
        throw new Error('Feishu timeout');
      }
      return new Response('{}', { status: 200 });
    });

    const badTs = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Bad captcha', turnstileToken: 'bad-token' }),
    });
    expect(badTs.status).toBe(422);

    const goodTs = await h.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ author: 'Tester', content: 'Valid captcha entry', turnstileToken: 'valid-ts-token' }),
    });
    expect(goodTs.status).toBe(201);
    const { deleteToken } = (await goodTs.json()) as { deleteToken: string };
    await h.flushWaitUntil();

    // Verify Feishu payload was attempted with signature and NEVER leaked secrets/tokens
    const feishuCall = h.fetchCalls.find((c) => c.url.includes('feishu'));
    expect(feishuCall).toBeDefined();
    const feishuBody = String(feishuCall!.init?.body ?? '');
    const parsedFeishu = JSON.parse(feishuBody) as { timestamp?: string; sign?: string; content: { text: string } };
    expect(parsedFeishu.timestamp).toBeTruthy();
    expect(parsedFeishu.sign).toBeTruthy();
    expect(parsedFeishu.content.text).toContain('site-a');
    expect(parsedFeishu.content.text).toContain('Valid captcha entry');
    expect(feishuBody).not.toContain(TEST_ADMIN_TOKEN);
    expect(feishuBody).not.toContain(deleteToken);
  });

  it('serves /healthz accurately and never leaks internal stack traces on unexpected errors', async () => {
    const h = setup();

    const healthOk = await h.request('/healthz');
    expect(healthOk.status).toBe(200);
    expect(healthOk.headers.get('Cache-Control')).toBe('no-store');
    const healthJson = (await healthOk.json()) as { status: string; version: string };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.version).toBe('1.0.0');

    // HEAD /healthz also returns 200 with empty body
    const healthHead = await h.request('/healthz', { method: 'HEAD' });
    expect(healthHead.status).toBe(200);
    expect(await healthHead.text()).toBe('');

    // Missing IP_HASH_SALT fails closed with 503
    const hNoSalt = setup({ IP_HASH_SALT: '' });
    const noSaltRes = await hNoSalt.request('/v1/sites/site-a/guestbook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hello' }),
    });
    expect(noSaltRes.status).toBe(503);

    // Broken DB -> /healthz returns 503; other endpoints return 500 without leaking DB error/stack
    const brokenDb = {
      prepare() {
        throw new Error('SUPER_SECRET_SQLITE_INTERNAL_STACK_12345');
      },
    } as unknown as D1Database;
    const hBroken = setup({ DB: brokenDb });

    const healthFail = await hBroken.request('/healthz');
    expect(healthFail.status).toBe(503);
    expect(await healthFail.text()).not.toContain('SUPER_SECRET_SQLITE_INTERNAL_STACK_12345');

    const pubFail = await hBroken.request('/v1/sites/site-a/guestbook');
    expect(pubFail.status).toBe(500);
    const pubFailText = await pubFail.text();
    expect(pubFailText).not.toContain('SUPER_SECRET_SQLITE_INTERNAL_STACK_12345');
    expect(pubFailText).not.toContain('at ');
  });
});
