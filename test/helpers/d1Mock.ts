import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { AppDependencies, Env } from '../../src/types.js';
import { handleRequest } from '../../src/app.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const MIGRATION_0001 = readFileSync(resolve(ROOT, 'migrations/0001_init.sql'), 'utf-8');
const MIGRATION_0002 = readFileSync(resolve(ROOT, 'migrations/0002_seed_sites.sql'), 'utf-8');

class SqliteD1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: SQLInputValue[];

  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    const converted = values.map((v) => {
      if (v === undefined) return null;
      if (typeof v === 'boolean') return v ? 1 : 0;
      return v as SQLInputValue;
    });
    return new SqliteD1PreparedStatement(this.db, this.sql, converted) as unknown as D1PreparedStatement;
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T) ?? null;
    }
    return { ...row } as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...this.params);
    return {
      results: [] as T[],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
        changed_db: Number(info.changes) > 0,
        changes: Number(info.changes),
      },
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as Record<string, unknown>[];
    return {
      results: rows.map((r) => ({ ...r })) as T[],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as Record<string, unknown>[];
    return rows.map((r) => Object.values(r)) as T[];
  }
}

export function createSqliteD1(): { db: D1Database; rawDb: DatabaseSync } {
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  rawDb.exec(MIGRATION_0001);
  rawDb.exec(MIGRATION_0002);

  const db = {
    prepare(query: string): D1PreparedStatement {
      return new SqliteD1PreparedStatement(rawDb, query) as unknown as D1PreparedStatement;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      for (const s of statements) {
        results.push(await s.all<T>());
      }
      return results;
    },
    async exec(query: string): Promise<D1ExecResult> {
      rawDb.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
    withSession(): D1DatabaseSession {
      throw new Error('withSession not implemented in test mock');
    },
  } as unknown as D1Database;

  return { db, rawDb };
}

export const TEST_ADMIN_TOKEN = 'test-admin-secret-token-very-long-and-random-123456';
export const TEST_IP_SALT = 'test-ip-hash-salt-very-long-and-random-654321';

export interface TestHarness {
  env: Env;
  rawDb: DatabaseSync;
  fetchCalls: Array<{ url: string; init?: RequestInit }>;
  setFetchImpl: (fn: typeof fetch) => void;
  advanceSeconds: (seconds: number) => void;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  adminRequest: (path: string, init?: RequestInit) => Promise<Response>;
  flushWaitUntil: () => Promise<void>;
  close: () => void;
}

export function createTestHarness(envOverrides: Partial<Env> = {}): TestHarness {
  const { db, rawDb } = createSqliteD1();
  let currentNowMs = Date.parse('2026-12-27T12:00:00.000Z');
  const waitUntilPromises: Promise<unknown>[] = [];
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

  let fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const env: Env = {
    DB: db,
    ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    IP_HASH_SALT: TEST_IP_SALT,
    PUBLIC_BASE_URL: 'https://api.example.com',
    DEFAULT_ANONYMOUS_NAME: '匿名',
    MAX_AUTHOR_LENGTH: '24',
    MAX_CONTENT_LENGTH: '300',
    MAX_PENDING_PER_SITE: '200',
    RATE_LIMIT_SUBMIT_MAX: '20',
    RATE_LIMIT_SUBMIT_WINDOW_SECONDS: '600',
    RATE_LIMIT_LIKE_MAX: '30',
    RATE_LIMIT_LIKE_WINDOW_SECONDS: '60',
    RATE_LIMIT_REPORT_MAX: '10',
    RATE_LIMIT_REPORT_WINDOW_SECONDS: '600',
    DUPLICATE_WINDOW_SECONDS: '600',
    REPORT_DEDUP_WINDOW_SECONDS: '86400',
    REPORT_AUTO_PENDING_THRESHOLD: '3',
    BLOCK_CONTACT_INFO_DEFAULT: 'true',
    PUBLIC_CACHE_MAX_AGE: '15',
    ...envOverrides,
  };

  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise);
    },
    passThroughOnException() {
      // no-op
    },
    props: {},
  } as unknown as ExecutionContext;

  const deps: AppDependencies = {
    now: () => new Date(currentNowMs),
    fetchFn: (input, init) => fetchImpl(input, init),
  };

  const request = (path: string, init: RequestInit = {}) => {
    const url = path.startsWith('http') ? path : `https://api.example.com${path}`;
    const req = new Request(url, init);
    return handleRequest(req, env, ctx, deps);
  };

  const adminRequest = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${TEST_ADMIN_TOKEN}`);
    return request(path, { ...init, headers });
  };

  return {
    env,
    rawDb,
    fetchCalls,
    setFetchImpl(fn: typeof fetch) {
      fetchImpl = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push({ url, init });
        return fn(input, init);
      };
    },
    advanceSeconds(seconds: number) {
      currentNowMs += seconds * 1000;
    },
    request,
    adminRequest,
    async flushWaitUntil() {
      while (waitUntilPromises.length > 0) {
        const batch = waitUntilPromises.splice(0, waitUntilPromises.length);
        await Promise.allSettled(batch);
      }
    },
    close() {
      rawDb.close();
    },
  };
}
