#!/usr/bin/env bash
# 一键部署入口：在仓库根目录执行 bash scripts/oneclick-setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/oneclick_setup.py "$@"
