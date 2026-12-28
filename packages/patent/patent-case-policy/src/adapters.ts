/**
 * Cordis adapters for the narrow policy ports. Infrastructure services are
 * imported only here so the policy service depends on the port contracts.
 * @module @deepseek-ai/dsh-patent-case-policy/adapters
 */

import type { Context } from '@deepseek-ai/cordis'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import { parsePatch, PatchParseError } from '@deepseek-ai/dsh-fs-patch'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent'
import type {
  PolicyFileSystem,
  PolicyModelAdmission,
  PolicyModelRequest,
  PolicyPathTarget,
  PolicyPorts,
} from './ports.ts'

/** Concrete file-system target carried by a policy path target. */
class PortPathTarget implements PolicyPathTarget {
  constructor(private readonly target: FsTarget) {}

  get targetKey(): string {
    return this.target.targetKey
  }

  get displayPath(): string {
    return this.target.displayPath
  }

  unwrap(): FsTarget {
    return this.target
  }
}

/**
 * Bind the narrow policy ports to the current Cordis runtime.
 * @param ctx - Policy plugin context carrying file-system, Agent, and model services.
 * @returns Ports backed by the live host services.
 */
export function createPolicyPorts(ctx: Context): PolicyPorts {
  const fs: PolicyFileSystem = {
    async resolve(path, options) {
      return new PortPathTarget(await ctx.fs.resolve(path, options))
    },
    contains(root, target) {
      return ctx.fs.contains((root as PortPathTarget).unwrap(), (target as PortPathTarget).unwrap())
    },
  }
  const modelAdmission: PolicyModelAdmission = {
    register(handler) {
      return ctx.on('llm/request-admission', (request: Readonly<GenerateOptions<string>>) => {
        const modelRequest: PolicyModelRequest = {
          ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
          provider: request.provider,
          model: request.model,
          ...(request.purpose === undefined ? {} : { purpose: request.purpose }),
        }
        return handler(modelRequest)
      })
    },
  }
  return {
    fs,
    patch: {
      paths(input) {
        try {
          return parsePatch(input).flatMap(operation =>
            operation.kind === 'update' && operation.moveTo !== undefined
              ? [operation.path, operation.moveTo]
              : [operation.path])
        } catch (error: unknown) {
          /* v8 ignore next -- parsePatch throws only PatchParseError for malformed model input. */
          if (error instanceof PatchParseError) return undefined
          /* v8 ignore next -- parsePatch throws only PatchParseError for malformed model input. */
          throw error
        }
      },
    },
    agents: {
      sessionOf(sessionId) {
        return ctx.get('agents')?.get(sessionId)?.session
      },
    },
    tools: {
      accessOf(name) {
        return ctx.tools.get(name)?.access
      },
    },
    modelAdmission,
  }
}
