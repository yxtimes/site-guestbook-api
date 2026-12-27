# 部署与运维手册（Operations Guide）

本文档面向部署与运维负责人，说明如何在 Cloudflare Workers + D1 上线、配置密钥、管理站点、备份导出、轮换凭证以及排查故障。

> 注意：仓库中的 `wrangler.toml` 与 `.dev.vars.example` 仅含占位值，**严禁将真实 `database_id`、`ADMIN_TOKEN`、`IP_HASH_SALT` 或 Webhook 密钥提交到 Git 仓库**。

---

## 1. 首次生产部署步骤

### 1.1 创建 Cloudflare D1 数据库

```bash
npx wrangler d1 create site-guestbook-db
```

将命令输出的 `database_id` 填入部署用的 `wrangler.toml`（不要提交真实 ID 到公开仓库），并取消注释自定义域名路由：

```toml
routes = [
  { pattern = "api.example.com", custom_domain = true }
]
```

### 1.2 应用 D1 迁移（建表 + 初始化 4 个现有站点）

```bash
npm run db:migrate:remote
```

迁移包含：
- `migrations/0001_init.sql`：创建 `sites`、`guestbook_entries`、`guestbook_reports`、`rate_limits`、`audit_logs`、`blocked_words` 表与索引。
- `migrations/0002_seed_sites.sql`：使用 `INSERT OR IGNORE` 初始化 `site-a`、`site-b`、`site-c`、`site-d` 四个站点，**不插入任何演示留言**。

### 1.3 生成并注入生产 Secret

使用高熵随机生成器创建密钥（本地仅存在 `chmod 600` 的受控密钥文件中）：

```bash
# 生成 256-bit 随机值参考：
openssl rand -base64 32   # 用于 ADMIN_TOKEN
openssl rand -hex 32      # 用于 IP_HASH_SALT
```

通过 Wrangler 注入为 Worker Secret：

```bash
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put IP_HASH_SALT

# 可选：按需配置
npx wrangler secret put FEISHU_WEBHOOK_URL
npx wrangler secret put FEISHU_WEBHOOK_SECRET
npx wrangler secret put TURNSTILE_SITE_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put BLOCKED_WORDS
```

### 1.4 部署 Worker

```bash
npx wrangler deploy
```

### 1.5 部署后终验清单

```bash
BASE="https://api.example.com"

# 1. 健康检查应返回 200
curl -i "$BASE/healthz"

# 2. 未带 token 访问管理接口应返回 401
curl -i "$BASE/v1/admin/sites"

# 3. 未知站点应返回 404，绝不回退默认站点
curl -i "$BASE/v1/sites/nonexistent/guestbook"

# 4. 校验初始站点为空列表
curl -sS "$BASE/v1/sites/site-a/guestbook"

# 5. 校验 /admin 包含 X-Robots-Tag: noindex, nofollow
curl -I "$BASE/admin"

# 6. 校验跨站 Origin 被 403 拒绝（A 站 Origin 访问 B 站）
curl -i -H "Origin: https://site-a.example.com" "$BASE/v1/sites/site-b/guestbook"
```

---

## 2. 管理后台与管理 API 使用

- **Web 管理后台**：访问 `https://api.example.com/admin`（响应头已带 `X-Robots-Tag: noindex, nofollow`、`Cache-Control: no-store` 与动态 CSP nonce）。
- 输入 `ADMIN_TOKEN` 登录；令牌仅存放在浏览器当前标签页的 `sessionStorage`，关闭标签页即失效，绝不写入 `localStorage` 或 URL。
- 管理接口均要求请求头 `Authorization: Bearer <ADMIN_TOKEN>`（**禁止**通过 URL query 传 token，传 `?token=` 会被直接拒绝返回 `400`）。

### 常用管理 API 示例

```bash
BASE="https://api.example.com"
# 假设已在受控 shell 中 export ADMIN_TOKEN="..."

# 查看所有站点与统计
curl -sS "$BASE/v1/admin/sites" \
  -H "Authorization: Bearer $ADMIN_TOKEN"

# 注册新站点（默认零留言、独立租户空间；重复 slug 返回 409 不会覆盖）
curl -sS -X POST "$BASE/v1/admin/sites" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "newsite",
    "name": "新站点名称",
    "allowedOrigins": ["https://newsite.example.com"],
    "tags": ["general", "idea", "bug"],
    "enabled": true,
    "blockContactInfo": true
  }'

# 修改已有站点配置（如新增 Origin、停用站点、调整 pendingLimit）
curl -sS -X PATCH "$BASE/v1/admin/sites/newsite" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "allowedOrigins": ["https://newsite.example.com", "https://newsite-alt.example.com"],
    "enabled": true
  }'

# 按站点筛选待审核留言
curl -sS "$BASE/v1/admin/guestbook?site=site-a&status=pending&limit=20" \
  -H "Authorization: Bearer $ADMIN_TOKEN"

# 审核通过 / 拒绝（建议携带 site 字段作为防跨站误操作保护）
curl -sS -X POST "$BASE/v1/admin/guestbook/<ENTRY_ID>/status" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"site":"site-a","status":"approved","reason":"审核通过"}'

# 管理员软删除（可选 JSON body 携带 reason）
curl -sS -X DELETE "$BASE/v1/admin/guestbook/<ENTRY_ID>?site=site-a" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"reason":"人工确认删除"}'

# 查看审计日志（不含任何密钥/token）
curl -sS "$BASE/v1/admin/audit?site=site-a&limit=50" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

---

## 3. 备份与数据导出

### 3.1 按站点或全量导出 CSV（业务数据）

```bash
# 仅导出 site-a 站点（严格隔离，绝不含其他站点数据，也不含 deleteToken）
curl -sS "$BASE/v1/admin/export?site=site-a&format=csv" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -o "guestbook-site-a-$(date -u +%Y%m%d).csv"

# 导出全部站点（仅管理员显式不传 site 时）
curl -sS "$BASE/v1/admin/export?format=csv" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -o "guestbook-all-$(date -u +%Y%m%d).csv"
```

导出文件包含 UTF-8 BOM（Excel 直接打开不乱码），并对以 `= + - @` 开头的单元格做了公式注入转义。每次导出都会自动记录一条 `export_csv` 审计日志。

### 3.2 D1 数据库完整快照备份（灾备）

建议运维定期执行 D1 导出并加密归档到离线存储（例如每周一次）：

```bash
npx wrangler d1 export site-guestbook-db --remote \
  --output "backup-site-guestbook-$(date -u +%Y%m%d).sql"
```

---

## 4. 密钥轮换

### 4.1 轮换 `ADMIN_TOKEN`

1. 生成新令牌：`openssl rand -base64 32`。
2. 执行 `npx wrangler secret put ADMIN_TOKEN` 写入新值。
3. 生效后旧令牌立即返回 `401`，已打开的 `/admin` 页面会在下一次请求自动退出要求重新登录。
4. 同步更新受控密码管理器 / 运维 `600` 权限凭据文件。

### 4.2 轮换 `IP_HASH_SALT`

1. 生成新盐：`openssl rand -hex 32`。
2. 执行 `npx wrangler secret put IP_HASH_SALT`。
3. 影响说明：
   - 已有留言的访客 `deleteToken` 使用独立 SHA-256 哈希，**不受 `IP_HASH_SALT` 轮换影响**。
   - 当前时间窗口内的 IP 限流与重复提交/举报去重计数会按新哈希重新计数，建议在低峰期操作。

---

## 5. 可选能力配置

### 5.1 启用飞书 Webhook 通知

1. 在飞书群中添加自定义机器人，获取 Webhook URL；强烈建议同时开启机器人「签名校验」并获取签名密钥。
2. 写入 Worker Secret：
   ```bash
   npx wrangler secret put FEISHU_WEBHOOK_URL
   npx wrangler secret put FEISHU_WEBHOOK_SECRET
   ```
3. 触发时机：
   - 每次有新留言进入 `pending` 队列时异步推送（含站点、作者、标签、正文摘要、时间与 `/admin` 链接，绝不包含 `ADMIN_TOKEN`、`deleteToken` 或原始 IP）。
   - 某站点 `pending` 队列达到上限拒绝新提交时推送告警。
4. 停用方法：将 `FEISHU_WEBHOOK_URL` 置空或删除该 Secret，服务即静默跳过通知。

### 5.2 启用 Cloudflare Turnstile 人机验证

1. 在 Cloudflare Dashboard → Turnstile 创建 Widget，将各接入站点域名加入允许域名列表，获取 `Site Key` 与 `Secret Key`。
2. 同时配置两个 Secret（两者均非空时自动启用）：
   ```bash
   npx wrangler secret put TURNSTILE_SITE_KEY
   npx wrangler secret put TURNSTILE_SECRET_KEY
   ```
3. 启用后，`GET /v1/sites/{site}/meta` 会返回 `turnstile: { enabled: true, siteKey: "..." }`（绝不暴露 `Secret Key`），各站点前端按 `meta` 自动渲染 Turnstile 并在提交时携带 `turnstileToken`。

### 5.3 屏蔽词管理

支持两种来源叠加生效（匹配大小写不敏感、自动去除零宽字符，命中时仅返回通用拒绝文案，不泄露具体命中词）：
- **环境变量 `BLOCKED_WORDS`**：逗号分隔全局词表（`wrangler secret put BLOCKED_WORDS`）。
- **数据库动态词表**：通过 `/admin` → 「屏蔽词」页或 `POST /v1/admin/blocked-words`（可设全局或仅针对某个站点）。

---

## 6. 监控与常见排障

| 现象 | 可能原因 | 排查与处理 |
| --- | --- | --- |
| `/healthz` 返回 `503` | D1 绑定失效或未执行迁移 | 检查 `wrangler.toml` 的 `binding = "DB"` 与 `database_id`，确认已运行 `db:migrate:remote` |
| `/v1/admin/*` 返回 `503 ADMIN_NOT_CONFIGURED` | 未配置 `ADMIN_TOKEN` Secret | 执行 `npx wrangler secret put ADMIN_TOKEN` |
| 写接口返回 `503 SERVICE_MISCONFIGURED` | 未配置 `IP_HASH_SALT` Secret | 执行 `npx wrangler secret put IP_HASH_SALT` |
| 前端报 `403 ORIGIN_NOT_ALLOWED` | 站点页面 Origin 未在对应 `site` 的 `allowedOrigins` 中 | 在 `/admin` → 站点管理核对精确 Origin（含协议与端口，无末尾 `/`） |
| 提交报 `503 PENDING_QUEUE_FULL` | 该站点待审核留言达到 `pendingLimit`（默认 200） | 登录 `/admin` 筛选该站点 `pending` 留言进行清理审核 |
| 某条已审核留言突然从公开列表消失 | 被举报达到 `REPORT_AUTO_PENDING_THRESHOLD` 自动转回 `pending`，或被作者本人删除 | 登录 `/admin` 查看该站点 `pending` / `deleted` 列表与审计日志 |
| 限流表增长担忧 | 高并发写操作产生 `rate_limits` 行 | 每次限流检查会自动清理已过期记录（`DELETE FROM rate_limits WHERE expires_at <= ?`），无需手动清理 |
