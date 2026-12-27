-- Multi-tenant Site Guestbook API initial schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS sites (
  slug TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  allowed_origins_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  block_contact_info INTEGER NOT NULL DEFAULT 1 CHECK (block_contact_info IN (0, 1)),
  pending_limit INTEGER,
  anonymous_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guestbook_entries (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(slug),
  author TEXT NOT NULL,
  tag TEXT,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'deleted')),
  likes INTEGER NOT NULL DEFAULT 0 CHECK (likes >= 0),
  reports_count INTEGER NOT NULL DEFAULT 0 CHECK (reports_count >= 0),
  reports_since_approval INTEGER NOT NULL DEFAULT 0 CHECK (reports_since_approval >= 0),
  ip_hash TEXT NOT NULL,
  delete_token_hash TEXT NOT NULL,
  moderation_reason TEXT,
  moderated_by TEXT,
  moderated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entries_site_status_created
  ON guestbook_entries (site_id, status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_entries_site_status_tag_created
  ON guestbook_entries (site_id, status, tag, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_entries_site_ip_dup
  ON guestbook_entries (site_id, ip_hash, content_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entries_created_id
  ON guestbook_entries (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS guestbook_reports (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(slug),
  entry_id TEXT NOT NULL REFERENCES guestbook_entries(id),
  ip_hash TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_dedup
  ON guestbook_reports (site_id, entry_id, ip_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  site_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  action TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, ip_hash, action, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires
  ON rate_limits (expires_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_site_created
  ON audit_logs (site_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_created
  ON audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS blocked_words (
  id TEXT PRIMARY KEY NOT NULL,
  site_id TEXT REFERENCES sites(slug),
  word TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_blocked_words_unique
  ON blocked_words (COALESCE(site_id, ''), LOWER(word));
