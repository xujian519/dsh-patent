/** Runs the GitHub CLI on the host with a scrubbed, non-interactive environment. */

import { extname, resolve } from 'node:path'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { execa } from 'execa'
import { whichCommand } from 'which-command'

/** Complete output of one `gh` invocation that ran to an exit code. */
export interface GhOutput {
  /** Process exit code. */
  readonly exitCode: number
  /** Standard output without its final newline. */
  readonly stdout: string
  /** Standard error without its final newline. */
  readonly stderr: string
}

/** Runs `gh` with literal arguments; rejects when the process cannot run to an exit code. */
export type GhRunner = (args: readonly string[], signal: AbortSignal, input?: string) => Promise<GhOutput>

/** Arguments and standard input of one `gh api graphql` invocation. */
export interface GraphqlCall {
  /** Arguments that name the host and make `gh` read the request from standard input. */
  readonly args: readonly string[]
  /** The document and its variables as one line of JSON. */
  readonly input: string
}

/**
 * Build the `gh api graphql` invocation of one request, with the document and its variables as JSON on standard input.
 * No argument then holds a line break of the document: where Windows resolves `gh` to no `.exe` or `.com` file, execa
 * starts it through `cmd.exe` and rejects an argument with a line break before any process starts.
 * @param host - GitHub host the request goes to.
 * @param query - GraphQL document.
 * @param variables - variables of the document, each with the JSON type its declaration names.
 * @returns the arguments and the standard input.
 */
export function graphqlCall(host: string, query: string, variables: Readonly<Record<string, unknown>>): GraphqlCall {
  return { args: ['api', 'graphql', '--hostname', host, '--input', '-'], input: JSON.stringify({ query, variables }) }
}

/** Resolved executable and limits for `gh`. */
interface GhConfig {
  /** Executable name or absolute host path. */
  readonly ghCommand: string
  /** Deadline in milliseconds for one invocation. */
  readonly timeoutMs: number
  /** Maximum captured bytes per output stream. */
  readonly maxOutputBytes: number
}

/** Thrown when the `gh` executable cannot start. */
export class GhUnavailableError extends Error {
  override name = 'GhUnavailableError'
}

/** Thrown when no `gh` executable is found at the configured command. */
export class GhMissingError extends GhUnavailableError {
  override name = 'GhMissingError'
}

/** Thrown when one invocation outlives `timeoutMs`; the process is killed. */
export class GhTimeoutError extends Error {
  override name = 'GhTimeoutError'
}

/** Thrown when an output stream exceeds `maxOutputBytes`; the process is killed. */
export class GhOutputLimitError extends Error {
  override name = 'GhOutputLimitError'
}

/**
 * Build a runner for `gh` on the host. The child inherits the scrubbed parent
 * environment, so variables whose names contain KEY, PASSWORD, SECRET, or
 * TOKEN never reach it and `gh` authenticates from its own credential store.
 * Prompts, update notices, pagers, and colors are disabled. On Windows a `ghCommand` that names no file is reported
 * as missing before any process starts.
 * @param config - executable and limits.
 * @returns the runner.
 */
export function ghRunner(config: GhConfig): GhRunner {
  return async (args, signal, input) => {
    const command = ['gh', ...args.slice(0, 1)].join(' ')
    // The child runs in its own process group so its descendants (a shell's
    // children, for example) are stopped with it: killing only the direct child
    // leaves them holding the output pipes until they exit on their own.
    const detached = process.platform !== 'win32'
    const env = { ...scrubbedParentEnv(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: '', NO_COLOR: '1', CLICOLOR: '0' }
    if (process.platform === 'win32' && await absentOnWindows(config.ghCommand, env, process.cwd())) {
      throw new GhMissingError(`gh was not found: ${config.ghCommand}`)
    }
    const deadline = new AbortController()
    const timer = setTimeout(() => {
      deadline.abort(new GhTimeoutError(`${command} timed out after ${config.timeoutMs}ms`))
    }, config.timeoutMs)
    const forwardAbort = (): void => { deadline.abort(signal.reason) }
    signal.addEventListener('abort', forwardAbort, { once: true })
    const subprocess = execa(config.ghCommand, args, {
      env,
      extendEnv: false,
      ...input === undefined ? { stdin: 'ignore' as const } : { input },
      encoding: 'utf8',
      reject: false,
      detached,
      cancelSignal: deadline.signal,
      maxBuffer: config.maxOutputBytes,
    })
    const pid = subprocess.pid
    const cancel = (): void => {
      if (pid === undefined) return
      try {
        if (detached) process.kill(-pid, 'SIGKILL')
        /* v8 ignore start -- Windows has no process groups, and its lane never runs this coverage gate. */
        else subprocess.kill('SIGKILL')
        /* v8 ignore stop */
      } catch (error) {
        // The process already exited; its group is gone.
        void error
      }
    }
    deadline.signal.addEventListener('abort', cancel, { once: true })
    try {
      const result = await subprocess
      const timeout: unknown = deadline.signal.reason
      if (timeout instanceof GhTimeoutError) throw timeout
      if (result.isCanceled) throw signal.reason
      if (result.isMaxBuffer) throw new GhOutputLimitError(`${command} output exceeds maxOutputBytes`)
      // A result without an exit code failed before the process ran; execa then names the cause in originalMessage,
      // without the command line that shortMessage repeats.
      if (result.exitCode === undefined) {
        if (result.code === 'ENOENT') throw new GhMissingError(`gh was not found: ${config.ghCommand}`)
        throw new GhUnavailableError(`gh could not start: ${String(result.originalMessage)}`)
      }
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', forwardAbort)
      deadline.signal.removeEventListener('abort', cancel)
    }
  }
}

/**
 * Whether Windows has no file for `command`. execa starts a command it resolves to no file through `cmd.exe`, which
 * exits with its own message in the system code page where other systems fail to start, so the runner asks first,
 * with the lookup execa applies and the same inputs. The answer only reports the tool as missing: the command that
 * is started stays the configured one.
 * @param command - the configured executable name or path.
 * @param env - environment of the child, whose `PATH` and `PATHEXT` are searched.
 * @param cwd - working directory of the child, which a relative `command` or `PATH` entry is resolved against.
 * @returns whether the lookup finds no file.
 */
export async function absentOnWindows(command: string, env: Readonly<Record<string, string>>, cwd: string): Promise<boolean> {
  // Windows environment names compare without case; among several spellings the first in sort order is used.
  const value = (name: string): string | undefined => {
    const key = Object.keys(env).sort().find(candidate => candidate.toUpperCase() === name)
    return key === undefined ? undefined : env[key]
  }
  const extension = extname(command)
  const extensions = value('PATHEXT')
  // A command that names its extension is tried under that extension first, also when `PATHEXT` does not list it.
  const pathExt = extension === '' ? extensions : `${extension};${extensions ?? ''}`
  const file = /[/\\:]/.test(command) ? resolve(cwd, command) : command
  const found = await whichCommand(file, { cwd, path: value('PATH') ?? '', ...pathExt === undefined ? {} : { pathExt } })
  return found === undefined
}
