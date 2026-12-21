import { CasePackageWriteLock } from '../../src/case-lock.ts'
import type { MatterId } from '../../src/index.ts'

const [deviceRoot, matterId] = process.argv.slice(2)
if (deviceRoot === undefined || matterId === undefined) {
  throw new Error('usage: hold-case-lock <deviceRoot> <matterId>')
}

const lock = await CasePackageWriteLock.acquire(deviceRoot, matterId as MatterId)
process.stdout.write('locked\n')
const keepAlive = setInterval(() => {}, 60_000)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(keepAlive)
    void lock.release().then(() => process.exit(0))
  })
}

await new Promise<never>(() => {})
