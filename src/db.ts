import type {
  AdminEntry,
  AuditLogRecord,
  BlockedWordRecord,
  EntryStatus,
  PublicEntry,
  SiteRecord,
  SiteWithStats,
} from './types.js';
import { encodeCursor, escapeLikePattern } from './validation.js';
import { generateId } from './crypto.js';

interface SiteRow {
  slug: string;
  name: string;
  enabled: number;
  allowed_origins_json: string;
  tags_json: string;
  block_contact_info: number;
  pending_limit: number | null;
  anonymous_name: string | null;
  created_at: string;
  updated_at: string;
}

interface PublicEntryRow {
  id: string;
  author: string;
  tag: string | null;
  content: string;
  likes: number;
  created_at: string;
}

interface AdminEntryRow {
  id: string;
  site_id: string;
  site_name: string;
  author: string;
  tag: string | null;
  content: string;
  status: EntryStatus;
  likes: number;
  reports_count: number;
  moderation_reason: string | null;
  moderated_by: string | null;
  moderated_at: string | null;
  created_at: string;
  updated_at: string;
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function mapSiteRow(row: SiteRow): SiteRecord {
  return {
    slug: row.slug,
    name: row.name,
    enabled: row.enabled === 1,
    allowedOrigins: parseJsonStringArray(row.allowed_origins_json),
    tags: parseJsonStringArray(row.tags_json),
    blockContactInfo: row.block_contact_info === 1,
    pendingLimit: row.pending_limit,
    anonymousName: row.anonymous_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAdminEntryRow(row: AdminEntryRow): AdminEntry {
  return {
    id: row.id,
    site: row.site_id,
    siteName: row.site_name,
    author: row.author,
    tag: row.tag,
    content: row.content,
    status: row.status,
    likes: row.likes,
    reportsCount: row.reports_count,
    moderationReason: row.moderation_reason,
    moderatedBy: row.moderated_by,
    moderatedAt: row.moderated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function pingDatabase(db: D1Database): Promise<void> {
  await db.prepare('SELECT 1 AS ok').first();
}

export async function getSiteBySlug(db: D1Database, slug: string): Promise<SiteRecord | null> {
  const row = await db
    .prepare(
      `SELECT slug, name, enabled, allowed_origins_json, tags_json,
              block_contact_info, pending_limit, anonymous_name, created_at, updated_at
       FROM sites WHERE slug = ?`,
    )
    .bind(slug)
    .first<SiteRow>();
  return row ? mapSiteRow(row) : null;
}

export async function getEnabledSiteBySlug(db: D1Database, slug: string): Promise<SiteRecord | null> {
  const row = await db
    .prepare(
      `SELECT slug, name, enabled, allowed_origins_json, tags_json,
              block_contact_info, pending_limit, anonymous_name, created_at, updated_at
       FROM sites WHERE slug = ? AND enabled = 1`,
    )
    .bind(slug)
    .first<SiteRow>();
  return row ? mapSiteRow(row) : null;
}

export async function listAllSitesWithStats(db: D1Database): Promise<SiteWithStats[]> {
  const siteResult = await db
    .prepare(
      `SELECT slug, name, enabled, allowed_origins_json, tags_json,
              block_contact_info, pending_limit, anonymous_name, created_at, updated_at
       FROM sites ORDER BY created_at ASC, slug ASC`,
    )
    .all<SiteRow>();

  const statsResult = await db
    .prepare(
      `SELECT site_id, status, COUNT(*) AS cnt
       FROM guestbook_entries
       GROUP BY site_id, status`,
    )
    .all<{ site_id: string; status: EntryStatus; cnt: number }>();

  const statsMap = new Map<string, SiteWithStats['stats']>();
  for (const row of statsResult.results) {
    let bucket = statsMap.get(row.site_id);
    if (!bucket) {
      bucket = { pending: 0, approved: 0, rejected: 0, deleted: 0 };
      statsMap.set(row.site_id, bucket);
    }
    if (row.status in bucket) {
      bucket[row.status] = Number(row.cnt) || 0;
    }
  }

  return siteResult.results.map((row) => {
    const site = mapSiteRow(row);
    return {
      ...site,
      stats: statsMap.get(site.slug) ?? { pending: 0, approved: 0, rejected: 0, deleted: 0 },
    };
  });
}

export interface CreateSiteInput {
  slug: string;
  name: string;
  enabled: boolean;
  allowedOrigins: string[];
  tags: string[];
  blockContactInfo: boolean;
  pendingLimit: number | null;
  anonymousName: string | null;
  nowIso: string;
}

export async function createSite(db: D1Database, input: CreateSiteInput): Promise<SiteRecord> {
  await db
    .prepare(
      `INSERT INTO sites (
        slug, name, enabled, allowed_origins_json, tags_json,
        block_contact_info, pending_limit, anonymous_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.slug,
      input.name,
      input.enabled ? 1 : 0,
      JSON.stringify(input.allowedOrigins),
      JSON.stringify(input.tags),
      input.blockContactInfo ? 1 : 0,
      input.pendingLimit,
      input.anonymousName,
      input.nowIso,
      input.nowIso,
    )
    .run();

  const created = await getSiteBySlug(db, input.slug);
  if (!created) {
    throw new Error('Failed to load newly created site');
  }
  return created;
}

export interface UpdateSiteInput {
  slug: string;
  name: string;
  enabled: boolean;
  allowedOrigins: string[];
  tags: string[];
  blockContactInfo: boolean;
  pendingLimit: number | null;
  anonymousName: string | null;
  nowIso: string;
}

export async function updateSite(db: D1Database, input: UpdateSiteInput): Promise<SiteRecord | null> {
  const res = await db
    .prepare(
      `UPDATE sites
       SET name = ?, enabled = ?, allowed_origins_json = ?, tags_json = ?,
           block_contact_info = ?, pending_limit = ?, anonymous_name = ?, updated_at = ?
       WHERE slug = ?`,
    )
    .bind(
      input.name,
      input.enabled ? 1 : 0,
      JSON.stringify(input.allowedOrigins),
      JSON.stringify(input.tags),
      input.blockContactInfo ? 1 : 0,
      input.pendingLimit,
      input.anonymousName,
      input.nowIso,
      input.slug,
    )
    .run();

  if (!res.meta.changes) {
    return null;
  }
  return getSiteBySlug(db, input.slug);
}

export async function listPublicApprovedEntries(
  db: D1Database,
  options: {
    siteId: string;
    limit: number;
    tag?: string;
    cursor?: { createdAt: string; id: string };
  },
): Promise<{ items: PublicEntry[]; nextCursor: string | null }> {
  const clauses: string[] = ['site_id = ?', "status = 'approved'"];
  const binds: unknown[] = [options.siteId];

  if (options.tag) {
    clauses.push('tag = ?');
    binds.push(options.tag);
  }
  if (options.cursor) {
    clauses.push('(created_at < ? OR (created_at = ? AND id < ?))');
    binds.push(options.cursor.createdAt, options.cursor.createdAt, options.cursor.id);
  }

  binds.push(options.limit + 1);

  const sql = `
    SELECT id, author, tag, content, likes, created_at
    FROM guestbook_entries
    WHERE ${clauses.join(' AND ')}
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `;

  const res = await db.prepare(sql).bind(...binds).all<PublicEntryRow>();
  const rows = res.results;
  const hasMore = rows.length > options.limit;
  const slice = hasMore ? rows.slice(0, options.limit) : rows;

  const items: PublicEntry[] = slice.map((row) => ({
    id: row.id,
    author: row.author,
    tag: row.tag,
    content: row.content,
    likes: row.likes,
    createdAt: row.created_at,
  }));

  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({ createdAt: last.created_at, id: last.id, site: options.siteId })
      : null;

  return { items, nextCursor };
}

export async function countPendingEntriesForSite(db: D1Database, siteId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM guestbook_entries WHERE site_id = ? AND status = 'pending'`)
    .bind(siteId)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function hasRecentDuplicateSubmission(
  db: D1Database,
  siteId: string,
  ipHash: string,
  contentHash: string,
  sinceIso: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT id FROM guestbook_entries
       WHERE site_id = ? AND ip_hash = ? AND content_hash = ? AND created_at >= ?
       LIMIT 1`,
    )
    .bind(siteId, ipHash, contentHash, sinceIso)
    .first<{ id: string }>();
  return Boolean(row);
}

export interface CreateEntryInput {
  id: string;
  siteId: string;
  author: string;
  tag: string | null;
  content: string;
  contentHash: string;
  ipHash: string;
  deleteTokenHash: string;
  nowIso: string;
}

export async function createPendingEntry(db: D1Database, input: CreateEntryInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO guestbook_entries (
        id, site_id, author, tag, content, content_hash, status,
        likes, reports_count, ip_hash, delete_token_hash, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.siteId,
      input.author,
      input.tag,
      input.content,
      input.contentHash,
      input.ipHash,
      input.deleteTokenHash,
      input.nowIso,
      input.nowIso,
    )
    .run();
}

export async function incrementApprovedEntryLikes(
  db: D1Database,
  siteId: string,
  entryId: string,
  nowIso: string,
): Promise<{ id: string; likes: number } | null> {
  const res = await db
    .prepare(
      `UPDATE guestbook_entries
       SET likes = likes + 1, updated_at = ?
       WHERE site_id = ? AND id = ? AND status = 'approved'`,
    )
    .bind(nowIso, siteId, entryId)
    .run();

  if (!res.meta.changes) {
    return null;
  }

  const row = await db
    .prepare(
      `SELECT id, likes FROM guestbook_entries
       WHERE site_id = ? AND id = ? AND status = 'approved'`,
    )
    .bind(siteId, entryId)
    .first<{ id: string; likes: number }>();

  return row ?? null;
}

export interface RecordReportResult {
  found: boolean;
  deduplicated: boolean;
  autoPendingTriggered: boolean;
}

export async function recordReportForApprovedEntry(
  db: D1Database,
  options: {
    siteId: string;
    entryId: string;
    ipHash: string;
    reason: string | null;
    dedupSinceIso: string;
    autoPendingThreshold: number;
    nowIso: string;
  },
): Promise<RecordReportResult> {
  const entry = await db
    .prepare(
      `SELECT id, reports_count FROM guestbook_entries
       WHERE site_id = ? AND id = ? AND status = 'approved'`,
    )
    .bind(options.siteId, options.entryId)
    .first<{ id: string; reports_count: number }>();

  if (!entry) {
    return { found: false, deduplicated: false, autoPendingTriggered: false };
  }

  const existing = await db
    .prepare(
      `SELECT id FROM guestbook_reports
       WHERE site_id = ? AND entry_id = ? AND ip_hash = ? AND created_at >= ?
       LIMIT 1`,
    )
    .bind(options.siteId, options.entryId, options.ipHash, options.dedupSinceIso)
    .first<{ id: string }>();

  if (existing) {
    return { found: true, deduplicated: true, autoPendingTriggered: false };
  }

  const reportId = generateId('rpt');
  await db
    .prepare(
      `INSERT INTO guestbook_reports (id, site_id, entry_id, ip_hash, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(reportId, options.siteId, options.entryId, options.ipHash, options.reason, options.nowIso)
    .run();

  await db
    .prepare(
      `UPDATE guestbook_entries
       SET reports_count = reports_count + 1,
           reports_since_approval = reports_since_approval + 1,
           updated_at = ?
       WHERE site_id = ? AND id = ? AND status = 'approved'`,
    )
    .bind(options.nowIso, options.siteId, options.entryId)
    .run();

  const updated = await db
    .prepare(
      `SELECT reports_count, reports_since_approval FROM guestbook_entries
       WHERE site_id = ? AND id = ?`,
    )
    .bind(options.siteId, options.entryId)
    .first<{ reports_count: number; reports_since_approval: number }>();

  let autoPendingTriggered = false;
  if (updated && updated.reports_since_approval >= options.autoPendingThreshold) {
    const moved = await db
      .prepare(
        `UPDATE guestbook_entries
         SET status = 'pending',
             moderation_reason = '举报达到阈值，自动转回待审核',
             moderated_by = 'system',
             moderated_at = ?,
             updated_at = ?
         WHERE site_id = ? AND id = ? AND status = 'approved'`,
      )
      .bind(options.nowIso, options.nowIso, options.siteId, options.entryId)
      .run();

    if (moved.meta.changes > 0) {
      autoPendingTriggered = true;
      await insertAuditLog(db, {
        siteId: options.siteId,
        actor: 'system',
        action: 'entry_auto_pending_by_report',
        targetType: 'guestbook_entry',
        targetId: options.entryId,
        detail: {
          reportsCount: updated.reports_count,
          reportsSinceApproval: updated.reports_since_approval,
          threshold: options.autoPendingThreshold,
        },
        nowIso: options.nowIso,
      });
    }
  }

  return { found: true, deduplicated: false, autoPendingTriggered };
}

export async function getEntryForAuthorDelete(
  db: D1Database,
  siteId: string,
  entryId: string,
): Promise<{ id: string; status: EntryStatus; deleteTokenHash: string } | null> {
  const row = await db
    .prepare(
      `SELECT id, status, delete_token_hash
       FROM guestbook_entries
       WHERE site_id = ? AND id = ?`,
    )
    .bind(siteId, entryId)
    .first<{ id: string; status: EntryStatus; delete_token_hash: string }>();

  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    deleteTokenHash: row.delete_token_hash,
  };
}

export async function markEntryDeletedByAuthor(
  db: D1Database,
  siteId: string,
  entryId: string,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE guestbook_entries
       SET status = 'deleted', updated_at = ?
       WHERE site_id = ? AND id = ?`,
    )
    .bind(nowIso, siteId, entryId)
    .run();
}

export async function listAdminEntries(
  db: D1Database,
  options: {
    siteId?: string;
    status?: EntryStatus;
    q?: string;
    limit: number;
    cursor?: { createdAt: string; id: string };
  },
): Promise<{ items: AdminEntry[]; nextCursor: string | null }> {
  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (options.siteId) {
    clauses.push('e.site_id = ?');
    binds.push(options.siteId);
  }
  if (options.status) {
    clauses.push('e.status = ?');
    binds.push(options.status);
  }
  if (options.q) {
    const pattern = `%${escapeLikePattern(options.q)}%`;
    clauses.push(`(e.author LIKE ? ESCAPE '\\' OR e.content LIKE ? ESCAPE '\\')`);
    binds.push(pattern, pattern);
  }
  if (options.cursor) {
    clauses.push('(e.created_at < ? OR (e.created_at = ? AND e.id < ?))');
    binds.push(options.cursor.createdAt, options.cursor.createdAt, options.cursor.id);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  binds.push(options.limit + 1);

  const sql = `
    SELECT
      e.id, e.site_id, s.name AS site_name, e.author, e.tag, e.content,
      e.status, e.likes, e.reports_count, e.moderation_reason,
      e.moderated_by, e.moderated_at, e.created_at, e.updated_at
    FROM guestbook_entries e
    INNER JOIN sites s ON s.slug = e.site_id
    ${whereSql}
    ORDER BY e.created_at DESC, e.id DESC
    LIMIT ?
  `;

  const res = await db.prepare(sql).bind(...binds).all<AdminEntryRow>();
  const rows = res.results;
  const hasMore = rows.length > options.limit;
  const slice = hasMore ? rows.slice(0, options.limit) : rows;

  const items = slice.map(mapAdminEntryRow);
  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({ createdAt: last.created_at, id: last.id, site: options.siteId ?? null })
      : null;

  return { items, nextCursor };
}

export async function exportAdminEntries(
  db: D1Database,
  options: {
    siteId?: string;
    status?: EntryStatus;
    q?: string;
    maxRows?: number;
  },
): Promise<AdminEntry[]> {
  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (options.siteId) {
    clauses.push('e.site_id = ?');
    binds.push(options.siteId);
  }
  if (options.status) {
    clauses.push('e.status = ?');
    binds.push(options.status);
  }
  if (options.q) {
    const pattern = `%${escapeLikePattern(options.q)}%`;
    clauses.push(`(e.author LIKE ? ESCAPE '\\' OR e.content LIKE ? ESCAPE '\\')`);
    binds.push(pattern, pattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = options.maxRows ?? 10_000;
  binds.push(limit);

  const sql = `
    SELECT
      e.id, e.site_id, s.name AS site_name, e.author, e.tag, e.content,
      e.status, e.likes, e.reports_count, e.moderation_reason,
      e.moderated_by, e.moderated_at, e.created_at, e.updated_at
    FROM guestbook_entries e
    INNER JOIN sites s ON s.slug = e.site_id
    ${whereSql}
    ORDER BY e.created_at DESC, e.id DESC
    LIMIT ?
  `;

  const res = await db.prepare(sql).bind(...binds).all<AdminEntryRow>();
  return res.results.map(mapAdminEntryRow);
}

export async function updateEntryStatusByAdmin(
  db: D1Database,
  options: {
    entryId: string;
    siteId?: string;
    status: EntryStatus;
    reason: string | null;
    nowIso: string;
  },
): Promise<{ previousStatus: EntryStatus; entry: AdminEntry } | null> {
  const existing = options.siteId
    ? await db
        .prepare(`SELECT id, site_id, status FROM guestbook_entries WHERE site_id = ? AND id = ?`)
        .bind(options.siteId, options.entryId)
        .first<{ id: string; site_id: string; status: EntryStatus }>()
    : await db
        .prepare(`SELECT id, site_id, status FROM guestbook_entries WHERE id = ?`)
        .bind(options.entryId)
        .first<{ id: string; site_id: string; status: EntryStatus }>();

  if (!existing) {
    return null;
  }

  const resetReportCounterSql =
    options.status === 'approved' ? ', reports_since_approval = 0' : '';

  await db
    .prepare(
      `UPDATE guestbook_entries
       SET status = ?,
           moderation_reason = ?,
           moderated_by = 'admin',
           moderated_at = ?,
           updated_at = ?${resetReportCounterSql}
       WHERE site_id = ? AND id = ?`,
    )
    .bind(options.status, options.reason, options.nowIso, options.nowIso, existing.site_id, existing.id)
    .run();

  const updated = await db
    .prepare(
      `SELECT
        e.id, e.site_id, s.name AS site_name, e.author, e.tag, e.content,
        e.status, e.likes, e.reports_count, e.moderation_reason,
        e.moderated_by, e.moderated_at, e.created_at, e.updated_at
       FROM guestbook_entries e
       INNER JOIN sites s ON s.slug = e.site_id
       WHERE e.site_id = ? AND e.id = ?`,
    )
    .bind(existing.site_id, existing.id)
    .first<AdminEntryRow>();

  if (!updated) return null;
  return { previousStatus: existing.status, entry: mapAdminEntryRow(updated) };
}

export async function insertAuditLog(
  db: D1Database,
  input: {
    siteId: string | null;
    actor: string;
    action: string;
    targetType: string;
    targetId: string | null;
    detail?: Record<string, unknown> | null;
    nowIso: string;
  },
): Promise<void> {
  const id = generateId('aud');
  await db
    .prepare(
      `INSERT INTO audit_logs (id, site_id, actor, action, target_type, target_id, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.siteId,
      input.actor,
      input.action,
      input.targetType,
      input.targetId,
      input.detail ? JSON.stringify(input.detail) : null,
      input.nowIso,
    )
    .run();
}

export async function listAuditLogs(
  db: D1Database,
  options: { siteId?: string; limit: number },
): Promise<AuditLogRecord[]> {
  const sql = options.siteId
    ? `SELECT id, site_id, actor, action, target_type, target_id, detail_json, created_at
       FROM audit_logs
       WHERE site_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    : `SELECT id, site_id, actor, action, target_type, target_id, detail_json, created_at
       FROM audit_logs
       ORDER BY created_at DESC, id DESC
       LIMIT ?`;

  const stmt = options.siteId
    ? db.prepare(sql).bind(options.siteId, options.limit)
    : db.prepare(sql).bind(options.limit);

  const res = await stmt.all<{
    id: string;
    site_id: string | null;
    actor: string;
    action: string;
    target_type: string;
    target_id: string | null;
    detail_json: string | null;
    created_at: string;
  }>();

  return res.results.map((row) => {
    let detail: Record<string, unknown> | null = null;
    if (row.detail_json) {
      try {
        detail = JSON.parse(row.detail_json) as Record<string, unknown>;
      } catch {
        detail = null;
      }
    }
    return {
      id: row.id,
      site: row.site_id,
      actor: row.actor,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      detail,
      createdAt: row.created_at,
    };
  });
}

export async function getBlockedWordsForSite(db: D1Database, siteId: string): Promise<string[]> {
  const res = await db
    .prepare(
      `SELECT word FROM blocked_words
       WHERE site_id IS NULL OR site_id = ?`,
    )
    .bind(siteId)
    .all<{ word: string }>();
  return res.results.map((r) => r.word);
}

export async function listBlockedWords(
  db: D1Database,
  siteId?: string,
): Promise<BlockedWordRecord[]> {
  const stmt = siteId
    ? db
        .prepare(
          `SELECT id, site_id, word, created_at FROM blocked_words
           WHERE site_id = ? ORDER BY created_at DESC`,
        )
        .bind(siteId)
    : db.prepare(
        `SELECT id, site_id, word, created_at FROM blocked_words
         ORDER BY created_at DESC`,
      );

  const res = await stmt.all<{
    id: string;
    site_id: string | null;
    word: string;
    created_at: string;
  }>();

  return res.results.map((row) => ({
    id: row.id,
    site: row.site_id,
    word: row.word,
    createdAt: row.created_at,
  }));
}

export async function addBlockedWord(
  db: D1Database,
  input: { siteId: string | null; word: string; nowIso: string },
): Promise<BlockedWordRecord> {
  const id = generateId('bw');
  await db
    .prepare(
      `INSERT INTO blocked_words (id, site_id, word, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(id, input.siteId, input.word, input.nowIso)
    .run();
  return {
    id,
    site: input.siteId,
    word: input.word,
    createdAt: input.nowIso,
  };
}

export async function deleteBlockedWord(db: D1Database, id: string): Promise<BlockedWordRecord | null> {
  const existing = await db
    .prepare(`SELECT id, site_id, word, created_at FROM blocked_words WHERE id = ?`)
    .bind(id)
    .first<{ id: string; site_id: string | null; word: string; created_at: string }>();
  if (!existing) return null;

  await db.prepare(`DELETE FROM blocked_words WHERE id = ?`).bind(id).run();
  return {
    id: existing.id,
    site: existing.site_id,
    word: existing.word,
    createdAt: existing.created_at,
  };
}
