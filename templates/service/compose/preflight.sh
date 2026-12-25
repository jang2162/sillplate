#!/bin/sh
# 배포 전에 새 이미지로 설정을 검사한다. 도는 서버와 DB는 건드리지 않는다. 문제가 있으면 0이 아닌 값으로 끝난다.
#   SERVICE_IMAGE=<새 이미지> sh preflight.sh && SERVICE_IMAGE=<새 이미지> docker compose up -d --wait
# 인자는 docker compose에 그대로 넘긴다. `up`과 같은 것을 준다. 예) sh preflight.sh -p notes -f compose.yaml -f compose.override.yaml
# 볼륨 안의 데이터나 DB 비밀번호는 보지 않는다.
set -eu
cd "$(dirname "$0")"
# 합친 설정에는 시크릿이 있다. 파일이나 명령 인자로 두지 않고 파이프로만 넘긴다.
config="$(docker compose "$@" config --format json)"
printf '%s' "$config" | docker compose "$@" run --rm --build --no-deps -T check
