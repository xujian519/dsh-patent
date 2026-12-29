import { open } from 'node:fs/promises'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { holdUntilSignal } from './hold-process.ts'

const [path] = process.argv.slice(2)
if (path === undefined) {
  throw new Error('usage: hold-staging-file <path>')
}

const handle = await open(path, 'wx', 0o600)
await tryLockExclusive(handle.fd)
await handle.writeFile('partial-upload')
await handle.sync()
await holdUntilSignal(() => handle.close())
