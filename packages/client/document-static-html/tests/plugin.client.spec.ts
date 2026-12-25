// @vitest-environment jsdom
/** Browser service exposes static HTML preparation and withdraws it on unload. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/client/index.ts'

it('provides the sanitizer service and withdraws it on unload', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  expect('default' in plugin).toBe(false)
  expect(Loader.prototype.unwrapExports(plugin)).toBe(plugin)
  const fiber = ctx.plugin(plugin)
  await fiber
  const clean = ctx.documentStaticHtml.sanitize('<!doctype html><html><body><script>alert(1)</script><p>Text</p></body></html>')
  expect(clean).toContain('<p>Text</p>')
  expect(clean).not.toContain('<script')
  await fiber.dispose()
  expect(ctx.get('documentStaticHtml')).toBeUndefined()
})
