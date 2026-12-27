#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""多站点留言板后端 Cloudflare 一键部署脚本（Workers + D1）。

用法：
  bash scripts/oneclick-setup.sh
  API_DOMAIN=api.yourdomain.com bash scripts/oneclick-setup.sh
  bash scripts/oneclick-setup.sh --dry-run
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets as pysecrets
import shutil
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WRANGLER = ["npx", "--yes", "wrangler@4.177.0"]
CFG_NAME = ".oneclick.wrangler.toml"
SECRET_DIR = ROOT / ".secrets"
SECRET_FILE = SECRET_DIR / "guestbook.env"
BROWSER_UA = "Mozilla/5.0 (compatible; guestbook-oneclick/1.0)"


def log(msg: str) -> None:
    print(f"\n[oneclick] {msg}", flush=True)


def die(msg: str) -> None:
    print(f"\n[oneclick] 失败：{msg}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def ask(label: str, env_name: str, default: str = "") -> str:
    val = os.environ.get(env_name, "").strip()
    if val:
        return val
    if not sys.stdin.isatty():
        if default:
            return default
        die(f"缺少 {env_name}。请设置环境变量，或在交互终端运行脚本。")
    prompt = f"{label} [{default}]: " if default else f"{label}: "
    val = input(prompt).strip()
    if not val:
        val = default
    if not val:
        die(f"必须填写：{label}")
    return val


def run(cmd: list[str], *, input_text: str | None = None, capture: bool = False,
        check: bool = True, env: dict | None = None) -> subprocess.CompletedProcess:
    printable = " ".join(cmd)
    print(f"\n$ {printable}", flush=True)
    p = subprocess.run(
        cmd, cwd=str(ROOT), input=input_text, text=True,
        capture_output=capture, env=(env or os.environ.copy()),
    )
    if check and p.returncode != 0:
        if capture:
            print((p.stdout or "")[-1200:])
            print((p.stderr or "")[-1200:], file=sys.stderr)
        die(f"命令失败（退出码 {p.returncode}）：{printable}")
    return p


def validate_domain(value: str) -> str:
    v = value.strip().lower()
    v = re.sub(r"^https?://", "", v).strip("/")
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+", v):
        die(f"API 域名格式不对：{value!r}。示例：api.yourdomain.com（不要带 https:// 和路径）")
    return v


def validate_name(value: str, label: str) -> str:
    v = value.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", v):
        die(f"{label} 只能用小写字母、数字和连字符：{value!r}")
    return v


def read_env_file() -> dict:
    if not SECRET_FILE.exists():
        return {}
    d = {}
    for line in SECRET_FILE.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.split("=", 1)
            d[k.strip()] = v.strip()
    return d


def write_secret_file(values: dict) -> None:
    SECRET_DIR.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        for k, v in values.items():
            f.write(f"{k}={v}\n")
    os.chmod(SECRET_FILE, 0o600)


def build_config(worker_name: str, db_name: str, db_id: str, api_domain: str) -> None:
    src = (ROOT / "wrangler.toml").read_text(encoding="utf-8")
    s = re.sub(r'(?m)^name\s*=\s*"[^"]+"', f'name = "{worker_name}"', src, count=1)
    s = s.replace('database_name = "site-guestbook-db"', f'database_name = "{db_name}"')
    s = s.replace('database_id = "00000000-0000-0000-0000-000000000000"', f'database_id = "{db_id}"')
    s = s.replace('PUBLIC_BASE_URL = "https://api.example.com"', f'PUBLIC_BASE_URL = "https://{api_domain}"')
    # replace commented custom-domain block with an active route
    s = re.sub(
        r"# Custom domain route \(uncomment and configure during production deployment\)\n# routes = \[\n#   \{ pattern = \"[^\"]+\", custom_domain = true \}\n# \]\n",
        f'routes = [\n  {{ pattern = "{api_domain}", custom_domain = true }}\n]\n',
        s, count=1,
    )
    if 'custom_domain = true' not in s:
        # fallback if template formatting changes
        s = s.replace('workers_dev = false\n', f'workers_dev = false\n\nroutes = [\n  {{ pattern = "{api_domain}", custom_domain = true }}\n]\n', 1)
    cfg = ROOT / CFG_NAME
    cfg.write_text(s, encoding="utf-8")
    os.chmod(cfg, stat.S_IRUSR | stat.S_IWUSR)


def parse_json_array(output: str):
    start = output.find("[")
    if start < 0:
        raise ValueError("no JSON array in output")
    return json.loads(output[start:])


def main() -> None:
    ap = argparse.ArgumentParser(description="多站点留言板后端 Cloudflare 一键部署")
    ap.add_argument("--dry-run", action="store_true", help="只展示将要执行的步骤，不创建资源")
    ap.add_argument("--api-domain", help="API 自定义域名，如 api.yourdomain.com（也可用 API_DOMAIN 环境变量）")
    ap.add_argument("--worker-name", help="Worker 名称，默认 site-guestbook-api")
    ap.add_argument("--db-name", help="D1 数据库名称，默认 site-guestbook-db")
    args = ap.parse_args()

    if args.api_domain:
        os.environ["API_DOMAIN"] = args.api_domain
    if args.worker_name:
        os.environ["WORKER_NAME"] = args.worker_name
    if args.db_name:
        os.environ["DB_NAME"] = args.db_name

    api_domain = validate_domain(ask("API 自定义域名（例如 api.yourdomain.com）", "API_DOMAIN"))
    worker_name = validate_name(ask("Worker 名称", "WORKER_NAME", "site-guestbook-api"), "WORKER_NAME")
    db_name = validate_name(ask("D1 数据库名称", "DB_NAME", "site-guestbook-db"), "DB_NAME")

    if not shutil.which("node") or not shutil.which("npx"):
        die("需要 Node.js 20+ 和 npm/npx。请先安装 Node.js：https://nodejs.org/")
    log("检查 Node.js 版本")
    node_ver = run(["node", "--version"], capture=True).stdout.strip()
    print(f"Node.js {node_ver}")

    old = read_env_file()
    admin_token = os.environ.get("ADMIN_TOKEN", "").strip() or old.get("ADMIN_TOKEN", "")
    ip_salt = os.environ.get("IP_HASH_SALT", "").strip() or old.get("IP_HASH_SALT", "")
    if not admin_token:
        admin_token = pysecrets.token_hex(32)
    if not ip_salt:
        ip_salt = pysecrets.token_hex(32)
    if len(admin_token) < 32 or len(ip_salt) < 32:
        die("ADMIN_TOKEN / IP_HASH_SALT 至少需要 32 个字符（建议直接用脚本自动生成的值）")

    if args.dry_run:
        log("DRY RUN：只展示步骤，不创建任何 Cloudflare 资源，不写密钥文件")
        print(f"- 已登录？若未登录会执行：{' '.join(WRANGLER)} login --device --browser=false")
        print(f"- 查找或创建 D1 数据库：{db_name}")
        print(f"- 生成部署配置：{CFG_NAME}（Worker={worker_name}，路由={api_domain}）")
        print(f"- 执行远程 D1 迁移：{WRANGLER} d1 migrations apply DB --remote --config {CFG_NAME}")
        print("- 注入密钥 ADMIN_TOKEN、IP_HASH_SALT")
        print(f"- 部署 Worker：{WRANGLER} deploy --config {CFG_NAME}")
        print(f"- 验收：GET https://{api_domain}/healthz")
        print(f"- 管理员密钥保存位置：{SECRET_FILE}（600）")
        return

    log("检查 Cloudflare 登录状态")
    who = run([*WRANGLER, "whoami"], capture=True, check=False)
    who_out = (who.stdout or "") + (who.stderr or "")
    if who.returncode != 0 or "You are not authenticated" in who_out or "not authenticated" in who_out.lower():
        print("\n需要先完成 Cloudflare 授权。接下来会显示授权链接和一次性验证码，")
        print("请在浏览器/手机打开链接并输入验证码；授权完成后脚本会自动继续。")
        run([*WRANGLER, "login", "--device", "--browser=false"], capture=False)
    else:
        print("已登录 Cloudflare。")

    log(f"查找或创建 D1 数据库：{db_name}")
    db_list = run([*WRANGLER, "d1", "list", "--json"], capture=True)
    try:
        dbs = parse_json_array(db_list.stdout)
    except Exception as e:
        die(f"无法解析 D1 列表：{e}\n{db_list.stdout[:500]}")
    row = next((x for x in dbs if x.get("name") == db_name), None)
    if not row:
        run([*WRANGLER, "d1", "create", db_name])
        db_list = run([*WRANGLER, "d1", "list", "--json"], capture=True)
        dbs = parse_json_array(db_list.stdout)
        row = next((x for x in dbs if x.get("name") == db_name), None)
    if not row:
        die(f"创建后仍找不到 D1 数据库：{db_name}")
    db_id = row.get("uuid")
    if not db_id:
        die("D1 列表没有返回 uuid")
    print(f"D1 数据库 ID：{db_id}")

    log("生成部署配置")
    build_config(worker_name, db_name, db_id, api_domain)
    print(f"已生成 {CFG_NAME}")

    log("注入密钥（不会打印密钥内容）")
    # 仅保存非敏感部署信息 + 管理员密钥，权限 600
    secret_values = {
        "ADMIN_TOKEN": admin_token,
        "IP_HASH_SALT": ip_salt,
        "API_DOMAIN": api_domain,
        "ADMIN_URL": f"https://{api_domain}/admin",
    }
    write_secret_file(secret_values)
    print(f"密钥已保存到 {SECRET_FILE}（权限 600）")
    run([*WRANGLER, "secret", "put", "ADMIN_TOKEN", "--config", str(ROOT / CFG_NAME)],
        input_text=admin_token, capture=False)
    run([*WRANGLER, "secret", "put", "IP_HASH_SALT", "--config", str(ROOT / CFG_NAME)],
        input_text=ip_salt, capture=False)
    optional = ["FEISHU_WEBHOOK_URL", "FEISHU_WEBHOOK_SECRET", "TURNSTILE_SITE_KEY",
                "TURNSTILE_SECRET_KEY", "BLOCKED_WORDS", "ADMIN_ALLOWED_ORIGINS"]
    for name in optional:
        val = os.environ.get(name, "").strip()
        if val:
            run([*WRANGLER, "secret", "put", name, "--config", str(ROOT / CFG_NAME)],
                input_text=val, capture=False)

    log("执行远程 D1 迁移")
    run([*WRANGLER, "d1", "migrations", "apply", "DB", "--remote",
         "--config", str(ROOT / CFG_NAME)], input_text="y\n", capture=False)

    log("部署 Worker 和自定义域名")
    run([*WRANGLER, "deploy", "--config", str(ROOT / CFG_NAME)], capture=False)

    log("验收 /healthz")
    health = f"https://{api_domain}/healthz"
    ok = False
    for i in range(12):
        try:
            req = urllib.request.Request(health, headers={"User-Agent": BROWSER_UA})
            with urllib.request.urlopen(req, timeout=10) as r:
                if r.status == 200:
                    print(f"通过：{health} -> HTTP 200")
                    ok = True
                    break
        except Exception:
            time.sleep(5)
    if not ok:
        print(f"提示：{health} 暂时未返回 200，可能是自定义域名的证书还在签发；稍等 1–2 分钟后重试。")

    # 可选：注册首个站点
    first_slug = os.environ.get("FIRST_SITE_SLUG", "").strip()
    first_origins = os.environ.get("FIRST_SITE_ORIGINS", "").strip()
    if first_slug:
        if not first_origins:
            print("已跳过首个站点注册：设置了 FIRST_SITE_SLUG 但没有 FIRST_SITE_ORIGINS")
        else:
            origins = [o.strip() for o in re.split(r"[,\n]", first_origins) if o.strip()]
            payload = json.dumps({
                "slug": first_slug,
                "name": os.environ.get("FIRST_SITE_NAME", first_slug),
                "allowedOrigins": origins,
                "tags": [t.strip() for t in os.environ.get("FIRST_SITE_TAGS", "general,idea,bug").split(",") if t.strip()],
            }).encode()
            req = urllib.request.Request(
                f"https://{api_domain}/v1/admin/sites", method="POST", data=payload,
                headers={"Authorization": "Bearer " + admin_token, "Content-Type": "application/json",
                         "User-Agent": BROWSER_UA},
            )
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    print(f"首个站点已注册：{first_slug}")
            except urllib.error.HTTPError as e:
                if e.code == 409:
                    print(f"首个站点 {first_slug} 已存在，跳过注册")
                else:
                    print(f"首个站点注册失败（HTTP {e.code}），请到管理后台手动注册")

    print("\n" + "=" * 60)
    print("部署完成 🎉")
    print(f"API Base : https://{api_domain}")
    print(f"管理后台 : https://{api_domain}/admin")
    print(f"D1 数据库: {db_name}（{db_id}）")
    print(f"管理员密钥文件: {SECRET_FILE}（600，不在屏幕打印）")
    print("")
    print("下一步：")
    print(f"  1. 查看管理员令牌：cat {SECRET_FILE}")
    print(f"  2. 打开管理后台 https://{api_domain}/admin，粘贴 ADMIN_TOKEN，注册你的第一个站点（slug、名称、允许的 Origin）")
    print("  3. 把站点 slug 和 Origin 告诉前端开发者，按 docs/INTEGRATION.md 接入")
    print("  4. 不要提交 .secrets/ 或 .oneclick.wrangler.toml；它们已加入 .gitignore")
    print("=" * 60)


if __name__ == "__main__":
    main()
