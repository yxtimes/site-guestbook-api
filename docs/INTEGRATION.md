# 站点前端接入指南（Integration Guide）

本文档面向需要接入共享留言板后端的各静态站点开发者。后端部署后统一入口为 `https://api.example.com`。

---

## 1. P0 接入铁律：严格站点隔离

1. **每个站点必须使用自己唯一的 `site` slug**：严禁多个站点共用同一个 `site` slug，严禁在 A 站页面请求或展示 B 站的留言。
2. **新站点必须先注册再接入**：在前端上线前，请联系运维/管理员在管理后台注册专属 `site` slug，并配置该站点的**精确 Origin 白名单**（如 `https://newsite.example.com`）。
3. **禁止复用演示数据或绕过审核**：新注册站点默认零留言；新提交的留言必须经过管理员审核后才会出现在公开列表，前端不得伪造“已立即公开”。
4. **严禁在前端代码中包含 `ADMIN_TOKEN`**：`/v1/admin/*` 仅供 `/admin` 管理页与运维脚本使用，站点前端只调用 `/v1/sites/{site}/...`。

### 已注册的现有站点（以生产实际配置为准）

| `site` slug | 站点名称 | 允许的 Origin | 允许的标签（`tag`） |
| --- | --- | --- | --- |
| `site-a` | Example Site A | `https://site-a.example.com` | `luck`, `idea`, `math`, `bug` |
| `site-b` | Example Site B | `https://site-b.example.com`, `https://site-b-alt.example.com`, `https://site-b-preview.example.com` | `general`, `idea`, `bug` |
| `site-c` | Example Site C | `https://site-c.example.com`, `https://site-c-alt.example.com` | `general`, `idea`, `bug` |
| `site-d` | Example Site D | `https://site-d.example.com` | `general`, `idea`, `bug` |

---

## 2. 公开 API 契约

- **Base URL**：`https://api.example.com`（本地联调时替换为 `http://127.0.0.1:8787`）
- **编码与时间**：请求与响应均为 UTF-8 JSON；所有时间为 UTC ISO 8601 字符串。
- **统一错误格式**：

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "面向用户的安全错误说明"
  }
}
```

### 2.1 获取站点元信息

`GET /v1/sites/{site}/meta`

页面初始化时先调用此接口获取站点名称、允许的标签、长度限制及是否启用了 Turnstile 人机验证。

**响应 `200 OK`**：

```json
{
  "site": "site-a",
  "name": "Example Site A",
  "enabled": true,
  "tags": ["luck", "idea", "math", "bug"],
  "anonymousName": "匿名",
  "limits": {
    "maxAuthorLength": 24,
    "maxContentLength": 300
  },
  "turnstile": {
    "enabled": false,
    "siteKey": null
  }
}
```

### 2.2 读取已审核留言（游标分页）

`GET /v1/sites/{site}/guestbook?limit=20&cursor=<opaque>&tag=<optional>`

- `limit`：可选，整数 `1–50`（默认 `20`，超过 `50` 自动截断为 `50`）。
- `cursor`：可选，上一页响应返回的 `nextCursor`（绑定当前 `site`，跨站传递会返回 `400`）。
- `tag`：可选，按标签精确过滤。
- 仅返回该站点 `approved` 状态的留言，按 `createdAt` 倒序排列；无留言时返回 `items: []`。

**响应 `200 OK`**：

```json
{
  "items": [
    {
      "id": "gb_7xK2mP9qR3tV5wY8zB1cD4",
      "author": "小明",
      "tag": "idea",
      "content": "希望能增加多批次模拟对比功能！",
      "likes": 3,
      "createdAt": "2026-12-27T12:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

> 响应字段严格限定为 `id`、`author`、`tag`、`content`、`likes`、`createdAt`，均为纯文本/数字，不包含任何内部状态、IP 哈希或删除凭证。

### 2.3 提交新留言（先审后发）

`POST /v1/sites/{site}/guestbook`

- 请求头：`Content-Type: application/json`
- 请求体上限：**16 KB**；只允许以下白名单字段（传多余字段返回 `400`）：

| 字段 | 必填 | 约束 |
| --- | --- | --- |
| `content` | 是 | 纯文本，去首尾空白后 `1–300` 字符（以 `meta.limits.maxContentLength` 为准）；禁止控制字符、HTML/脚本标签；默认拦截外链与联系方式 |
| `author` | 否 | 纯文本，去首尾空白后 `1–24` 字符；为空时服务端自动填充 `meta.anonymousName`（默认 `匿名`） |
| `tag` | 否 | 若填写，必须存在于 `meta.tags` 中，否则返回 `400` |
| `website` | 否 | 蜜罐字段，前端保持隐藏且**留空**；非空会被判定为机器人并拒绝（`422`） |
| `turnstileToken` | 条件 | 当 `meta.turnstile.enabled === true` 时必填 |

**响应 `201 Created`**：

```json
{
  "id": "gb_7xK2mP9qR3tV5wY8zB1cD4",
  "status": "pending",
  "message": "已提交，审核后显示",
  "deleteToken": "k9P2m...只返回一次的高熵删除凭证..."
}
```

> **重要**：`deleteToken` 仅在创建成功时返回一次，服务端只保存其哈希。如果站点希望让访客日后自行删除自己的留言，前端应在 `localStorage` 中按 `{ [site]: { [entryId]: deleteToken } }` 妥善保存。

### 2.4 点赞

`POST /v1/sites/{site}/guestbook/{id}/like`

- 仅允许对本站点已通过（`approved`）的留言点赞；跨站 ID 或未通过留言返回 `404`。
- 受站点 + IP 哈希限流（默认每分钟 30 次）。

**响应 `200 OK`**：

```json
{
  "id": "gb_7xK2mP9qR3tV5wY8zB1cD4",
  "likes": 4
}
```

### 2.5 举报

`POST /v1/sites/{site}/guestbook/{id}/report`

- 可不传请求体，或传 `Content-Type: application/json` + `{ "reason": "可选举报说明（最多200字）" }`。
- 仅对本站点 `approved` 留言生效；跨站或不存在返回 `404`。
- 同一 IP 在去重窗口（默认 24 小时）内重复举报会静默去重；达到阈值（默认 5 个不同 IP）后自动转回 `pending` 等待人工复核（绝不直接删除他人留言）。

**响应 `202 Accepted`**：

```json
{
  "accepted": true,
  "message": "已收到举报，我们将尽快复核"
}
```

### 2.6 删除自己的留言

`DELETE /v1/sites/{site}/guestbook/{id}`

- 推荐通过请求头传递创建时返回的删除凭证：
  `X-Delete-Token: <deleteToken>`
- （兼容方式：也可通过 `Content-Type: application/json` 请求体传递 `{ "deleteToken": "..." }`，但部分代理可能剥离 DELETE 请求体，**强烈建议统一使用 `X-Delete-Token` 请求头**。）
- 必须同时匹配当前站点、留言 ID 与凭证哈希；重复删除幂等返回 `200`。

**响应 `200 OK`**：

```json
{
  "id": "gb_7xK2mP9qR3tV5wY8zB1cD4",
  "status": "deleted",
  "deleted": true
}
```

### 2.7 服务健康检查

`GET /healthz`（无需站点路径）

```json
{
  "status": "ok",
  "service": "site-guestbook-api",
  "version": "1.0.0",
  "timestamp": "2026-12-27T12:00:00.000Z"
}
```

---

## 3. 错误码与 HTTP 状态表

| HTTP 状态 | 典型 `error.code` | 含义与前端处理建议 |
| --- | --- | --- |
| `400` | `INVALID_SITE_SLUG`, `SITE_REQUIRED`, `INVALID_TAG`, `INVALID_CURSOR`, `INVALID_LIMIT`, `INVALID_CONTENT_TYPE`, `INVALID_JSON`, `UNKNOWN_FIELDS`, `INVALID_FIELD_TYPE` | 请求参数或格式错误；检查前端构造字段 |
| `401` | `MISSING_DELETE_TOKEN`, `UNAUTHORIZED` | 缺少删除凭证（或管理员令牌错误） |
| `403` | `ORIGIN_NOT_ALLOWED`, `INVALID_DELETE_TOKEN` | 当前站点域名未加入该 site 的 CORS 白名单，或删除凭证不匹配 |
| `404` | `SITE_NOT_FOUND`, `ENTRY_NOT_FOUND`, `NOT_FOUND` | 站点未注册/已停用，或留言不存在/不属于本站点/未通过审核 |
| `405` | `METHOD_NOT_ALLOWED` | HTTP 方法不正确 |
| `409` | `DUPLICATE_SUBMISSION` | 10 分钟内重复提交了相同内容；提示用户无需重复提交 |
| `413` | `PAYLOAD_TOO_LARGE` | 请求体超过 16 KB 上限 |
| `422` | `CONTENT_REQUIRED`, `CONTENT_TOO_LONG`, `AUTHOR_TOO_LONG`, `INVALID_CONTENT`, `DISALLOWED_CONTENT`, `CONTENT_NOT_ALLOWED`, `SPAM_DETECTED`, `TURNSTILE_REQUIRED`, `TURNSTILE_FAILED` | 内容校验或安全规则未通过；直接展示服务端返回的通用 `error.message` |
| `429` | `RATE_LIMITED` | 触发限流；读取响应头 `Retry-After`（秒）提示用户稍后重试 |
| `500` | `INTERNAL_ERROR` | 服务端未知错误；提示稍后重试 |
| `503` | `PENDING_QUEUE_FULL`, `TURNSTILE_UNAVAILABLE`, `SERVICE_MISCONFIGURED`, `UNHEALTHY` | 待审核队列已满或依赖暂时不可用；稍后重试 |

### 默认防刷与限流参数

- 提交留言：单站点 + 单 IP 每 10 分钟最多 `5` 次；相同正文 10 分钟内拒绝重复提交（`409`）；单站点待审核上限 `200` 条。
- 点赞：单站点 + 单 IP 每 1 分钟最多 `30` 次。
- 举报：单站点 + 单 IP 每 10 分钟最多 `10` 次；同留言同 IP 24 小时内去重。

---

## 4. 调用示例

### 4.1 `curl` 快速联调

```bash
BASE="https://api.example.com"
SITE="site-a"

# 1. 读取站点元信息
curl -sS "$BASE/v1/sites/$SITE/meta"

# 2. 读取已审核留言
curl -sS "$BASE/v1/sites/$SITE/guestbook?limit=20"

# 3. 提交留言（返回 201 + deleteToken）
curl -sS -X POST "$BASE/v1/sites/$SITE/guestbook" \
  -H "Content-Type: application/json" \
  -d '{"author":"访客A","tag":"idea","content":"很有趣的模拟器！","website":""}'

# 4. 点赞（需审核通过后才返回 200）
curl -sS -X POST "$BASE/v1/sites/$SITE/guestbook/<ENTRY_ID>/like"

# 5. 举报
curl -sS -X POST "$BASE/v1/sites/$SITE/guestbook/<ENTRY_ID>/report" \
  -H "Content-Type: application/json" \
  -d '{"reason":"内容无关"}'

# 6. 本人删除
curl -sS -X DELETE "$BASE/v1/sites/$SITE/guestbook/<ENTRY_ID>" \
  -H "X-Delete-Token: <DELETE_TOKEN>"
```

### 4.2 前端 `fetch` 接入参考流程

```javascript
const API_BASE = 'https://api.example.com';
const SITE_SLUG = 'site-a'; // 每个站点必须写死自己的专属 slug，严禁复用他站 slug
const TOKEN_STORE_KEY = `guestbook_delete_tokens_${SITE_SLUG}`;

function saveDeleteToken(id, token) {
  const map = JSON.parse(localStorage.getItem(TOKEN_STORE_KEY) || '{}');
  map[id] = token;
  localStorage.setItem(TOKEN_STORE_KEY, JSON.stringify(map));
}

function getDeleteToken(id) {
  const map = JSON.parse(localStorage.getItem(TOKEN_STORE_KEY) || '{}');
  return map[id] || null;
}

// 1. 初始化加载元信息与已审核列表
async function initGuestbook() {
  const [metaRes, listRes] = await Promise.all([
    fetch(`${API_BASE}/v1/sites/${SITE_SLUG}/meta`),
    fetch(`${API_BASE}/v1/sites/${SITE_SLUG}/guestbook?limit=20`),
  ]);
  const meta = await metaRes.json();
  const list = await listRes.json();
  return { meta, list };
}

// 2. 提交留言（切勿立即插入公开列表）
async function submitMessage({ author, tag, content, turnstileToken }) {
  const res = await fetch(`${API_BASE}/v1/sites/${SITE_SLUG}/guestbook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      author,
      tag: tag || undefined,
      content,
      website: '', // 隐藏蜜罐字段，正常用户留空
      turnstileToken: turnstileToken || undefined,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `提交失败 (${res.status})`);
  }
  saveDeleteToken(data.id, data.deleteToken);
  // 向用户展示 data.message（"已提交，审核后显示"），不要把待审核内容假装成已公开留言
  return data;
}

// 3. 点赞
async function likeMessage(id) {
  const res = await fetch(`${API_BASE}/v1/sites/${SITE_SLUG}/guestbook/${encodeURIComponent(id)}/like`, {
    method: 'POST',
  });
  if (!res.ok) throw new Error('点赞失败');
  return res.json(); // { id, likes }
}

// 4. 举报
async function reportMessage(id, reason) {
  const res = await fetch(`${API_BASE}/v1/sites/${SITE_SLUG}/guestbook/${encodeURIComponent(id)}/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw new Error('举报失败');
  return res.json();
}

// 5. 本人撤回/删除
async function deleteOwnMessage(id) {
  const token = getDeleteToken(id);
  if (!token) throw new Error('本地无该留言的删除凭证');
  const res = await fetch(`${API_BASE}/v1/sites/${SITE_SLUG}/guestbook/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'X-Delete-Token': token },
  });
  if (!res.ok) throw new Error('删除失败');
  return res.json();
}
```

---

## 5. CORS 与本地联调说明

- 服务端对所有公开接口实施**按站点独立 Origin 白名单校验**，绝不返回 `Access-Control-Allow-Origin: *`。
- 浏览器发起的请求（含 `GET`、`POST`、`DELETE`、`OPTIONS`）若 `Origin` 不在该站点的 `allowedOrigins` 中，服务端直接返回 `403 ORIGIN_NOT_ALLOWED`。
- 无 `Origin` 请求头（如 `curl`、服务端脚本）允许联调，且同样不会输出 `*`。
- **本地前端开发**：如需在 `http://localhost:5173` 等本地端口直接联调，可：
  1. 在本地启动一份 `wrangler dev --local` 并通过 `/admin` 把 `http://localhost:5173` 加入本地 D1 对应站点的 `allowedOrigins`；或
  2. 临时申请运维在测试站点配置中添加本地 Origin，**上线前务必移除**，生产站点只保留正式 `https://` 域名。

---

## 6. 前端安全与合规 UX 必做项

1. **严格纯文本渲染（防 XSS）**：
   - 原生 JS 使用 `element.textContent = item.content`；
   - Vue 使用 `{{ item.content }}`（**严禁 `v-html`**）；
   - React 使用 `{item.content}`（**严禁 `dangerouslySetInnerHTML`**）。
2. **明确的先审后发提示**：
   - 表单附近与提交成功后必须明确告知用户：“留言将在人工审核通过后公开显示”，切勿把 `pending` 留言直接渲染到公开列表中假装已发布。
3. **隐私与留言规则提示**：
   - 在留言表单下方提供简短说明，例如：“请勿填写个人隐私、手机号、微信、邮箱或广告链接；留言审核通过后将公开展示，您可凭本浏览器保存的凭证自行撤回，或通过举报入口反馈违规内容。”
4. **提供举报与撤回入口**：
   - 对每条已展示留言提供“点赞”与“举报”按钮；若本地保存了该条留言的 `deleteToken`，提供“删除”按钮。
5. **隐藏蜜罐字段**：
   - 在表单中放置视觉隐藏的 `website` 输入框（设置 `tabindex="-1"`、`autocomplete="off"`、`aria-hidden="true"`），切勿用浏览器自动填充覆盖它。

---

## 7. 站点上线前自测验收清单

每个接入站点上线前必须逐项验证：

- [ ] **站点隔离**：请求 `GET /v1/sites/<本站slug>/guestbook` 只出现本站留言，绝不混入其他站点数据。
- [ ] **先审后发**：提交新留言返回 `201` 且 `status: "pending"`，刷新公开列表**不会**立刻出现；经管理员在 `/admin` 审核通过后才出现在公开列表。
- [ ] **跨站负例**：从本站浏览器控制台尝试请求 `https://api.example.com/v1/sites/<其他站slug>/guestbook`，必须被 CORS 拒绝（`403`）且无法读/写他站数据。
- [ ] **点赞 / 举报 / 删除**：审核通过后点赞数正确递增；举报返回 `202`；凭保存的 `deleteToken` 调用 `DELETE` 后留言从公开列表消失，错误 token 返回 `403`。
- [ ] **内容安全与纯文本渲染**：提交含 `<script>` 或外链/手机号的内容被后端 `422` 拒绝；普通含 `< > &` 符号的文本在前端安全按字面显示。
- [ ] **限流与重复提示**：连续重复提交相同正文收到 `409` 并有友好提示；高频请求收到 `429` 时读取 `Retry-After` 提示稍后重试。
- [ ] **无敏感信息泄露**：前端构建产物中不包含 `ADMIN_TOKEN` 或任何 `/v1/admin/` 硬编码凭据。
