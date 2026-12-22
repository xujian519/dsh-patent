/**
 * Shared test helper building JSON responses for the HTTP client and connector specs.
 * @module @deepseek-ai/dsh-tool-literature/tests/runtime/json-response
 */

/**
 * Build a JSON response with the given payload and status.
 * @param payload - value serialized as the response body.
 * @param status - HTTP status code (default 200).
 * @returns a `Response` carrying an `application/json` content type.
 */
export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}
