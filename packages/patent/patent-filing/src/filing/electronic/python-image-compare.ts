/**
 * 通过随包 Python/Pillow 脚本比较参考位图与官方转换件中的 JPG/TIF 图片。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/python-image-compare
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { startSpawnDeadline } from '@deepseek-ai/dsh-patent-core'
import type { ElectronicImageComparator, SubprocessSpawner } from '../../types.ts'
import { getEngineDir } from '../assets.ts'
import { requirePython } from '../python.ts'
import { ELECTRONIC_FILING_STANDARD } from './standard.ts'

/** 图片比较子进程选项。 */
export interface PythonImageComparatorOptions {
  /** 注入的 subprocess 能力。 */
  readonly subprocess: SubprocessSpawner
  /** Python 解释器路径；缺省走本包探测。 */
  readonly pythonPath?: string
  /** 单次比较超时（毫秒）；缺省 30 秒。 */
  readonly timeoutMs?: number
  /** 子进程工作目录；缺省用临时目录。 */
  readonly cwd?: string
  /** 调用方取消信号。 */
  readonly signal?: AbortSignal
}

/** 依据文件头选择 Pillow 可识别的扩展名。 */
function imageExtension(bytes: Uint8Array, declared?: string): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return '.jpg'
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return '.png'
  if (declared === 'tif') return '.tif'
  return '.img'
}

/** 解析 Python 脚本输出的 JSON 结论。 */
function parseComparison(stdout: string): { status: 'same' | 'different' | 'unmeasured'; reason: string } {
  try {
    const parsed: unknown = JSON.parse(stdout.trim())
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      const status = record['status']
      const reason = record['reason']
      if ((status === 'same' || status === 'different' || status === 'unmeasured') && typeof reason === 'string') {
        return { status, reason }
      }
    }
    return { status: 'unmeasured', reason: 'image-compare-output-invalid' }
  } catch {
    return { status: 'unmeasured', reason: 'image-compare-output-invalid' }
  }
}

/**
 * 构造基于 Python/Pillow 的图片内容比较器。
 * @param options - subprocess、解释器、超时与取消信号。
 * @returns 可注入电子交付回读的图片比较器。
 */
export function createPythonImageComparator(options: PythonImageComparatorOptions): ElectronicImageComparator {
  const tolerance = ELECTRONIC_FILING_STANDARD.images.contentTolerance
  return async ({ reference, candidate }) => {
    const pythonPath = options.pythonPath ?? requirePython()
    if (options.signal?.aborted === true) return { status: 'unmeasured', reason: 'cancelled' }
    const dir = await mkdtemp(join(tmpdir(), 'dsh-elec-image-'))
    const deadline = startSpawnDeadline(options.timeoutMs ?? 30_000, options.signal ?? new AbortController().signal)
    try {
      const referencePath = join(dir, `reference${imageExtension(reference.bytes, extname(reference.path ?? '').slice(1))}`)
      const candidatePath = join(dir, `candidate${imageExtension(candidate.bytes, candidate.declaredFormat)}`)
      await writeFile(referencePath, reference.bytes)
      await writeFile(candidatePath, candidate.bytes)
      const handle = options.subprocess.spawn({
        argv: [
          pythonPath,
          join(getEngineDir(), 'compare_images.py'),
          '--reference',
          referencePath,
          '--candidate',
          candidatePath,
          '--mean-max',
          String(tolerance.meanAbsDiffMax),
          '--fraction-max',
          String(tolerance.changedPixelFractionMax),
        ],
        cwd: options.cwd ?? dir,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 64 * 1024 },
          stderr: { maxBytes: 64 * 1024 },
        },
        graceMs: 3000,
        signal: deadline.signal,
      })
      const outcome = await handle.done
      const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
      const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
      if (outcome.exitCode !== 0) {
        const reason = deadline.timedOut()
          ? 'image-compare-timeout'
          : `image-compare-failed: ${stderr.trim().slice(0, 200)}`
        return { status: 'unmeasured', reason }
      }
      const parsed = parseComparison(stdout)
      return parsed
    } finally {
      deadline.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  }
}
