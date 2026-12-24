/**
 * Reuse the catalog provider unless the route changes protocol. Rebuilding from fields can lose
 * provider-specific implementations such as Bedrock's; an overridden protocol re-applies the catalog
 * provider's request-contract wrappers to replacement streams. Credentials arrive separately as request options.
 * @see [Resolve the model catalog](../README.md#resolve-the-model-catalog)
 * @module dsh-llm-pi-ai/provider
 */

import type { Api, ApiKeyAuth, Model, Provider, ProviderStreams } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { cloudflareStreams } from '@earendil-works/pi-ai/providers/cloudflare-stream'
import { withOpenCodeSessionHeader } from '@earendil-works/pi-ai/providers/opencode-headers'
import { catalogProvider, PiAiCatalogError } from './catalog.ts'
import { createProvider } from './models.ts'

/**
 * Offer only protocols that can authenticate with the configured key, endpoint and headers. Catalog
 * providers retain their native protocols even when an explicit override would be refused.
 * @see [Configure provider routes](../README.md#configure-provider-routes)
 */
const PROTOCOLS: Readonly<Record<string, () => ProviderStreams>> = {
  'openai-completions': openAICompletionsApi,
  'openai-responses': openAIResponsesApi,
  'anthropic-messages': anthropicMessagesApi,
  'google-generative-ai': googleGenerativeAIApi,
}

/**
 * Every wire protocol a configured route may name, most-reached first. The
 * order is the table's and therefore stable; a configuration surface offering
 * a choice presents the first as its default, which is why the protocol a
 * hand-declared gateway most often speaks leads.
 * @returns the supported protocol identifiers.
 */
export function supportedProtocols(): readonly string[] {
  return Object.keys(PROTOCOLS)
}

/**
 * Request-contract wrappers by catalog provider id. A catalog provider owns
 * more than its api implementations: the OpenCode gateways refuse any request
 * without a per-conversation `x-opencode-session`, so pi-ai wraps each of that
 * provider's implementations to derive the header from the request's
 * `sessionId`; the Cloudflare providers resolve the account and gateway
 * placeholders in a model's endpoint from the request's ambient values, which
 * only that provider's own auth resolution supplies. Replacing those
 * implementations with the protocol table's, which an explicit route `api`
 * does, drops the obligation — the gateway refuses the request before the
 * model runs, or the endpoint keeps its literal placeholders. Each wrapper is
 * re-applied to the replacement so the catalog provider's obligation survives
 * the override.
 *
 * Keyed by catalog provider id, never by endpoint host: a route naming a
 * catalog provider inherits that provider's obligations, and a route pi-ai
 * does not ship — a private gateway the deployment describes itself — has no
 * catalog contract to inherit. The wrappers come from pi-ai rather than being
 * restated here, so the header name, the placeholder names, and their
 * per-request derivations stay upstream-owned.
 */
const CATALOG_STREAM_WRAPPERS: Readonly<Record<string, (streams: ProviderStreams) => ProviderStreams>> = {
  'cloudflare-ai-gateway': cloudflareStreams,
  'cloudflare-workers-ai': cloudflareStreams,
  opencode: withOpenCodeSessionHeader,
  'opencode-go': withOpenCodeSessionHeader,
}

/**
 * Explicit references already failed upstream if unresolved. Treat a missing key here as intentionally
 * unauthenticated and let the protocol decide whether it needs authorization.
 * @param name - display name used as the resolution's status label.
 * @returns the api-key auth for a harness-authenticated route.
 */
function harnessApiKeyAuth(name: string): ApiKeyAuth {
  return {
    name,
    resolve: ({ credential }) => Promise.resolve({
      auth: credential?.key === undefined ? {} : { apiKey: credential.key },
      source: name,
    }),
  }
}

/** The resolved route facts provider construction reads. */
interface ProviderSpec {
  /** Provider route key; also the `Models` collection key and each model's `provider`. */
  provider: string
  /** Display name for selectors and status labels. */
  displayName: string
  /** Wire protocol override; absent means each model keeps its catalog protocol. */
  api?: string
  /** Endpoint override already applied to {@link models}; kept for provider-level display. */
  baseURL?: string
  /** The route's materialized models, in configuration order. */
  models: readonly Model<Api>[]
  /**
   * Whether the profile names a credential, which it does through `apiKeyEnv`
   * alone: configuration carries the reference, never the secret. Only that
   * decides whether {@link routeAuth} adds the harness's own api-key method to
   * a catalog provider that offers none; the key itself still arrives per
   * request, never at construction.
   */
  namesCredential: boolean
}

/**
 * Preserve native credential discovery even when the protocol changes. An explicit key needs an apiKey
 * method for pi-ai to honor it, including on an OAuth-only route. Leave keyless profiles unchanged.
 * @param spec - the resolved route facts.
 * @param catalog - the installed catalog provider, when pi-ai ships one.
 * @returns the auth to construct this route's provider with.
 */
function routeAuth(spec: ProviderSpec, catalog: Provider | undefined): Provider['auth'] {
  if (catalog === undefined) return { apiKey: harnessApiKeyAuth(spec.displayName) }
  if (catalog.auth.apiKey !== undefined || !spec.namesCredential) return catalog.auth
  return { ...catalog.auth, apiKey: harnessApiKeyAuth(spec.displayName) }
}

/**
 * Reuse an installed catalog provider with this route's models and identity.
 * Model dispatch stays with the catalog provider, so its API implementations,
 * compatibility quirks, and ambient credential discovery are preserved exactly.
 * Catalog-owned dynamic refresh is dropped: this route's catalog is the
 * settings document, and a background refresh would contradict it.
 */
function reuseCatalogProvider(base: Provider, spec: ProviderSpec): Provider {
  // Provider-level `baseUrl` is display metadata: pi-ai routes every request
  // through `Model.baseUrl`, which model resolution has already overridden.
  const baseUrl = spec.baseURL ?? base.baseUrl
  return {
    id: spec.provider,
    name: spec.displayName,
    ...baseUrl === undefined ? {} : { baseUrl },
    auth: routeAuth(spec, base),
    getModels: () => spec.models,
    // Delegated rather than copied: the catalog provider stays the receiver, so
    // an implementation holding state on itself keeps working.
    stream: (model, context, options) => base.stream(model, context, options),
    streamSimple: (model, context, options) => base.streamSimple(model, context, options),
  }
}

/**
 * Build the pi-ai provider for one resolved route.
 * @param spec - the resolved route facts.
 * @returns the provider to register in the adapter's `Models` collection.
 * @throws Error when the route names a wire protocol this build cannot serve.
 */
export function buildProvider(spec: ProviderSpec): Provider {
  const catalog = catalogProvider(spec.provider)
  // A catalog route keeping its catalog protocol reuses the catalog provider;
  // an explicit protocol means the deployment is repointing the route at a
  // different wire format, which only the protocol table can serve.
  if (catalog !== undefined && spec.api === undefined) return reuseCatalogProvider(catalog, spec)

  // Every model on this path carries the route's protocol: model resolution
  // requires one for a route the catalog cannot default, and an explicit one
  // replaces each catalog model's own. So the route has a single API.
  const factory = spec.api === undefined ? undefined : PROTOCOLS[spec.api]
  if (factory === undefined) {
    throw new PiAiCatalogError(
      `llm-pi-ai: provider "${spec.provider}" names api "${spec.api}", which this build cannot serve;`
      + ` supported protocols are ${supportedProtocols().join(', ')}`,
    )
  }
  // A route the catalog ships but this profile repoints keeps that provider's
  // request contract; a route the catalog does not ship has none to keep.
  const wrapper = catalog === undefined ? undefined : CATALOG_STREAM_WRAPPERS[spec.provider]
  const streams = factory()
  return createProvider({
    id: spec.provider,
    name: spec.displayName,
    ...spec.baseURL === undefined ? {} : { baseUrl: spec.baseURL },
    auth: routeAuth(spec, catalog),
    models: spec.models,
    api: wrapper === undefined ? streams : wrapper(streams),
  })
}
