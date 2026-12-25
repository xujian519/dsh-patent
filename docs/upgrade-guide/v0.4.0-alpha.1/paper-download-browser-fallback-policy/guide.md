---
kind: upgrade-guide
description: "`paper_download` now requires a page extractor that declares `enforcesPrivateNetworkPolicy` before opening a record page, so the shipped `EgoExtractor` fallback is disabled by default."
---

# `paper_download` browser fallback requires a policy-enforcing extractor

English | [中文](guide.zh.md)

## Change

`paper_download` validates every direct download URI and redirect hop, resolves each hostname, classifies every IPv4 and IPv6 answer, and pins the approved addresses to the hop's connection. When a configured outbound proxy would carry a hostname, the guarded transport refuses the request because the proxy would resolve that hostname outside the pinned addresses; validated public IP-literal requests may still use the proxy route. When the direct PDF link is missing or the direct fetch fails, the tool previously opened the record page through the shipped `EgoExtractor` to extract a PDF link.

The browser fallback now requires two conditions: the record page passes the same URL guard, and the configured `PageExtractor` sets `enforcesPrivateNetworkPolicy: true`. The shipped `EgoExtractor` does not declare that capability because it cannot reject non-public destinations on the initial page, redirects, subresources, and resolved connections. With the default configuration, `paper_download` therefore stops with a `browser extraction disabled` failure instead of opening the record page.

## Migration

1. Confirm that `paper_download` receives a direct PDF link from the connector metadata; direct downloads continue to work without browser extraction.
2. If your deployment relies on the record-page fallback, inject an extractor through the `extractor` field of `createPaperDownloadTool`'s `PaperDownloadDeps` (alongside the required `registry`), whose browser runtime enforces the private-network policy on the initial page, every redirect, every subresource, and every resolved connection, and set `enforcesPrivateNetworkPolicy: true` on it.
3. Do not set the flag on a wrapper around `EgoExtractor` or `BrowserUseExtractor`; those runtimes do not enforce the policy.
4. Run a call whose direct link fails and confirm that an enforcing extractor extracts the PDF link or that the call reports the explicit failure.
