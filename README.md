# Site Guestbook API

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

面向多个静态站点的共享留言板后端，运行在 **Cloudflare Workers + D1** 上。

你可以把它理解成「一个部署在 Cloudflare 的留言板服务」：你的每个网站仍然各自部署在 Cloudflare Pages / 别的静态托管上，只需要调用这个后端 API。每个站点是一个独立租户，**A 站的数据不会出现在 B 站**，所有留言默认先审后发。

---

## 目录

- [1. 为什么需要它](#1-为什么需要它)
- [2. 用了 Cloudflare 的什么资源](#2-用了-cloudflare-的什么资源)
- [3. 它是怎么实现的](#3-它是怎么实现的)
- [4. 一键部署（新手推荐）](#4-一键部署新手推荐)
- [5. 部署后怎么用](#5-部署后怎么用)
- [6. 本地开发与测试](#6-本地开发与测试)
- [7. 能力边界、资源和上限](#7-能力边界资源和上限)
- [8. 安全与内容审核](#8-安全与内容审核)
- [9. 接口与多租户隔离](#9-接口与多租户隔离)
- [10. 常见问题](#10-常见问题)
- [License](#license)

---

## 1. 为什么需要它

纯前端页面里的 `localStorage` 留言板：

- 换手机、换浏览器、清缓存就消失；
- 别人看不到你留的言；
- 无法在多个站点共享；
- 无法审核违规内容。

这个后端提供真正的服务端存储、跨设备读取、站点隔离和先审后发，同时不增加传统服务器。

适合：

- 有多个静态站点的个人 / 小团队；
- 想要留言板、反馈板、评论区的站点；
- 希望自己掌握数据、自己审核内容、不想接第三方评论服务的人。

不适合：

- 需要上传图片/文件、实时聊天、私信、用户登录或编辑历史留言的场景；
- 需要复杂富文本、Markdown 渲染或帖子排行的社区；
- 想完全自动公开 UGC、不做人工审核的场景。

---

## 2. 用了 Cloudflare 的什么资源

这个项目只使用下面这些 Cloudflare 产品，**不需要服务器、不需要数据库服务器、不需要域名以外的额外付费服务**：

| 资源 | 用途 | 必选 | 免费额度（个人小站通常用不完） |
| --- | --- | --- | --- |
| **Workers** | 运行后端 API、管理后台 HTML、CORS、鉴权、限流、审核逻辑 | 是 | 100,000 次请求/天；每次 10ms CPU（免费档） |
| **D1** | 服务端 SQLite 数据库：站点、留言、审核、点赞、举报、限流、审计、屏蔽词 | 是 | 每天 500 万行读、10 万行写；账号总计 5GB，单库 500MB |
| **Workers Secret** | 保存 `ADMIN_TOKEN`、`IP_HASH_SALT` 等敏感配置，不写进代码 | 是 | 随 Workers |
| **Custom Domain / DNS** | 把 `api.example.com` 指向 Worker，提供 HTTPS | 推荐 | 域名本身已有；证书由 Cloudflare 管理 |
| **Cloudflare Turnstile** | 可选的人机验证，降低机器人刷留言 | 否 | 免费 |
| **飞书自定义机器人 Webhook** | 可选：有新待审核留言时通知你 | 否 | 免费 |
| **Cloudflare Pages / 静态托管** | 你的网站本身，仍然部署在原来地方 | 站点侧 | 静态文件免费 |

**没有使用**：

- 没有 Workers KV、R2、Queues、Durable Objects、Cron Trigger；
- 没有 Cloudflare Pages Functions（本后端是独立 Worker，所以多个站点能共用一套）；
- 没有外部 MySQL/Postgres/Redis，不连接你的 VPS；
- 没有把站点静态文件搬进 Worker。

> 说明：Cloudflare 免费额度随官方政策可能调整，以 [Workers Pricing](https://developers.cloudflare.com/workers/platform/pricing/) 和 [D1 Pricing](https://developers.cloudflare.com/d1/platform/pricing/) 为准。免费额度不够时再考虑 Workers Paid（约 $5/月）。

---

## 3. 它是怎么实现的

### 3.1 整体结构

```text
用户浏览器
   │
   ├── 打开你的静态网站（Pages / VPS / 任何静态托管）
   │        └── 前端调用 https://api.example.com/v1/sites/{site}/guestbook
   │
   └── 管理员打开 https://api.example.com/admin
            │
            ▼
       Cloudflare Worker
       ├── 站点路由和 CORS 白名单（按 site 隔离）
       ├── 公开接口：读取 / 提交 / 点赞 / 举报 / 删除自己
       ├── 管理接口：审核 / 拒绝 / 删除 / 搜索 / 导出 / 站点管理
       ├── 先审后发：新留言默认 pending
       └── D1 数据库（每个站点一个独立租户空间）
```

### 3.2 请求怎么走

1. 站点前端请求 `GET /v1/sites/{site}/meta` 获取站点允许的标签和长度限制。
2. 前端读取 `GET /v1/sites/{site}/guestbook`，这里只返回该站点状态为 `approved` 的留言。
3. 用户提交留言 `POST /v1/sites/{site}/guestbook`：
   - 校验站点是否存在且启用；
   - 校验 Origin 是否在该站点白名单；
   - 校验昵称、标签、正文、蜜罐字段、重复内容、联系方式/外链、屏蔽词；
   - 记录加盐 IP 哈希和限流计数；
   - 写入 D1，状态固定为 `pending`。
4. 管理员在 `/admin` 登录后，在后台看到 `pending` 留言；点通过后变成 `approved`，站点公开列表才会出现。
5. 管理员拒绝、删除或用户凭创建时返回的 `deleteToken` 撤回，都会让留言从公开列表消失；删除采用软删除。

### 3.3 数据表（概念）

| 表 | 作用 |
| --- | --- |
| `sites` | 注册站点：slug、名称、允许 Origin、可标签、是否启用、单站点待审核上限等 |
| `guestbook_entries` | 留言主表：`site_id`、作者、标签、正文、状态、点赞数、举报数、IP 哈希、删除 token 哈希、审核信息 |
| `guestbook_reports` | 举报记录（同一 IP 对同一留言去重） |
| `rate_limits` | 按站点 + IP 哈希 + 动作的限流窗口 |
| `audit_logs` | 管理员审核/删除/站点管理等操作审计（不记管理员令牌） |
| `blocked_words` | 可按站点配置的屏蔽词（也可用环境变量） |

所有跨站字段和查询都必须带 `site_id`，详见 [第 9 节](#9-接口与多租户隔离)。

---

## 4. 一键部署（新手推荐）

### 4.1 前置条件

- 一个 Cloudflare 账号；
- 一个已经托管在 Cloudflare 的域名（用来做 API 域名，例如 `api.example.com` 中 `example.com` 在 Cloudflare DNS 里）；
- 本机安装 **Node.js 20+**（推荐 22.5+）和 `npm` / `npx`；
- 本机有 `bash` 和 `python3`（macOS/Linux 自带；Windows 用 WSL 或 Git Bash）。

不需要提前安装 Wrangler，脚本会用 `npx wrangler@4.177.0`。

### 4.2 三步完成

```bash
git clone https://github.com/yxtimes/site-guestbook-api.git
cd site-guestbook-api
bash scripts/oneclick-setup.sh
```

脚本会依次：

1. 检查 Node/npx；
2. 打开 **Cloudflare 授权**（如果还没登录，会打印一次性链接和验证码，去浏览器/手机完成即可，不需要把 token 发给任何人）；
3. 让你确认或输入：
   - API 自定义域名（例如 `api.example.com`，必须在你同一个 Cloudflare 账号的域名下）；
   - Worker 名称（直接回车默认 `site-guestbook-api`）；
   - D1 名称（直接回车默认 `site-guestbook-db`）；
4. 自动查找或创建 D1 数据库；
5. 生成部署配置 `.oneclick.wrangler.toml`（含真实 D1 ID，已加入 `.gitignore`）；
6. 自动生成管理员令牌和 IP 哈希盐，存到 `.secrets/guestbook.env`（权限 600，不会打印到屏幕）；
7. 设置 Worker Secrets；
8. 执行远程 D1 迁移；
9. 部署 Worker 并绑定自定义域名；
10. 请求 `https://你的域名/healthz` 做健康检查。

完成后终端会打印：

- API Base：`https://你的域名`
- 管理后台：`https://你的域名/admin`
- 管理员密钥文件：`.secrets/guestbook.env`

### 4.3 先看脚本会做什么（不创建资源）

```bash
API_DOMAIN=api.example.com bash scripts/oneclick-setup.sh --dry-run
```

### 4.4 可选：部署时自动注册第一个站点

```bash
API_DOMAIN=api.example.com \
FIRST_SITE_SLUG=my-site \
FIRST_SITE_NAME="我的站点" \
FIRST_SITE_ORIGINS="https://www.example.com" \
bash scripts/oneclick-setup.sh
```

`FIRST_SITE_ORIGINS` 可以写多个，用逗号分隔；不要写 `*`。也可以部署完成后在管理后台手动注册。

### 4.5 环境变量方式（适合脚本化/CI）

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `API_DOMAIN` | API 自定义域名，必填（或通过交互输入 / `--api-domain`） | 无 |
| `WORKER_NAME` | Worker 名称 | `site-guestbook-api` |
| `DB_NAME` | D1 名称 | `site-guestbook-db` |
| `ADMIN_TOKEN` | 管理员令牌；不填则脚本自动生成 | 自动生成并复用 `.secrets/guestbook.env` |
| `IP_HASH_SALT` | IP 哈希盐；不填则自动生成 | 自动生成并复用 |
| `FIRST_SITE_SLUG` / `FIRST_SITE_NAME` / `FIRST_SITE_ORIGINS` / `FIRST_SITE_TAGS` | 可选：部署后注册第一个站点 | 空 |
| `FEISHU_WEBHOOK_URL` / `FEISHU_WEBHOOK_SECRET` | 可选：飞书通知 | 空 |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | 可选：开启 Turnstile | 空 |
| `BLOCKED_WORDS` / `ADMIN_ALLOWED_ORIGINS` | 可选：全局屏蔽词 / 管理接口额外 Origin | 空 |

> 不要把 `.secrets/`、`.oneclick.wrangler.toml`、`.dev.vars`、`ADMIN_TOKEN` 提交到 Git。

### 4.6 一键脚本常见问题

- **Cloudflare 授权没完成**：脚本会停在 `wrangler login --device`；按终端显示的链接和验证码在浏览器完成，脚本会自动继续。
- **提示域名不在当前账号**：`API_DOMAIN` 必须是当前 Cloudflare 账号里的域名，或者先把域名接入 Cloudflare。
- **`api.example.com` 被通配符解析到别处**：检查 DNS 里是否有 `*.example.com` 的旧记录；Worker 自定义域名会创建精确记录，必要时手动处理旧通配记录。
- **健康检查暂时 200 不到**：新证书可能还在签发，等 1–2 分钟再试 `curl https://api.example.com/healthz`。
- **想看实际生成了什么**：查看 `.oneclick.wrangler.toml`（不要提交）；里面只有配置和 D1 ID，没有管理员令牌。
- **同一 Cloudflare 账号已有同名 Worker/D1**：脚本会复用已有 D1 并部署到同名 Worker；如果想新建独立的一套，请先设置不同的 `WORKER_NAME` 和 `DB_NAME`。

---

## 5. 部署后怎么用

1. 查看管理员令牌：

   ```bash
   cat .secrets/guestbook.env
   ```

   `ADMIN_TOKEN=` 后面的值就是登录 `/admin` 的令牌。

2. 打开 `https://你的域名/admin`，粘贴 `ADMIN_TOKEN` 登录。
3. 在后台的「站点管理」里注册站点：
   - `slug`：例如 `my-site`（小写字母、数字、连字符；URL 中使用）；
   - `allowedOrigins`：例如 `https://www.example.com`（必须和前端实际访问的 Origin 完全一致；**每个站点使用自己的 Origin**）；
   - 可选标签：例如 `general, idea, bug`。
4. 把站点的 `slug`、Origin 和 API Base 告诉前端开发者，按 [docs/INTEGRATION.md](docs/INTEGRATION.md) 接入。
5. 有新留言时登录后台审核：**先审后发；不通过不会公开**。

> 新站点注册后的留言列表为空，不会看到其他站点数据；多个站点共用一个 Worker，但每个站点有独立 `site_id`。

---

## 6. 本地开发与测试

### 6.1 运行测试（不需要 Cloudflare 账号）

```bash
npm install
npm test
npm run typecheck
npm run build:check
```

`npm test` 使用 Node 内置 `node:sqlite` 模拟 D1，覆盖多租户隔离、审核流、管理员鉴权、限流、CORS、输入校验、分页、CSV 导出等。

### 6.2 本地启动 Worker（可选）

```bash
cp .dev.vars.example .dev.vars
# 按 .dev.vars 里的注释填入本地测试用 ADMIN_TOKEN / IP_HASH_SALT
npm run db:migrate:local
npm run dev
```

默认监听 `http://127.0.0.1:8787`：

- `GET /healthz`
- `GET /admin`（用 `.dev.vars` 里的 `ADMIN_TOKEN` 登录）

本地示例站点是 `site-a`、`site-b`、`site-c`、`site-d`，仅用于开发和测试，**不是任何生产站点 ID**。

---

## 7. 能力边界、资源和上限

### 7.1 能力范围

**能做：**

- 多站点共用一个后端，每个站点独立租户、独立 CORS、独立待审核队列；
- 公开读取已审核留言、提交留言、点赞、举报、凭删除令牌撤回自己的留言；
- 管理员登录、审核/拒绝/删除、按站点/状态/关键词搜索、分页、CSV 导出；
- 新站点注册、启用/停用、配置允许的 Origin 和标签；
- 先审后发、默认拦截外链/联系方式/HTML、鼠标蜜罐、限流、重复内容抑制、可选 Turnstile；
- 可选飞书待审核通知；
- 审计日志和屏蔽词管理。

**不做：**

- 不提供用户账号/登录/实名体系；访客匿名，只有删除 token；
- 不支持留言编辑历史、富文本、Markdown 渲染、图片/文件上传；
- 不是实时聊天、私信或论坛（没有楼层、关注、@、搜索站内全文检索）；
- 不自动发布 UGC；必须先审核；
- 不提供自动法律合规判断；自动过滤只是减负，人工复核仍是最终防线；
- 不提供 Looker Studio 式报表或访问统计；那是另一个产品/前端的事。

### 7.2 Cloudflare 免费档资源上限

| 项目 | 免费档限制 | 超了怎么办 |
| --- | --- | --- |
| Workers 请求 | **100,000 次/天** | 升级 Workers Paid（约 $5/月），或减少前端轮询/缓存 |
| Workers CPU | 每次 **10ms** CPU（免费档） | 本项目小；不要在里面做重型计算 |
| D1 行读 | **5,000,000 行/天** | 分页、索引、缓存；或升级付费档 |
| D1 行写 | **100,000 行/天** | 正常留言远低于此；防止被刷 |
| D1 存储 | 账号 5GB，单库 **500MB** | 导出归档/清理旧留言；或拆库/升级 |
| Workers 脚本大小 | 免费档有限制（本项目很小） | 无需担心；管理页约几十 KB |
| 自定义域名 | 需域名在同一个 Cloudflare 账号 | 用 `workers.dev` 或接入域名 |

> 以上为 Cloudflare 官方免费档常见额度，实际以 Cloudflare 控制台为准。D1 是 SQLite，适合留言板这种小数据量；不适合存大量图片/视频或做重分析。

### 7.3 单条/单站点的应用层上限

默认值（可在 `wrangler.toml` 或环境变量调整）：

| 项目 | 默认上限 |
| --- | --- |
| 昵称 | 24 个字符 |
| 留言正文 | 300 个字符 |
| 请求体 | 16KB |
| 单站点待审核队列 | 200 条 |
| 同一站点+IP 提交 | 5 次 / 10 分钟 |
| 同站点+IP 重复正文 | 10 分钟内阻止 |
| 同站点+IP 点赞 | 30 次 / 1 分钟 |
| 同站点+IP 举报 | 10 次 / 10 分钟 |
| 举报自动转回待审核 | 5 个不同 IP |
| 公开列表每页 | 默认 20，最大 50 |
| 删除 token | 创建时返回一次；库里只存 SHA-256 哈希 |

### 7.4 性能与运维边界

- Worker 无状态，D1 是最终一致的远程 SQLite；强一致事务只用于数据库内部，D1 本身有写延迟，不保证毫秒级全局同步；
- 共享 Worker 是单点：Cloudflare 挂了/D1 挂了，所有接入站点都受影响；
- 免费额度/云厂商政策会变；免费档没有 SLA；
- 管理后台没有内置 MFA/SSO：`ADMIN_TOKEN` 是唯一入口，建议用 Cloudflare Access 或 IP 限制额外保护 `/admin`；
- 管理后台可搜索和导出 CSV；数据备份依赖 D1 控制台/`wrangler d1 export`，请定期导出；
- 外链/联系方式检测、屏蔽词、Turnstile 只能减少垃圾和违规留言，不能保证 100% 拦截；
- 没有验证码/登录时，公开写接口仍可能被有组织的刷写；当前靠限流 + 蜜罐 + 先审后发 + Turnstile（可选）。

---

## 8. 安全与内容审核

- **先审后发**：所有新留言 `pending`，只有管理员通过后公开；拒绝/删除/撤回不公开。
- **多租户隔离**：严格按 `site_id` 过滤；无默认站点；未知/停用站点 404；跨站操作 404；CORS 按站点白名单。
- **密钥**：`ADMIN_TOKEN`、`IP_HASH_SALT` 只存在 Worker Secret / 本机 `.secrets`（600），不写代码、不打印日志、不进仓库；管理页 `noindex`。
- **访客内容**：纯文本存储和输出，禁止 HTML/脚本；前端必须用文本渲染，不要用 `v-html`/`innerHTML`。
- **IP 隐私**：只存加盐哈希，不存原始 IP；不保存访客邮箱/手机号。
- **删除令牌**：创建留言时返回一次性 `deleteToken`，数据库只存哈希；凭它可撤回自己的留言。
- **举报**：同一 IP 重复举报去重；达到阈值自动转回 `pending`，不会直接删除。
- **红线提醒**：请不要把 `ADMIN_TOKEN` 放进前端代码、URL、聊天或公开仓库；不要把 `.secrets/` 提交到 Git。

---

## 9. 接口与多租户隔离

本仓库的示例站点只有通用的 `site-a`、`site-b`、`site-c`、`site-d`（迁移种子，仅用于演示），**不包含任何生产站点的真实 ID 或真实域名**。实际站点在部署后由管理员在 `/admin` 里注册，保存在你的 D1 中。

### 9.1 公开接口

所有公开接口都必须带站点路径，缺失/未知/停用站点不会回落默认站点：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/healthz` | 健康检查 |
| `GET` | `/v1/sites/{site}/meta` | 站点名称、可用标签、长度限制 |
| `GET` | `/v1/sites/{site}/guestbook?limit=20&cursor=...&tag=...` | 只返回该站点 `approved` 留言 |
| `POST` | `/v1/sites/{site}/guestbook` | 提交留言，返回 `pending` 和 `deleteToken` |
| `POST` | `/v1/sites/{site}/guestbook/{id}/like` | 给该站点已通过留言点赞 |
| `POST` | `/v1/sites/{site}/guestbook/{id}/report` | 举报该站点已通过留言 |
| `DELETE` | `/v1/sites/{site}/guestbook/{id}` | 凭 `deleteToken` 撤回自己的留言 |

> 站点 slug 是**部署后管理员注册的**，不是写死在本仓库里的生产站点 ID。前端只能通过自己的 `site` 路径读写自己的租户。

### 9.2 管理接口

都需要 `Authorization: Bearer <ADMIN_TOKEN>`；缺失/错误 401，未配置管理员令牌 503：

- `GET /v1/admin/sites`、`POST /v1/admin/sites`
- `GET /v1/admin/guestbook?site=&status=&q=&limit=&cursor=`
- `POST /v1/admin/guestbook/{id}/status`
- `DELETE /v1/admin/guestbook/{id}`
- `GET /v1/admin/export?site=&status=&format=csv`
- `/admin`：管理页面（`noindex`）

完整请求/响应示例、错误码和前端接入步骤见 **[docs/INTEGRATION.md](docs/INTEGRATION.md)**。部署和运维细节见 **[docs/OPERATIONS.md](docs/OPERATIONS.md)**，需求/验收口径见 **[docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)**。

---

## 10. 常见问题

**Q：多个站点能共用一个 Worker 吗？**
能。每个站点用不同的 `site` slug，数据在 D1 里按 `site_id` 隔离；**不能**让一个站点复用另一个站点的 slug。

**Q：我直接在浏览器里搜到别人的留言吗？**
不能。公开 API 只返回 `approved` 且属于当前 `site` 的留言；待审核、拒绝、删除和其他站点内容都不会返回。管理后台需要管理员令牌。

**Q：管理员的留言在哪里看？**
两条路：1）打开 `https://你的域名/admin`，用 `.secrets/guestbook.env` 里的 `ADMIN_TOKEN` 登录；2）在 Cloudflare D1 控制台查你的数据库。也可以配置飞书 webhook 接收新留言通知。

**Q：怎么备份？**
在 Cloudflare D1 控制台导出，或使用 `wrangler d1 export`；导出文件里包含留言数据，不要公开。

**Q：免费额度够吗？**
小站点通常远远用不完；每个站点都是小流量文本留言。真的超了见 [第 7.2 节](#72-cloudflare-免费档资源上限)。

**Q：能只给我自己站点用、不想让其他人注册站点吗？**
管理接口都需 `ADMIN_TOKEN`；不把令牌给任何人，别人就无法注册站点或审核。公开站点只能调用注册过的 Origin 和自己的 slug。

---

## License

MIT © Site Guestbook API contributors. See [LICENSE](LICENSE).

Security issues: see [SECURITY.md](SECURITY.md).
