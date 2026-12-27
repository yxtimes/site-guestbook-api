import { MAX_REQUEST_BODY_BYTES } from './config.js';
import { normalizeOrigin } from './validation.js';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers?: Record<string, string>;

  constructor(status: number, code: string, message: string, headers?: Record<string, string>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function applyBaseSecurityHeaders(headers: Headers): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', 'DENY');
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
  cacheControl = 'no-store',
): Response {
  const headers = new Headers();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', cacheControl);
  applyBaseSecurityHeaders(headers);
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return jsonResponse({ error: { code, message } }, status, extraHeaders, 'no-store');
}

export function buildCorsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Access-Control-Expose-Headers'] = 'Retry-After';
  }
  return headers;
}

/**
 * Runs a handler after CORS origin validation has already succeeded so that
 * any thrown ApiError (4xx/5xx) or unexpected 500 still carries the validated
 * CORS headers, allowing browser clients to read error payloads and Retry-After.
 * Never call this before enforceCors() succeeds.
 */
export async function runWithCors(
  corsHeaders: Record<string, string>,
  fn: () => Promise<Response>,
): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) {
      throw new ApiError(err.status, err.code, err.message, {
        ...corsHeaders,
        ...(err.headers ?? {}),
      });
    }
    return errorResponse(500, 'INTERNAL_ERROR', 'Internal server error', corsHeaders);
  }
}

/**
 * Validates Origin against an exact allowlist.
 * - No Origin header -> allowed (for curl / server-side testing), no ACAO emitted.
 * - Origin present and in allowlist -> allowed, echo exact normalized Origin.
 * - Origin present and NOT in allowlist -> throws 403 ORIGIN_NOT_ALLOWED.
 * Never emits `Access-Control-Allow-Origin: *`.
 */
export function enforceCors(
  request: Request,
  allowedOrigins: readonly string[],
): string | null {
  const rawOrigin = request.headers.get('Origin');
  if (!rawOrigin) {
    return null;
  }
  const normalized = normalizeOrigin(rawOrigin);
  if (!normalized || !allowedOrigins.includes(normalized)) {
    throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Origin is not allowed for this site');
  }
  return normalized;
}

export function preflightResponse(
  allowedOrigin: string | null,
  methods: string,
  allowHeaders: string,
): Response {
  const headers = new Headers();
  applyBaseSecurityHeaders(headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Vary', 'Origin');
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Access-Control-Allow-Methods', methods);
    headers.set('Access-Control-Allow-Headers', allowHeaders);
    headers.set('Access-Control-Max-Age', '86400');
  }
  return new Response(null, { status: 204, headers });
}

function checkJsonDepth(value: unknown, maxDepth: number, current = 0): boolean {
  if (current > maxDepth) return false;
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!checkJsonDepth(item, maxDepth, current + 1)) return false;
    }
    return true;
  }
  for (const val of Object.values(value as Record<string, unknown>)) {
    if (!checkJsonDepth(val, maxDepth, current + 1)) return false;
  }
  return true;
}

export async function readOptionalJsonObjectBody(
  request: Request,
  options: { maxBytes?: number; maxDepth?: number; requireContentType?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const maxBytes = options.maxBytes ?? MAX_REQUEST_BODY_BYTES;
  const maxDepth = options.maxDepth ?? 4;
  const requireContentType = options.requireContentType ?? true;

  if (requireContentType) {
    const contentType = request.headers.get('Content-Type') ?? '';
    const mediaType = contentType.split(';')[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
      throw new ApiError(400, 'INVALID_CONTENT_TYPE', 'Content-Type must be application/json');
    }
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes limit`);
    }
  }

  // Read with strict byte limit even when Content-Length is omitted or spoofed.
  const reader = request.body?.getReader();
  let rawText = '';
  if (reader) {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel();
            throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes limit`);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawText = new TextDecoder('utf-8').decode(merged);
  } else {
    rawText = await request.text();
    const byteLength = new TextEncoder().encode(rawText).byteLength;
    if (byteLength > maxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes limit`);
    }
  }

  if (rawText.trim().length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body contains malformed JSON');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be a JSON object');
  }

  if (!checkJsonDepth(parsed, maxDepth)) {
    throw new ApiError(400, 'JSON_TOO_DEEP', 'JSON nesting exceeds allowed depth');
  }

  return parsed as Record<string, unknown>;
}

export async function readJsonObjectBody(
  request: Request,
  options: { maxBytes?: number; maxDepth?: number; requireContentType?: boolean } = {},
): Promise<Record<string, unknown>> {
  const parsed = await readOptionalJsonObjectBody(request, options);
  if (parsed === null) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be a valid JSON object');
  }
  return parsed;
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return '0.0.0.0';
}
