import { open } from 'node:fs/promises'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'

const [path] = process.argv.slice(2)
if (path === undefined) {
  throw new Error('usage: hold-staging-file <path>')
}

const handle = await open(path, 'wx', 0o600)
await tryLockExclusive(handle.fd)
await handle.writeFile('partial-upload')
await handle.sync()
process.stdout.write('locked\n')
const keepAlive = setInterval(() => {}, 60_000)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(keepAlive)
    void handle.close().then(() => process.exit(0))
  })
}

await new Promise<never>(() => {})
