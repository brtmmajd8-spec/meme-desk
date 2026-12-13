#!/usr/bin/env bash
# One command for a plain Linux box. Docker is optional. No GMGN key is required.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "يلزم Node.js 22 أو أحدث. ثبّته ثم أعد تشغيل: bash start.sh"
  echo "Node.js 22+ is required. Install it, then run: bash start.sh"
  exit 1
fi

major="$(node -p "process.versions.node.split('.')[0]")"
if [ "$major" -lt 22 ]; then
  echo "إصدار Node الحالي أقدم من 22. ثبّت Node 22 ثم أعد المحاولة."
  echo "This Node is older than 22. Install Node 22 and retry."
  exit 1
fi

if [ ! -d node_modules ] || [ ! -d web/node_modules ]; then
  npm install
fi

if [ ! -f dist/server/index.js ] || [ ! -f web/dist/index.html ]; then
  npm run build
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "أُنشئ ملف .env بالإعدادات الورقية. لا حاجة لمفتاح GMGN."
  echo "Created .env with paper defaults. A GMGN key is not required."
fi

exec node dist/server/index.js
