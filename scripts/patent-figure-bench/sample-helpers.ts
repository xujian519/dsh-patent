/**
 * Shared helpers for benchmark sample runners: async command capture, PNG
 * header parsing, and deterministic file hashing.
 *
 * @module patent-figure-bench/sample-helpers
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** Result of one asynchronously captured command. */
export type CommandResult = {
  /** Exit code, or null when killed by a signal. */
  readonly status: number | null
  /** Captured stdout. */
  readonly stdout: string
  /** Captured stderr. */
  readonly stderr: string
  /** Spawn or timeout failure text. */
  readonly error?: string
}

/**
 * Run a command asynchronously and capture its output.
 * @param argv - Program and arguments, passed without a shell.
 * @param cwd - Working directory, or undefined for the current directory.
 * @param timeoutMs - Kill the process after this many milliseconds.
 * @returns Exit status and captured output.
 */
export function runCommand(
  argv: readonly string[],
  cwd?: string,
  timeoutMs = 120_000,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(argv[0] as string, argv.slice(1), {
      ...(cwd === undefined ? {} : { cwd }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let error: string | undefined
    let settled = false
    const finish = (status: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status, stdout, stderr, ...(error === undefined ? {} : { error }) })
    }
    const timer = setTimeout(() => {
      error = `command timed out after ${String(timeoutMs)} ms`
      child.kill('SIGTERM')
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (cause) => {
      error = cause.message
      finish(null)
    })
    child.on('close', (code) => { finish(code) })
  })
}

/**
 * Read PNG signature dimensions from the IHDR chunk without decoding pixels.
 * @param path - PNG file path.
 * @returns Pixel width and height, or undefined for a non-PNG.
 */
export function pngSize(path: string): { readonly widthPx: number; readonly heightPx: number } | undefined {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    // A missing output file is reported as an absent PNG to the sample checks.
    void error
    return undefined
  }
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 24 || !signature.every((value, index) => bytes[index] === value)) return undefined
  return { widthPx: bytes.readUInt32BE(16), heightPx: bytes.readUInt32BE(20) }
}

/**
 * Compute the SHA-256 digest of a file.
 * @param path - File path.
 * @returns Lowercase hex digest.
 */
export function fileDigest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * Read a UTF-8 text file.
 * @param path - File path.
 * @returns File content.
 */
export function readText(path: string): string {
  return readFileSync(path, 'utf8')
}

/**
 * Check whether a value is a plain JSON object.
 * @param value - Parsed JSON value.
 * @returns True for a non-null, non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
