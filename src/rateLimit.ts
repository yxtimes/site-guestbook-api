import { ApiError } from './http.js';

export interface RateLimitRule {
  max: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Enforces per-(site_id, ip_hash, action) fixed-window rate limits in D1.
 * Atomically increments the counter and periodically purges expired rows.
 */
export async function checkAndConsumeRateLimit(
  db: D1Database,
  siteId: string,
  ipHash: string,
  action: 'submit' | 'like' | 'report',
  rule: RateLimitRule,
  nowMs: number,
): Promise<RateLimitResult> {
  const nowSeconds = Math.floor(nowMs / 1000);
  const windowStart = Math.floor(nowSeconds / rule.windowSeconds) * rule.windowSeconds;
  const expiresAt = windowStart + rule.windowSeconds;
  const retryAfterSeconds = Math.max(1, expiresAt - nowSeconds);

  // Upsert atomically so concurrent requests within the same window increment safely.
  await db
    .prepare(
      `INSERT INTO rate_limits (site_id, ip_hash, action, window_start, count, expires_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(site_id, ip_hash, action, window_start)
       DO UPDATE SET count = count + 1`,
    )
    .bind(siteId, ipHash, action, windowStart, expiresAt)
    .run();

  const row = await db
    .prepare(
      `SELECT count FROM rate_limits
       WHERE site_id = ? AND ip_hash = ? AND action = ? AND window_start = ?`,
    )
    .bind(siteId, ipHash, action, windowStart)
    .first<{ count: number }>();

  const count = row?.count ?? 1;

  // Cleanup expired rows to prevent unbounded table growth.
  await db
    .prepare(`DELETE FROM rate_limits WHERE expires_at <= ?`)
    .bind(nowSeconds)
    .run();

  if (count > rule.max) {
    throw new ApiError(
      429,
      'RATE_LIMITED',
      '请求过于频繁，请稍后再试',
      { 'Retry-After': String(retryAfterSeconds) },
    );
  }

  return {
    allowed: true,
    count,
    remaining: Math.max(0, rule.max - count),
    retryAfterSeconds,
  };
}
