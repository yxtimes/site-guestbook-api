-- Seed the four existing sites. Intentionally creates ZERO demo guestbook entries.

INSERT OR IGNORE INTO sites (
  slug,
  name,
  enabled,
  allowed_origins_json,
  tags_json,
  block_contact_info,
  pending_limit,
  anonymous_name,
  created_at,
  updated_at
) VALUES
  (
    'site-a',
    'Example Site A',
    1,
    '["https://site-a.example.com"]',
    '["luck","idea","math","bug"]',
    1,
    NULL,
    NULL,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z'
  ),
  (
    'site-b',
    'Example Site B',
    1,
    '["https://site-b.example.com","https://site-b-alt.example.com","https://site-b-preview.example.com"]',
    '["general","idea","bug"]',
    1,
    NULL,
    NULL,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z'
  ),
  (
    'site-c',
    'Example Site C',
    1,
    '["https://site-c.example.com","https://site-c-alt.example.com"]',
    '["general","idea","bug"]',
    1,
    NULL,
    NULL,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z'
  ),
  (
    'site-d',
    'Example Site D',
    1,
    '["https://site-d.example.com"]',
    '["general","idea","bug"]',
    1,
    NULL,
    NULL,
    '2026-12-27T00:00:00.000Z',
    '2026-12-27T00:00:00.000Z'
  );
