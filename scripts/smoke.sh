#!/usr/bin/env bash
# 기준 앱을 Compose로 띄우고 /health, /ready, /api/config가 200인지(0단계 완료 기준), 로그의 키로 첫 설정이 되는지,
# 이미지에 개발 도구가 들지 않았는지, 서버의 DB 로그인이 RLS를 우회하지 않는지,
# 배포 전 검사가 도는 서버를 건드리지 않고 옛 변수 이름을 찾는지 본 뒤 볼륨까지 내린다.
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
override=$(mktemp -d)/override.yaml
if [ ! -f "$env_file" ]; then
  sed -e "s|^PUBLIC_URL=.*|PUBLIC_URL=http://localhost:${REFAPP_HOST_PORT}|" \
    -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(openssl rand -base64 32)|" \
    -e "s|^SECRET_ENCRYPTION_KEYS=.*|SECRET_ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)|" \
    examples/reference-app/.env.example >"$env_file"
  created_env=1
fi

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then compose logs --no-color || true; fi
  compose down -v || true
  if [ "$created_env" = 1 ]; then rm -f "$env_file"; fi
  rm -f "$override" && rmdir "$(dirname "$override")"
  exit "$status"
}
trap cleanup EXIT

compose up --build --wait --wait-timeout 300

for path in /health /ready /api/config; do
  echo "GET $path"
  curl -fsS -w '\nHTTP %{http_code}\n' "http://localhost:${REFAPP_HOST_PORT}${path}"
done

echo '첫 설정'
# 로그의 키, 컨테이너 안의 명령, 권한이 적은 DB 로그인이 이미지에서 함께 되는지 본다. 계약 전체는 examples/reference-app/test/contract.test.ts가 본다.
status() { curl -sS -o /dev/null -w '%{http_code}' "$@"; }
url="http://localhost:${REFAPP_HOST_PORT}"
[ "$(status "$url/api/v1/hello")" = 401 ]
logged=$(compose logs --no-log-prefix app | sed -n "s|^ *$url/setup#||p" | tail -1)
issued=$(compose run --rm --no-deps -T app setup key | sed -n "s|^ *$url/setup#||p")
check() { status -X POST -H 'content-type: application/json' -d "{\"key\":\"$1\"}" "$url/api/auth/setup/check"; }
[ -n "$logged" ] && [ "$(check "$logged")" = 401 ]
[ -n "$issued" ] && [ "$(check "$issued")" = 200 ]
echo 'correct horse battery staple' | compose run --rm --no-deps -T app admin create smoke
[ "$(check "$issued")" = 409 ]

echo '이미지의 의존성'
# Better Auth의 선택적 peer로 개발 도구가 따라오지 않았는지 본다(.pnpmfile.cjs).
installed=$(compose run --rm --no-deps -T --entrypoint ls app node_modules/.pnpm)
grep -q '^better-auth@' <<<"$installed"
if grep -E '^(vitest|react-dom|drizzle-kit|@prisma\+client)@' <<<"$installed"; then
  echo '운영 이미지에 쓰지 않는 패키지가 있습니다' >&2
  exit 1
fi

echo '서버의 DB 로그인'
bypass=$(compose exec -T postgres psql -U postgres -d refapp -XAtc \
  "SELECT DISTINCT usename, rolsuper OR rolbypassrls FROM pg_stat_activity JOIN pg_roles ON rolname = usename WHERE client_addr IS NOT NULL")
echo "$bypass"
[ "$bypass" = 'refapp_app|f' ]

echo '배포 전 검사'
running() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$(compose ps -q app)"; }
# templates/service/compose/preflight.sh와 같은 순서다.
preflight() {
  local config
  config=$(docker compose -p "$project" "$@" config --format json)
  printf '%s' "$config" | docker compose -p "$project" "$@" run --rm --no-deps -T check
}
before=$(running)
preflight -f "$compose_file" >/dev/null
printf 'services:\n  app:\n    environment:\n      REFAPP_HELLO: old\n' >"$override"
if output=$(preflight -f "$compose_file" -f "$override" 2>&1); then
  echo '옛 이름을 찾지 못했습니다' >&2
  exit 1
fi
grep REFAPP_HELLO <<<"$output"
[ "$(running)" = "$before" ]
