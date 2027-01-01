// Better Auth는 프레임워크와 DB마다 선택적 peer를 둔다. pnpm은 그 가운데 작업공간의 개발 의존성에 있는 것을 찾아
// 운영 의존성으로 넣는다. 그대로 두면 `@sillplate/auth`를 쓰는 앱의 이미지에 vitest, react-dom, drizzle-kit이 든다.
// 여기 적은 둘만 쓴다.
const USED = ['@opentelemetry/api', 'kysely']

module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name !== 'better-auth' && !pkg.name?.startsWith('@better-auth/')) return pkg
      for (const name of Object.keys(pkg.peerDependenciesMeta ?? {})) {
        if (USED.includes(name)) continue
        delete pkg.peerDependencies[name]
        delete pkg.peerDependenciesMeta[name]
      }
      return pkg
    },
  },
}
