# 빌드 컨텍스트는 저장소 루트다: docker build -f examples/reference-app/Dockerfile .
FROM node:24-slim AS build
ENV TURBO_TELEMETRY_DISABLED=1
# 이미지 안에서 한 번 쓰는 설치라 corepack 대신 npm으로 고정 판을 받는다. 판은 루트 package.json의 packageManager와 같아야 한다.
RUN npm install -g pnpm@10.0.0
WORKDIR /repo
# lockfile만으로 의존성을 먼저 받아 두어 소스가 바뀌어도 이 층은 캐시를 쓴다.
COPY pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile
RUN pnpm turbo build --filter 'reference-app...'
# pnpm 10.0의 deploy는 injectWorkspacePackages를 요구한다. 워크스페이스 설정을 켜면 로컬 개발이 소스 대신 복사본을 보므로
# 이 명령에만 준다. legacy가 아니면 lockfile의 설정과 달라 frozen 설치가 거부된다.
RUN pnpm --config.inject-workspace-packages=true deploy --legacy --filter reference-app --prod /out

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
# 파일은 root 소유로 두고 node 사용자로 실행해 앱이 자기 코드를 고칠 수 없게 한다.
COPY --from=build /out ./
USER node
EXPOSE 3000
# 모든 명령(serve, migrate, config check)이 텔레메트리 훅을 먼저 건다. 헬스체크는 Compose·Helm이 정한다.
ENTRYPOINT ["node", "--import", "./dist/instrument.js", "./dist/cli.js"]
CMD ["serve"]
