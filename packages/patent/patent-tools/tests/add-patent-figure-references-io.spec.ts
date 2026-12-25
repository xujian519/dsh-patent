import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAddPatentFigureReferencesTool } from '../src/tool/add-patent-figure-references.ts'

// 确定性地注入 lstat/open/writeFile/unlink 的失败，验证输出路径检查与新建文件写入的失败收敛。
const io = vi.hoisted(() => ({
  lstatError: new Map<string, unknown>(),
  openError: new Map<string, unknown>(),
  writeError: new Set<string>(),
  closeError: new Set<string>(),
  unlinkError: new Set<string>(),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    lstat: vi.fn(async (...args: unknown[]) => {
      const key = String(args[0])
      const failure = io.lstatError.get(key)
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 注入的失败值类型为 unknown，由用例决定是否为 Error
      if (failure !== undefined) return Promise.reject(failure)
      return (actual.lstat as (...a: unknown[]) => Promise<Stats>)(...args)
    }),
    open: vi.fn(async (...args: unknown[]) => {
      const key = String(args[0])
      const failure = io.openError.get(key)
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- 注入的失败值类型为 unknown，由用例决定是否为 Error
      if (failure !== undefined) return Promise.reject(failure)
      const handle = await (actual.open as (...a: unknown[]) => Promise<FileHandle>)(...args)
      if (io.writeError.has(key)) {
        Object.defineProperty(handle, 'writeFile', {
          value: () => Promise.reject(new Error('模拟写入失败')),
        })
      }
      if (io.closeError.has(key)) {
        Object.defineProperty(handle, 'close', {
          value: () => Promise.reject(new Error('模拟关闭失败')),
        })
      }
      return handle
    }),
    unlink: vi.fn(async (...args: unknown[]) => {
      const key = String(args[0])
      if (io.unlinkError.has(key)) return Promise.reject(new Error('模拟清理失败'))
      return (actual.unlink as (...a: unknown[]) => Promise<void>)(...args)
    }),
  }
})

const dirs: string[] = []
const signal = new AbortController().signal
const exec = { signal } as never

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-figrefs-io-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'fig.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><text>Sensor</text></svg>')
  return dir
}

afterEach(() => {
  io.lstatError.clear()
  io.openError.clear()
  io.writeError.clear()
  io.closeError.clear()
  io.unlinkError.clear()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function expectFailure(promise: Promise<unknown>, code: string, pattern: RegExp): Promise<void> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    const detail = error as { name?: unknown; code?: unknown; message?: unknown }
    expect(detail.name).toBe('PatentToolError')
    expect(detail.code).toBe(code)
    expect(String(detail.message)).toMatch(pattern)
    return
  }
  throw new Error('expected the tool call to reject')
}

describe('add_patent_figure_references output IO failures', () => {
  it('maps a non-ENOENT lstat failure to tool_execution_failed', async () => {
    const dir = makeDir()
    const outPath = join(dir, 'unreadable.svg')
    io.lstatError.set(outPath, Object.assign(new Error('模拟无权限检查'), { code: 'EACCES' }))
    const tool = createAddPatentFigureReferencesTool({ cwd: dir })

    await expectFailure(
      tool.execute({ svg_path: 'fig.svg', references: [{ label: 'Sensor', numeral: '10' }], output_filename: 'unreadable' }, exec),
      'tool_execution_failed',
      /无法检查输出路径：unreadable\.svg/,
    )
    expect(existsSync(outPath)).toBe(false)
  })

  it('maps a non-EEXIST open failure to tool_execution_failed', async () => {
    const dir = makeDir()
    const outPath = join(dir, 'blocked.svg')
    io.openError.set(outPath, Object.assign(new Error('模拟无权限创建'), { code: 'EACCES' }))
    const tool = createAddPatentFigureReferencesTool({ cwd: dir })

    await expectFailure(
      tool.execute({ svg_path: 'fig.svg', references: [{ label: 'Sensor', numeral: '10' }], output_filename: 'blocked' }, exec),
      'tool_execution_failed',
      /无法创建输出文件：blocked\.svg/,
    )
    expect(existsSync(outPath)).toBe(false)
  })

  it('maps a racing EEXIST open failure to file_conflict', async () => {
    const dir = makeDir()
    const outPath = join(dir, 'race.svg')
    io.openError.set(outPath, Object.assign(new Error('模拟并发创建'), { code: 'EEXIST' }))
    const tool = createAddPatentFigureReferencesTool({ cwd: dir })

    await expectFailure(
      tool.execute({ svg_path: 'fig.svg', references: [{ label: 'Sensor', numeral: '10' }], output_filename: 'race' }, exec),
      'file_conflict',
      /输出文件已存在，拒绝覆盖：race\.svg/,
    )
    expect(existsSync(outPath)).toBe(false)
  })

  it('removes the exclusive new file when writing the annotated SVG fails', async () => {
    const dir = makeDir()
    const outPath = join(dir, 'writefail.svg')
    io.writeError.add(outPath)
    const tool = createAddPatentFigureReferencesTool({ cwd: dir })

    await expectFailure(
      tool.execute({ svg_path: 'fig.svg', references: [{ label: 'Sensor', numeral: '10' }], output_filename: 'writefail' }, exec),
      'tool_execution_failed',
      /无法写入标注 SVG：writefail\.svg（模拟写入失败）/,
    )
    expect(existsSync(outPath)).toBe(false)
  })

  it('keeps the original close failure even when cleanup close also fails', async () => {
    const dir = makeDir()
    const outPath = join(dir, 'closefail.svg')
    io.closeError.add(outPath)
    const tool = createAddPatentFigureReferencesTool({ cwd: dir })

    await expectFailure(
      tool.execute({ svg_path: 'fig.svg', references: [{ label: 'Sensor', numeral: '10' }], output_filename: 'closefail' }, exec),
      'tool_execution_failed',
      /无法写入标注 SVG：closefail\.svg（模拟关闭失败）/,
    )
    expect(existsSync(outPath)).toBe(false)
  })

  it('does not mask the write failure when cleanup unlink also fails', async () => {
    const dir = makeDir()
    const outPath = join(dir, 'cleanupfail.svg')
    io.writeError.add(outPath)
    io.unlinkError.add(outPath)
    const tool = createAddPatentFigureReferencesTool({ cwd: dir })

    await expectFailure(
      tool.execute({ svg_path: 'fig.svg', references: [{ label: 'Sensor', numeral: '10' }], output_filename: 'cleanupfail' }, exec),
      'tool_execution_failed',
      /无法写入标注 SVG：cleanupfail\.svg（模拟写入失败）/,
    )
    expect(readFileSync(outPath, 'utf8')).toBe('')
  })
})
