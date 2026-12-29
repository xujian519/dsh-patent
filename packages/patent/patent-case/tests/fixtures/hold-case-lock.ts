import { CasePackageWriteLock } from '../../src/case-lock.ts'
import type { MatterId } from '../../src/index.ts'
import { holdUntilSignal } from './hold-process.ts'

const [deviceRoot, matterId] = process.argv.slice(2)
if (deviceRoot === undefined || matterId === undefined) {
  throw new Error('usage: hold-case-lock <deviceRoot> <matterId>')
}

const lock = await CasePackageWriteLock.acquire(deviceRoot, matterId as MatterId)
await holdUntilSignal(() => lock.release())
