import type { RuntimeConfig } from './types.js';
import { ApiError } from './http.js';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export async function verifyTurnstileIfEnabled(
  config: RuntimeConfig,
  token: string | undefined,
  clientIp: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!config.turnstileEnabled || !config.turnstileSecretKey) {
    return;
  }
  const trimmed = token?.trim();
  if (!trimmed) {
    throw new ApiError(422, 'TURNSTILE_REQUIRED', '请先完成人机验证后再提交');
  }

  const form = new URLSearchParams();
  form.set('secret', config.turnstileSecretKey);
  form.set('response', trimmed);
  if (clientIp && clientIp !== '0.0.0.0') {
    form.set('remoteip', clientIp);
  }

  let ok = false;
  try {
    const response = await fetchFn(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (response.ok) {
      const data = (await response.json()) as { success?: boolean };
      ok = data.success === true;
    }
  } catch {
    throw new ApiError(503, 'TURNSTILE_UNAVAILABLE', '人机验证服务暂时不可用，请稍后重试');
  }

  if (!ok) {
    throw new ApiError(422, 'TURNSTILE_FAILED', '人机验证未通过，请刷新后重试');
  }
}
