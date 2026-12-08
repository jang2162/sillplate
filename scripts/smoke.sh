#!/usr/bin/env bash
# 기준 앱을 Compose로 띄우고 /health, /ready, /api/config가 200인지 본 뒤 볼륨까지 내린다(0단계 완료 기준).
# 같은 머신의 다른 작업과 겹치지 않게 포트와 프로젝트 이름을 바꿀 수 있다:
#   REFAPP_HOST_PORT=3713 SMOKE_PROJECT=refapp-mywork scripts/smoke.sh
set -euo pipefail
cd "$(dirname "$0")/.."

compose_file=examples/reference-app/compose.yaml
env_file=examples/reference-app/.env
project=${SMOKE_PROJECT:-refapp-smoke}
export REFAPP_HOST_PORT=${REFAPP_HOST_PORT:-3000}
compose() { docker compose -p "$project" -f "$compose_file" "$@"; }

# .env가 없으면 생성된 .env.example에서 필수 값만 채워 만들고, 끝나면 지운다. 있으면 그대로 쓴다.
created_env=0
if [ ! -f "$env_file" ]; then
  sed -e "s|^PUBLIC_URL=.*|PUBLIC_URL=http://localhost:${REFAPP_HOST_PORT}|" \
    -e "s|^SECRET_ENCRYPTION_KEYS=.*|SECRET_ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)|" \
    examples/reference-app/.env.example >"$env_file"
  created_env=1
fi

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then compose logs --no-color || true; fi
  compose down -v || true
  if [ "$created_env" = 1 ]; then rm -f "$env_file"; fi
  exit "$status"
}
trap cleanup EXIT

compose up --build --wait --wait-timeout 300

for path in /health /ready /api/config; do
  echo "GET $path"
  curl -fsS -w '\nHTTP %{http_code}\n' "http://localhost:${REFAPP_HOST_PORT}${path}"
done
