// 자식 프로세스로 폴더를 잠근 채 머문다(lock.test.ts).
import { lockDirectory } from '../../src/lock.ts'

await lockDirectory(process.argv[2]!, { waitMs: 0 })
console.log('locked')
setInterval(() => undefined, 1_000)
