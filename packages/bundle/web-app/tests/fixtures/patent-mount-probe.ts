/**
 * Probe plugin mounted inside the patent overlay's isolate group.
 *
 * It records, per seam service, whether this realm ever published it. Each
 * service is injected on its own rather than as one dependency list: a list
 * stays pending until every member exists, which would hide which one is
 * missing. `patent-mount-driver.ts` imports the same module, waits for the
 * recorded observations to settle, and prints them.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ManagedToolDeclarationView } from '@deepseek-ai/dsh-patent-case-policy'

/** Service names the patent overlay publishes inside its isolate group. */
export const PROBED_SERVICES = [
  'patentData',
  'patentKnowledge',
  'patentWorkflow',
  'patentTeams',
  'patentRuleGate',
  'patentCasePolicy',
  'writingPatterns',
  'patentFigureCapabilities',
  'patentFilingManaged',
  'patentRuleManagedGate',
  'patentCadSources',
] as const

/** Filled by {@link apply}; read by the driver after boot. */
export const mountObservation: {
  readonly services: Record<string, boolean>
  declarations: readonly ManagedToolDeclarationView[]
  settled: boolean
  capture?: () => void
} = { services: {}, declarations: [], settled: false }

export const name = 'patent-mount-probe'

/**
 * Subscribe to each probed service independently and record its arrival.
 * @param ctx - the probe's own context inside the patent isolate group.
 */
export function apply(ctx: Context): void {
  for (const service of PROBED_SERVICES) {
    ctx.inject([service], (scoped) => {
      mountObservation.services[service] = scoped.get(service) !== undefined
      if (Object.keys(mountObservation.services).length === PROBED_SERVICES.length) {
        mountObservation.settled = true
      }
    })
  }
  ctx.inject(['patentCasePolicy'], (scoped) => {
    mountObservation.capture = () => {
      const policy = scoped.get('patentCasePolicy') as {
        readManagedToolDeclarations?: () => readonly ManagedToolDeclarationView[]
      } | undefined
      mountObservation.declarations = policy?.readManagedToolDeclarations?.() ?? []
    }
  })
}
