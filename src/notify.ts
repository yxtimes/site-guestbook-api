import type { Env, RuntimeConfig } from './types.js';
import { signFeishuWebhook } from './crypto.js';

export interface PendingEntryNotification {
  siteSlug: string;
  siteName: string;
  entryId: string;
  author: string;
  tag: string | null;
  content: string;
  createdAt: string;
}

export interface QueueFullNotification {
  siteSlug: string;
  siteName: string;
  pendingCount: number;
  limit: number;
  timestamp: string;
}

async function postToFeishu(
  env: Env,
  text: string,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<void> {
  const webhookUrl = env.FEISHU_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return;
  }

  const payload: Record<string, unknown> = {
    msg_type: 'text',
    content: { text },
  };

  const secret = env.FEISHU_WEBHOOK_SECRET?.trim();
  if (secret) {
    const timestamp = String(Math.floor(nowMs / 1000));
    payload.timestamp = timestamp;
    payload.sign = await signFeishuWebhook(timestamp, secret);
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetchFn(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Notification failure must NEVER affect guestbook submission or leak secrets.
  }
}

export async function notifyFeishuPendingEntry(
  env: Env,
  config: RuntimeConfig,
  info: PendingEntryNotification,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<void> {
  if (!env.FEISHU_WEBHOOK_URL?.trim()) {
    return;
  }
  const preview = info.content.length > 160 ? `${info.content.slice(0, 160)}...` : info.content;
  const adminUrl = `${config.publicBaseUrl}/admin`;
  const lines = [
    '【新留言待审核】',
    `站点：${info.siteName} (${info.siteSlug})`,
    `作者：${info.author}`,
    `标签：${info.tag ?? '无'}`,
    `正文：${preview}`,
    `时间：${info.createdAt}`,
    `ID：${info.entryId}`,
    `审核入口：${adminUrl}`,
  ];
  await postToFeishu(env, lines.join('\n'), fetchFn, nowMs);
}

export async function notifyFeishuPendingQueueFull(
  env: Env,
  config: RuntimeConfig,
  info: QueueFullNotification,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<void> {
  if (!env.FEISHU_WEBHOOK_URL?.trim()) {
    return;
  }
  const adminUrl = `${config.publicBaseUrl}/admin`;
  const lines = [
    '【告警：待审核留言队列已满】',
    `站点：${info.siteName} (${info.siteSlug})`,
    `当前待审核：${info.pendingCount} / ${info.limit}`,
    `时间：${info.timestamp}`,
    `请尽快登录后台清理：${adminUrl}`,
  ];
  await postToFeishu(env, lines.join('\n'), fetchFn, nowMs);
}
