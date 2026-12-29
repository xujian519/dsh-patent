/**
 * 持有型夹具进程共用的收尾：报告就绪、保持进程存活，并在终止信号到达时释放资源后退出。
 * @module @deepseek-ai/dsh-patent-case/tests/fixtures/hold-process
 */

/**
 * 报告就绪并保持进程存活，直到收到 SIGINT 或 SIGTERM。
 * @param release - 信号到达后执行的释放动作；动作完成后进程以 0 退出。
 * @returns 永不兑现的 Promise：进程一直存活到被信号终止。
 */
export async function holdUntilSignal(release: () => Promise<unknown>): Promise<void> {
  process.stdout.write('locked\n')
  const keepAlive = setInterval(() => {}, 60_000)

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      clearInterval(keepAlive)
      void release().then(() => process.exit(0))
    })
  }

  await new Promise<never>(() => {})
}
