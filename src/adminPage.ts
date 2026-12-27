import { generateNonce } from './crypto.js';

/**
 * Serves the self-contained /admin moderation UI.
 * - Zero external CDN dependencies
 * - Zero guestbook data embedded in HTML (data only fetched after Bearer auth)
 * - Token stored strictly in sessionStorage (never localStorage or URL)
 * - All dynamic values rendered via DOM textContent (never innerHTML)
 * - Strict CSP with per-request nonce + X-Robots-Tag: noindex, nofollow
 */
export function renderAdminPage(): Response {
  const nonce = generateNonce();
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>多站点留言板管理后台</title>
  <style nonce="${nonce}">
    :root {
      --bg: #0f172a;
      --surface: #1e293b;
      --surface-2: #0b1220;
      --border: #334155;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1120px; margin: 0 auto; padding: 16px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 16px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    h1 { margin: 0; font-size: 1.25rem; }
    h2 { margin: 0 0 12px 0; font-size: 1.05rem; }
    .banner {
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.45);
      color: #fde68a;
      padding: 10px 14px;
      border-radius: 8px;
      font-size: 0.9rem;
      margin-bottom: 16px;
    }
    .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .grow { flex: 1 1 200px; }
    label { display: block; font-size: 0.85rem; color: var(--muted); margin-bottom: 4px; }
    input, select, textarea {
      width: 100%;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-size: 0.92rem;
    }
    button {
      padding: 8px 14px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: #2563eb;
      color: #fff;
      cursor: pointer;
      font-size: 0.88rem;
      white-space: nowrap;
    }
    button.secondary { background: transparent; color: var(--text); }
    button.ok { background: #15803d; border-color: #166534; }
    button.warn { background: #b45309; border-color: #92400e; }
    button.danger { background: #b91c1c; border-color: #991b1b; }
    button.active { background: var(--accent); color: #0f172a; border-color: var(--accent); font-weight: 600; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .hidden { display: none !important; }
    .muted { color: var(--muted); font-size: 0.85rem; }
    .error-msg { color: #fca5a5; font-size: 0.88rem; margin-top: 8px; }
    .ok-msg { color: #86efac; font-size: 0.88rem; margin-top: 8px; }
    .entry {
      border: 1px solid var(--border);
      background: var(--surface-2);
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 10px;
    }
    .entry-head {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      margin-bottom: 8px;
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 600;
    }
    .badge-site { background: #0284c7; color: #fff; }
    .badge-tag { background: #334155; color: #cbd5e1; }
    .badge-pending { background: rgba(245, 158, 11, 0.25); color: #fcd34d; }
    .badge-approved { background: rgba(34, 197, 94, 0.22); color: #86efac; }
    .badge-rejected { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
    .badge-deleted { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; }
    .entry-content {
      white-space: pre-wrap;
      word-break: break-word;
      padding: 8px 0;
      font-size: 0.95rem;
    }
    .entry-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; align-items: center; }
    .reason-input { max-width: 260px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
    .login-box { max-width: 440px; margin: 60px auto; }
    .mt-12 { margin-top: 12px; }
    .mb-8 { margin-bottom: 8px; }
    .align-end { align-self: flex-end; }
    .center-row { justify-content: center; margin-top: 12px; }
    .table-wrap { width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    @media (max-width: 640px) {
      .container { padding: 10px; }
      .reason-input { max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="container">
    <div id="loginView" class="card login-box">
      <h1>多站点留言板管理后台</h1>
      <p class="muted">仅管理员访问。令牌仅保存在当前标签页的 sessionStorage，关闭标签页自动失效。</p>
      <div class="mt-12">
        <label for="tokenInput">管理员令牌（ADMIN_TOKEN）</label>
        <input id="tokenInput" type="password" autocomplete="off" placeholder="请输入管理员 Bearer Token" />
      </div>
      <div class="row mt-12">
        <button id="loginBtn" type="button">登录</button>
      </div>
      <div id="loginError" class="error-msg"></div>
    </div>

    <div id="appView" class="hidden">
      <div class="topbar">
        <div>
          <h1>多站点留言板管理后台</h1>
          <div class="muted">严格多租户隔离 · 先审后发</div>
        </div>
        <div class="row">
          <button id="refreshAllBtn" type="button" class="secondary">刷新数据</button>
          <button id="logoutBtn" type="button" class="danger">退出登录</button>
        </div>
      </div>

      <div class="banner">
        安全提示：所有公开提交的新留言默认进入「待审核（pending）」状态，必须经人工审核通过后才会对外公开显示，严禁自动全部通过。
      </div>

      <div class="tabs">
        <button id="tabEntries" type="button" class="active">留言审核</button>
        <button id="tabSites" type="button" class="secondary">站点管理</button>
        <button id="tabWords" type="button" class="secondary">屏蔽词</button>
        <button id="tabAudit" type="button" class="secondary">审计日志</button>
      </div>

      <div id="globalNotice"></div>

      <section id="panelEntries">
        <div class="card">
          <div class="row">
            <div class="grow">
              <label for="filterSite">站点筛选</label>
              <select id="filterSite"></select>
            </div>
            <div class="grow">
              <label for="filterStatus">状态筛选</label>
              <select id="filterStatus">
                <option value="pending" selected>待审核 (pending)</option>
                <option value="approved">已通过 (approved)</option>
                <option value="rejected">已拒绝 (rejected)</option>
                <option value="deleted">已删除 (deleted)</option>
                <option value="all">全部状态</option>
              </select>
            </div>
            <div class="grow">
              <label for="filterQuery">关键词（作者 / 正文）</label>
              <input id="filterQuery" type="text" placeholder="搜索作者或正文..." />
            </div>
            <div class="row align-end">
              <button id="searchBtn" type="button">查询</button>
              <button id="exportCsvBtn" type="button" class="secondary">导出 CSV</button>
            </div>
          </div>
        </div>

        <div id="entriesContainer"></div>
        <div class="row center-row">
          <button id="loadMoreBtn" type="button" class="secondary hidden">加载下一页</button>
        </div>
      </section>

      <section id="panelSites" class="hidden">
        <div class="card">
          <h2>已注册站点</h2>
          <div id="sitesList" class="table-wrap"></div>
        </div>
        <div class="card">
          <h2 id="siteFormTitle">注册新站点</h2>
          <div class="grid-2">
            <div>
              <label for="siteSlug">站点 Slug（创建后不可改）</label>
              <input id="siteSlug" type="text" placeholder="如 newsite" />
            </div>
            <div>
              <label for="siteName">站点显示名称</label>
              <input id="siteName" type="text" placeholder="如 新站点名称" />
            </div>
            <div>
              <label for="siteOrigins">允许的 Origin（每行一个或逗号分隔，禁止 *）</label>
              <textarea id="siteOrigins" rows="3" placeholder="https://site.example.com"></textarea>
            </div>
            <div>
              <label for="siteTags">可选标签（逗号分隔）</label>
              <input id="siteTags" type="text" placeholder="general, idea, bug" />
            </div>
            <div>
              <label for="siteEnabled">站点状态</label>
              <select id="siteEnabled">
                <option value="true">启用</option>
                <option value="false">停用</option>
              </select>
            </div>
            <div>
              <label for="siteBlockContact">拦截外链与联系方式</label>
              <select id="siteBlockContact">
                <option value="true">开启（推荐）</option>
                <option value="false">关闭</option>
              </select>
            </div>
          </div>
          <div class="row mt-12">
            <button id="saveSiteBtn" type="button">保存站点</button>
            <button id="resetSiteFormBtn" type="button" class="secondary">重置为新增</button>
          </div>
        </div>
      </section>

      <section id="panelWords" class="hidden">
        <div class="card">
          <h2>添加屏蔽词</h2>
          <div class="row">
            <div class="grow">
              <label for="wordScope">作用域</label>
              <select id="wordScope"></select>
            </div>
            <div class="grow">
              <label for="wordInput">屏蔽关键词</label>
              <input id="wordInput" type="text" placeholder="输入关键词" />
            </div>
            <div class="align-end">
              <button id="addWordBtn" type="button">添加</button>
            </div>
          </div>
        </div>
        <div class="card">
          <h2>当前自定义屏蔽词</h2>
          <div id="wordsList"></div>
        </div>
      </section>

      <section id="panelAudit" class="hidden">
        <div class="card">
          <h2>最近管理审计日志</h2>
          <div id="auditList" class="table-wrap"></div>
        </div>
      </section>
    </div>
  </div>

  <script nonce="${nonce}">
    (function () {
      const STORAGE_KEY = 'gb_admin_token_v1';
      let sitesCache = [];
      let nextCursor = null;
      let editingSlug = null;
      let siteFilterInitialized = false;
      let selectedSiteFilter = '';

      const $ = (id) => document.getElementById(id);

      function getToken() {
        return sessionStorage.getItem(STORAGE_KEY) || '';
      }

      function setToken(token) {
        if (token) {
          sessionStorage.setItem(STORAGE_KEY, token);
        } else {
          sessionStorage.removeItem(STORAGE_KEY);
        }
      }

      function showNotice(msg, isError) {
        const el = $('globalNotice');
        el.textContent = msg || '';
        el.className = msg ? (isError ? 'error-msg card' : 'ok-msg card') : '';
      }

      async function apiFetch(path, options) {
        const opts = options || {};
        const headers = Object.assign({}, opts.headers || {}, {
          Authorization: 'Bearer ' + getToken(),
        });
        if (opts.body && !headers['Content-Type']) {
          headers['Content-Type'] = 'application/json';
        }
        const res = await fetch(path, Object.assign({}, opts, { headers }));
        if (res.status === 401) {
          setToken('');
          showLogin('登录已失效或令牌错误，请重新输入');
          throw new Error('Unauthorized');
        }
        return res;
      }

      async function apiJson(path, options) {
        const res = await apiFetch(path, options);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const errMsg = (data && data.error && data.error.message) || ('HTTP ' + res.status);
          throw new Error(errMsg);
        }
        return data;
      }

      function showLogin(errorText) {
        $('appView').classList.add('hidden');
        $('loginView').classList.remove('hidden');
        $('loginError').textContent = errorText || '';
      }

      function showApp() {
        $('loginView').classList.add('hidden');
        $('appView').classList.remove('hidden');
      }

      function switchTab(name) {
        const tabs = ['Entries', 'Sites', 'Words', 'Audit'];
        for (const t of tabs) {
          const btn = $('tab' + t);
          const panel = $('panel' + t);
          if (t === name) {
            btn.classList.add('active');
            btn.classList.remove('secondary');
            panel.classList.remove('hidden');
          } else {
            btn.classList.remove('active');
            btn.classList.add('secondary');
            panel.classList.add('hidden');
          }
        }
        if (name === 'Words') loadWords();
        if (name === 'Audit') loadAudit();
      }

      function populateSiteSelectors() {
        const filterSel = $('filterSite');
        filterSel.textContent = '';

        const wordSel = $('wordScope');
        wordSel.textContent = '';
        const globalOpt = document.createElement('option');
        globalOpt.value = '';
        globalOpt.textContent = '全局（所有站点生效）';
        wordSel.appendChild(globalOpt);

        for (const s of sitesCache) {
          const opt = document.createElement('option');
          opt.value = s.slug;
          opt.textContent = s.name + ' (' + s.slug + ') - 待审 ' + s.stats.pending;
          filterSel.appendChild(opt);

          const wOpt = document.createElement('option');
          wOpt.value = s.slug;
          wOpt.textContent = s.name + ' (' + s.slug + ')';
          wordSel.appendChild(wOpt);
        }

        // Cross-site view is only active when explicitly selected by the admin
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.textContent = '全部站点（跨站点总览）';
        filterSel.appendChild(allOpt);

        if (!siteFilterInitialized) {
          selectedSiteFilter = sitesCache.length > 0 ? sitesCache[0].slug : '';
          siteFilterInitialized = true;
        } else if (
          selectedSiteFilter &&
          !sitesCache.some((s) => s.slug === selectedSiteFilter)
        ) {
          selectedSiteFilter = sitesCache.length > 0 ? sitesCache[0].slug : '';
        }

        filterSel.value = selectedSiteFilter;
      }

      async function loadSites() {
        const data = await apiJson('/v1/admin/sites');
        sitesCache = data.sites || [];
        populateSiteSelectors();
        renderSitesTable();
      }

      function renderSitesTable() {
        const container = $('sitesList');
        container.textContent = '';
        if (sitesCache.length === 0) {
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = '暂无站点';
          container.appendChild(p);
          return;
        }
        const table = document.createElement('table');
        const thead = document.createElement('thead');
        const htr = document.createElement('tr');
        for (const col of ['Slug / 名称', '状态', '允许 Origins', '标签', '统计', '操作']) {
          const th = document.createElement('th');
          th.textContent = col;
          htr.appendChild(th);
        }
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const s of sitesCache) {
          const tr = document.createElement('tr');

          const tdName = document.createElement('td');
          const b = document.createElement('strong');
          b.textContent = s.slug;
          tdName.appendChild(b);
          tdName.appendChild(document.createElement('br'));
          const spanName = document.createElement('span');
          spanName.className = 'muted';
          spanName.textContent = s.name;
          tdName.appendChild(spanName);
          tr.appendChild(tdName);

          const tdEnabled = document.createElement('td');
          tdEnabled.textContent = s.enabled ? '启用' : '停用';
          tr.appendChild(tdEnabled);

          const tdOrigins = document.createElement('td');
          tdOrigins.textContent = (s.allowedOrigins || []).join(', ') || '（未配置）';
          tr.appendChild(tdOrigins);

          const tdTags = document.createElement('td');
          tdTags.textContent = (s.tags || []).join(', ') || '（无）';
          tr.appendChild(tdTags);

          const tdStats = document.createElement('td');
          tdStats.textContent =
            '待审:' + s.stats.pending +
            ' 通过:' + s.stats.approved +
            ' 拒绝:' + s.stats.rejected +
            ' 删除:' + s.stats.deleted;
          tr.appendChild(tdStats);

          const tdAct = document.createElement('td');
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'secondary';
          editBtn.textContent = '编辑';
          editBtn.addEventListener('click', () => startEditSite(s));
          tdAct.appendChild(editBtn);
          tr.appendChild(tdAct);

          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        container.appendChild(table);
      }

      function startEditSite(s) {
        editingSlug = s.slug;
        $('siteFormTitle').textContent = '编辑站点：' + s.slug;
        $('siteSlug').value = s.slug;
        $('siteSlug').disabled = true;
        $('siteName').value = s.name;
        $('siteOrigins').value = (s.allowedOrigins || []).join('\\n');
        $('siteTags').value = (s.tags || []).join(', ');
        $('siteEnabled').value = String(Boolean(s.enabled));
        $('siteBlockContact').value = String(Boolean(s.blockContactInfo));
      }

      function resetSiteForm() {
        editingSlug = null;
        $('siteFormTitle').textContent = '注册新站点';
        $('siteSlug').value = '';
        $('siteSlug').disabled = false;
        $('siteName').value = '';
        $('siteOrigins').value = '';
        $('siteTags').value = 'general, idea, bug';
        $('siteEnabled').value = 'true';
        $('siteBlockContact').value = 'true';
      }

      async function saveSite() {
        const slug = $('siteSlug').value.trim();
        const name = $('siteName').value.trim();
        const allowedOrigins = $('siteOrigins').value
          .split(/[\\n,]+/)
          .map((x) => x.trim())
          .filter(Boolean);
        const tags = $('siteTags').value
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        const enabled = $('siteEnabled').value === 'true';
        const blockContactInfo = $('siteBlockContact').value === 'true';

        try {
          if (editingSlug) {
            await apiJson('/v1/admin/sites/' + encodeURIComponent(editingSlug), {
              method: 'PATCH',
              body: JSON.stringify({ name, allowedOrigins, tags, enabled, blockContactInfo }),
            });
            showNotice('站点已更新：' + editingSlug, false);
          } else {
            await apiJson('/v1/admin/sites', {
              method: 'POST',
              body: JSON.stringify({ slug, name, allowedOrigins, tags, enabled, blockContactInfo }),
            });
            showNotice('新站点已注册：' + slug + '（默认零留言）', false);
          }
          resetSiteForm();
          await loadSites();
        } catch (err) {
          showNotice('保存站点失败：' + err.message, true);
        }
      }

      function buildFilterParams(includeCursor) {
        const params = new URLSearchParams();
        const site = $('filterSite').value;
        const status = $('filterStatus').value;
        const q = $('filterQuery').value.trim();
        if (site) params.set('site', site);
        if (status && status !== 'all') params.set('status', status);
        if (q) params.set('q', q);
        if (includeCursor && nextCursor) params.set('cursor', nextCursor);
        return params;
      }

      async function loadEntries(append) {
        const params = buildFilterParams(Boolean(append));
        params.set('limit', '20');
        try {
          const data = await apiJson('/v1/admin/guestbook?' + params.toString());
          nextCursor = data.nextCursor || null;
          renderEntries(data.items || [], Boolean(append));
          $('loadMoreBtn').classList.toggle('hidden', !nextCursor);
        } catch (err) {
          showNotice('加载留言失败：' + err.message, true);
        }
      }

      function renderEntries(items, append) {
        const container = $('entriesContainer');
        if (!append) container.textContent = '';

        if (!append && items.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'card muted';
          empty.textContent = '当前筛选条件下没有留言记录。';
          container.appendChild(empty);
          return;
        }

        for (const item of items) {
          const card = document.createElement('div');
          card.className = 'entry';

          const head = document.createElement('div');
          head.className = 'entry-head';

          const siteBadge = document.createElement('span');
          siteBadge.className = 'badge badge-site';
          siteBadge.textContent = '[' + item.site + '] ' + item.siteName;
          head.appendChild(siteBadge);

          const statusBadge = document.createElement('span');
          statusBadge.className = 'badge badge-' + item.status;
          statusBadge.textContent = item.status;
          head.appendChild(statusBadge);

          if (item.tag) {
            const tagBadge = document.createElement('span');
            tagBadge.className = 'badge badge-tag';
            tagBadge.textContent = '#' + item.tag;
            head.appendChild(tagBadge);
          }

          const meta = document.createElement('span');
          meta.className = 'muted';
          meta.textContent =
            '作者：' + item.author +
            ' · 赞 ' + item.likes +
            ' · 举报 ' + item.reportsCount +
            ' · ' + item.createdAt;
          head.appendChild(meta);
          card.appendChild(head);

          const bodyEl = document.createElement('div');
          bodyEl.className = 'entry-content';
          bodyEl.textContent = item.content;
          card.appendChild(bodyEl);

          if (item.moderationReason) {
            const reasonNote = document.createElement('div');
            reasonNote.className = 'muted';
            reasonNote.textContent = '审核备注：' + item.moderationReason;
            card.appendChild(reasonNote);
          }

          const actions = document.createElement('div');
          actions.className = 'entry-actions';

          const reasonInput = document.createElement('input');
          reasonInput.type = 'text';
          reasonInput.className = 'reason-input';
          reasonInput.placeholder = '可选审核原因...';
          actions.appendChild(reasonInput);

          const approveBtn = document.createElement('button');
          approveBtn.type = 'button';
          approveBtn.className = 'ok';
          approveBtn.textContent = '通过';
          approveBtn.addEventListener('click', () =>
            updateEntryStatus(item.id, item.site, 'approved', reasonInput.value),
          );
          actions.appendChild(approveBtn);

          const rejectBtn = document.createElement('button');
          rejectBtn.type = 'button';
          rejectBtn.className = 'warn';
          rejectBtn.textContent = '拒绝';
          rejectBtn.addEventListener('click', () =>
            updateEntryStatus(item.id, item.site, 'rejected', reasonInput.value),
          );
          actions.appendChild(rejectBtn);

          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'danger';
          deleteBtn.textContent = '删除';
          deleteBtn.addEventListener('click', () =>
            deleteEntry(item.id, item.site, reasonInput.value),
          );
          actions.appendChild(deleteBtn);

          card.appendChild(actions);
          container.appendChild(card);
        }
      }

      async function updateEntryStatus(id, site, status, reason) {
        try {
          await apiJson('/v1/admin/guestbook/' + encodeURIComponent(id) + '/status', {
            method: 'POST',
            body: JSON.stringify({ site, status, reason: reason || undefined }),
          });
          showNotice('已更新状态为 ' + status + '（站点：' + site + '）', false);
          await Promise.all([loadSites(), loadEntries(false)]);
        } catch (err) {
          showNotice('操作失败：' + err.message, true);
        }
      }

      async function deleteEntry(id, site, reason) {
        try {
          const trimmedReason = (reason || '').trim();
          const opts = { method: 'DELETE' };
          if (trimmedReason) {
            opts.body = JSON.stringify({ reason: trimmedReason });
          }
          await apiJson(
            '/v1/admin/guestbook/' + encodeURIComponent(id) + '?site=' + encodeURIComponent(site),
            opts,
          );
          showNotice('已软删除留言（站点：' + site + '）', false);
          await Promise.all([loadSites(), loadEntries(false)]);
        } catch (err) {
          showNotice('删除失败：' + err.message, true);
        }
      }

      async function exportCsv() {
        const params = buildFilterParams(false);
        params.set('format', 'csv');
        try {
          const res = await apiFetch('/v1/admin/export?' + params.toString(), { method: 'GET' });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error((data && data.error && data.error.message) || ('HTTP ' + res.status));
          }
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          const site = $('filterSite').value || 'all';
          a.href = url;
          a.download = 'guestbook-' + site + '.csv';
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          showNotice('已导出 CSV（范围：' + site + '）', false);
        } catch (err) {
          showNotice('导出失败：' + err.message, true);
        }
      }

      async function loadWords() {
        try {
          const data = await apiJson('/v1/admin/blocked-words');
          const list = $('wordsList');
          list.textContent = '';
          const items = data.items || [];
          if (items.length === 0) {
            const p = document.createElement('p');
            p.className = 'muted';
            p.textContent = '暂无自定义屏蔽词（环境变量 BLOCKED_WORDS 仍会生效）。';
            list.appendChild(p);
            return;
          }
          for (const w of items) {
            const row = document.createElement('div');
            row.className = 'row mb-8';
            const badge = document.createElement('span');
            badge.className = 'badge badge-site';
            badge.textContent = w.site ? w.site : '全局';
            row.appendChild(badge);
            const text = document.createElement('span');
            text.className = 'grow';
            text.textContent = w.word;
            row.appendChild(text);
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'danger';
            delBtn.textContent = '移除';
            delBtn.addEventListener('click', async () => {
              try {
                await apiJson('/v1/admin/blocked-words/' + encodeURIComponent(w.id), {
                  method: 'DELETE',
                });
                showNotice('屏蔽词已移除', false);
                await loadWords();
              } catch (err) {
                showNotice('移除屏蔽词失败：' + err.message, true);
              }
            });
            row.appendChild(delBtn);
            list.appendChild(row);
          }
        } catch (err) {
          showNotice('加载屏蔽词失败：' + err.message, true);
        }
      }

      async function addWord() {
        const word = $('wordInput').value.trim();
        const site = $('wordScope').value || null;
        if (!word) return;
        try {
          await apiJson('/v1/admin/blocked-words', {
            method: 'POST',
            body: JSON.stringify({ word, site }),
          });
          $('wordInput').value = '';
          showNotice('屏蔽词已添加', false);
          loadWords();
        } catch (err) {
          showNotice('添加失败：' + err.message, true);
        }
      }

      async function loadAudit() {
        try {
          const data = await apiJson('/v1/admin/audit?limit=50');
          const list = $('auditList');
          list.textContent = '';
          const items = data.items || [];
          if (items.length === 0) {
            const p = document.createElement('p');
            p.className = 'muted';
            p.textContent = '暂无审计日志。';
            list.appendChild(p);
            return;
          }
          const table = document.createElement('table');
          const thead = document.createElement('thead');
          const htr = document.createElement('tr');
          for (const col of ['时间 (UTC)', '站点', '操作者', '动作', '对象', '详情']) {
            const th = document.createElement('th');
            th.textContent = col;
            htr.appendChild(th);
          }
          thead.appendChild(htr);
          table.appendChild(thead);
          const tbody = document.createElement('tbody');
          for (const log of items) {
            const tr = document.createElement('tr');
            for (const val of [
              log.createdAt,
              log.site || 'all',
              log.actor,
              log.action,
              (log.targetType || '') + (log.targetId ? ':' + log.targetId : ''),
              log.detail ? JSON.stringify(log.detail) : '',
            ]) {
              const td = document.createElement('td');
              td.textContent = val;
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
          list.appendChild(table);
        } catch (err) {
          showNotice('加载审计日志失败：' + err.message, true);
        }
      }

      async function login() {
        const token = $('tokenInput').value.trim();
        if (!token) {
          $('loginError').textContent = '请输入管理员令牌';
          return;
        }
        setToken(token);
        $('tokenInput').value = '';
        try {
          await loadSites();
          showApp();
          await loadEntries(false);
        } catch (err) {
          setToken('');
          $('loginError').textContent = '认证失败：' + err.message;
        }
      }

      $('loginBtn').addEventListener('click', login);
      $('tokenInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') login();
      });
      $('logoutBtn').addEventListener('click', () => {
        setToken('');
        siteFilterInitialized = false;
        selectedSiteFilter = '';
        showLogin('已退出登录');
      });
      $('refreshAllBtn').addEventListener('click', async () => {
        showNotice('', false);
        try {
          await loadSites();
          await loadEntries(false);
        } catch (err) {
          showNotice('刷新失败：' + err.message, true);
        }
      });
      $('tabEntries').addEventListener('click', () => switchTab('Entries'));
      $('tabSites').addEventListener('click', () => switchTab('Sites'));
      $('tabWords').addEventListener('click', () => switchTab('Words'));
      $('tabAudit').addEventListener('click', () => switchTab('Audit'));
      $('searchBtn').addEventListener('click', () => loadEntries(false));
      $('filterSite').addEventListener('change', () => {
        selectedSiteFilter = $('filterSite').value;
        loadEntries(false);
      });
      $('filterStatus').addEventListener('change', () => loadEntries(false));
      $('loadMoreBtn').addEventListener('click', () => loadEntries(true));
      $('exportCsvBtn').addEventListener('click', exportCsv);
      $('saveSiteBtn').addEventListener('click', saveSite);
      $('resetSiteFormBtn').addEventListener('click', resetSiteForm);
      $('addWordBtn').addEventListener('click', addWord);

      if (getToken()) {
        loadSites()
          .then(() => {
            showApp();
            return loadEntries(false);
          })
          .catch(() => showLogin(''));
      }
    })();
  </script>
</body>
</html>`;

  const headers = new Headers();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'none'; font-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  );

  return new Response(html, { status: 200, headers });
}
