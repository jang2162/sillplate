import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        // 테스트·타입 검사가 빌드 없이 각 패키지의 소스를 본다.
        resolve: { conditions: ['@sillplate/source'] },
        ssr: { resolve: { conditions: ['@sillplate/source'] } },
        test: {
          name: 'node',
          include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts', 'tests/*/test/**/*.test.ts'],
        },
      },
    ],
  },
})
