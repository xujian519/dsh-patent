/** Host entry registers the client plugin without adding Host behavior. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as hostEntry from '../src/index.ts'

it('does not provide a Host documentStaticHtml service', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(hostEntry)
  expect(ctx.get('documentStaticHtml')).toBeUndefined()
})
