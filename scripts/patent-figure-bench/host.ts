/**
 * Host discovery and process-tree memory sampling for the figure benchmark.
 *
 * The benchmark runs on POSIX hosts with `ps`; Windows recording is supported
 * without tree sampling and falls back to the worker's own peak RSS.
 *
 * @module patent-figure-bench/host
 */

import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { release } from 'node:os'
import { delimiter, dirname, join, sep } from 'node:path'
import { findDot } from '@deepseek-ai/dsh-patent-tools/src/figure/graphviz-renderer.ts'
import { findInkscape } from '@deepseek-ai/dsh-patent-tools/src/figure/inkscape-renderer.ts'
import { findPython } from '@deepseek-ai/dsh-patent-filing'
import { getEngineDir } from '@deepseek-ai/dsh-patent-filing'

/** Chrome candidates mirrored from `render_figures.py` for hosts without Python. */
const CHROME_CANDIDATES: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

/** Host details captured at benchmark start. */
export type HostEnvironment = {
  /** Node platform. */
  readonly platform: NodeJS.Platform
  /** Node architecture. */
  readonly arch: string
  /** OS release string. */
  readonly release: string
  /** Node version. */
  readonly node: string
  /** CJK font family passed to Graphviz and text queries. */
  readonly fontFamily: string
  /** Resolved Graphviz `dot` executable, when installed. */
  readonly dot?: string
  /** Resolved Inkscape executable, when installed. */
  readonly inkscape?: string
  /** Resolved Chrome or Chromium executable, when installed. */
  readonly chrome?: string
  /** Resolved Python interpreter with the filing engine payload, when present. */
  readonly python?: string
  /** Packaged filing engine directory. */
  readonly engineDir: string
}

/**
 * Check a path for an executable file.
 * @param path - Candidate path.
 * @returns True when the path exists.
 */
function exists(path: string): boolean {
  try {
    return existsSync(path)
  } catch {
    // existsSync only throws for invalid embedded NUL paths; treating that as absent is safe.
    return false
  }
}

/**
 * Locate an executable on PATH.
 * @param names - Executable names to try in order.
 * @returns Absolute or PATH-relative candidate, or undefined.
 */
function findOnPath(names: readonly string[]): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (exists(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Locate Chrome or Chromium through the same documented locations as `render_figures.py`.
 * @returns Executable path, or undefined.
 */
export function findChrome(): string | undefined {
  for (const candidate of CHROME_CANDIDATES) {
    if (exists(candidate)) return candidate
  }
  return findOnPath(process.platform === 'win32'
    ? ['google-chrome.cmd', 'chrome.cmd', 'chromium.cmd', 'chrome.exe', 'chromium.exe']
    : ['google-chrome', 'chromium', 'google-chrome-stable'])
}

/**
 * Detect host engines and the CJK font family used for synthetic samples.
 * @returns Host environment.
 */
export function detectHost(): HostEnvironment {
  const dot = findDot()
  const inkscape = findInkscape()
  const chrome = findChrome()
  const python = findPython()
  return {
    platform: process.platform,
    arch: process.arch,
    release: release(),
    node: process.version,
    fontFamily: process.platform === 'darwin' ? 'PingFang SC' : 'Noto Sans CJK SC',
    ...(dot === undefined ? {} : { dot }),
    ...(inkscape === undefined ? {} : { inkscape }),
    ...(chrome === undefined ? {} : { chrome }),
    ...(python === undefined ? {} : { python }),
    engineDir: getEngineDir(),
  }
}

/**
 * Resolve a command's stdout or stderr text.
 * @param argv - Command and arguments.
 * @param timeoutMs - Timeout in milliseconds.
 * @returns First non-empty output stream, trimmed.
 */
export function commandOutput(argv: readonly string[], timeoutMs = 10_000): string {
  const result = spawnSync(argv[0] as string, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs })
  if (result.status !== 0) return ''
  return (result.stderr || result.stdout || '').trim()
}

/**
 * Run one command to completion and return its exit facts and captured output.
 * @param argv - Command and arguments.
 * @param cwd - Working directory, or undefined for the current directory.
 * @param timeoutMs - Timeout in milliseconds.
 * @returns Exit code and output strings; a spawn or timeout failure is reported in `error`.
 */
export function runCapture(
  argv: readonly string[],
  cwd?: string,
  timeoutMs = 120_000,
): { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly error?: string } {
  const result = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    ...(cwd === undefined ? {} : { cwd }),
  })
  if (result.error !== undefined) {
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error.message }
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/**
 * Measure a directory's size with `du -sk` on POSIX or a recursive walk elsewhere.
 * @param path - Directory or file path.
 * @returns Size in bytes, or null when unreadable.
 */
export function pathSizeBytes(path: string): number | null {
  if (process.platform !== 'win32') {
    const result = spawnSync('du', ['-sk', path], { encoding: 'utf8' })
    if (result.status === 0) {
      const value = Number.parseInt((result.stdout.trim().split(/\s+/)[0] ?? ''), 10)
      if (Number.isFinite(value) && value >= 0) return value * 1024
    }
  }
  return directoryWalkBytes(path)
}

/**
 * Recursively sum file sizes without following symlinks.
 * @param root - Path to inspect.
 * @returns Total bytes, or null when the path cannot be read.
 */
function directoryWalkBytes(root: string): number | null {
  try {
    const rootInfo = lstatSync(root)
    if (rootInfo.isSymbolicLink()) return null
    if (rootInfo.isFile()) return rootInfo.size
    if (!rootInfo.isDirectory()) return null
    let total = 0
    const stack = [root]
    while (stack.length > 0) {
      const current = stack.pop() as string
      for (const name of readdirSync(current)) {
        const child = join(current, name)
        const info = lstatSync(child)
        if (info.isSymbolicLink()) continue
        if (info.isDirectory()) stack.push(child)
        else if (info.isFile()) total += info.size
      }
    }
    return total
  } catch (error) {
    // Missing or unreadable paths are reported as an unknown install size.
    void error
    return null
  }
}

/**
 * Locate the package root that declares a given package name.
 * @param entryPath - Resolved file inside the package.
 * @param packageName - Expected package name.
 * @returns Package directory, or undefined.
 */
export function packageRootFromEntry(entryPath: string, packageName: string): string | undefined {
  let current = dirname(realpathSync(entryPath))
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = join(current, 'package.json')
    if (exists(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown }
        if (parsed.name === packageName) return current
      } catch (error) {
        // Ignore unreadable manifests while walking up; continue to the parent directory.
        void error
        continue
      }
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

/** Snapshot of the sampled process tree. */
type ProcessRow = { readonly pid: number; readonly ppid: number; readonly rssKb: number }

/**
 * Read the current process table on POSIX.
 * @returns Process rows, or null when `ps` is unavailable.
 */
function readProcessTable(): ProcessRow[] | null {
  if (process.platform === 'win32') return null
  const result = spawnSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
  if (result.status !== 0) return null
  const rows: ProcessRow[] = []
  for (const line of result.stdout.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length !== 3) continue
    const pid = Number(parts[0])
    const ppid = Number(parts[1])
    const rssKb = Number(parts[2])
    if (Number.isFinite(pid) && Number.isFinite(ppid) && Number.isFinite(rssKb)) {
      rows.push({ pid, ppid, rssKb })
    }
  }
  return rows
}

/**
 * Sum RSS over one process and all descendants currently in the table.
 * @param rows - Process table snapshot.
 * @param rootPid - Root process id.
 * @returns Total RSS in kilobytes, or null when the root is absent.
 */
function treeRssKb(rows: readonly ProcessRow[], rootPid: number): number | null {
  const byParent = new Map<number, ProcessRow[]>()
  let root: ProcessRow | undefined
  for (const row of rows) {
    if (row.pid === rootPid) root = row
    const siblings = byParent.get(row.ppid)
    if (siblings === undefined) byParent.set(row.ppid, [row])
    else siblings.push(row)
  }
  if (root === undefined) return null
  let total = 0
  const stack: ProcessRow[] = [root]
  while (stack.length > 0) {
    const current = stack.pop() as ProcessRow
    total += current.rssKb
    for (const child of byParent.get(current.pid) ?? []) stack.push(child)
  }
  return total
}

/** Running sampler handle. */
export type ProcessTreeSampler = {
  /** Stop sampling and return peak RSS in bytes, or null when no sample was read. */
  stop(): number | null
}

/**
 * Poll the process tree rooted at `rootPid` until `stop()` is called.
 * @param rootPid - Worker process id.
 * @param intervalMs - Poll interval in milliseconds.
 * @returns Sampler handle.
 */
export function startProcessTreeSampler(rootPid: number, intervalMs = 50): ProcessTreeSampler {
  let peakKb: number | null = null
  const sample = (): void => {
    const rows = readProcessTable()
    if (rows === null) return
    const total = treeRssKb(rows, rootPid)
    if (total !== null && (peakKb === null || total > peakKb)) peakKb = total
  }
  sample()
  const timer = setInterval(sample, intervalMs)
  return {
    stop(): number | null {
      clearInterval(timer)
      sample()
      return peakKb === null ? null : peakKb * 1024
    },
  }
}

/**
 * Estimate the install root for an executable found in a package or app bundle.
 * @param executable - Resolved executable path.
 * @returns Directory to measure, or undefined when only the file itself is safe to measure.
 */
export function installRootForExecutable(executable: string): string | undefined {
  const real = existsSync(executable) ? realpathSync(executable) : executable
  const appMarker = real.indexOf('.app/')
  if (appMarker >= 0) return real.slice(0, appMarker + 4)
  const normalized = real.replaceAll('\\', '/')
  const parts = normalized.split('/')
  const packageIndex = parts.findIndex(part => /(?:graphviz|inkscape)/i.test(part))
  if (packageIndex <= 0) return undefined
  const trailing = parts.slice(packageIndex + 1)
  const binIndex = trailing.findIndex(part => part.toLowerCase() === 'bin')
  if (binIndex < 0) return undefined
  const versionSegment = trailing[0]
  const end = versionSegment !== undefined && /^\d/.test(versionSegment)
    ? packageIndex + 2
    : packageIndex + 1
  return parts.slice(0, end).join(sep)
}
