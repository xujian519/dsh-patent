// Real-composition test: boots a cordis.yml through the real Loader mounting
// @deepseek-ai/dsh-patent-case and @deepseek-ai/dsh-patent-writing.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import PatentCase from '@deepseek-ai/dsh-patent-case'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import PatentWritingService from '@deepseek-ai/dsh-patent-writing'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function boot(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-patent-writing-loader-'))
  const workspace = join(root, 'workspace')
  const deviceRoot = join(root, 'device')
  await mkdir(workspace, { recursive: true })
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-patent-case'",
    '  config:',
    `    deviceRoot: ${JSON.stringify(deviceRoot)}`,
    '    workspaces:',
    `      - ${JSON.stringify(workspace)}`,
    "- name: '@deepseek-ai/dsh-patent-writing'",
    '  config:',
    `    workspaceRoot: ${JSON.stringify(workspace)}`,
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-patent-case', PatentCase],
    ['@deepseek-ai/dsh-patent-writing', PatentWritingService],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

describe('patent-writing real Loader composition through cordis.yml', () => {
  it('mounts ctx.patentWriting and its Remote endpoints over ctx.patentCase', async () => {
    const ctx = await boot()
    expect(ctx.patentWriting).toBeInstanceOf(PatentWritingService)
    expect(ctx.patentWriting.typertRemote.namespace).toBe('patentWriting')
    expect(remoteMethods(ctx.patentWriting).map(marker => marker.exportName ?? marker.method)).toEqual([
      'listAuthorizedMatters',
      'openCase',
      'listDocuments',
      'readDocument',
      'analyzeDocument',
      'listMaterials',
      'openMaterial',
      'createDocumentCandidate',
      'saveDocumentCandidate',
      'listDocumentVersions',
      'restoreDocumentCandidate',
      'renameDocumentCandidate',
      'adoptDocumentCandidate',
      'writeRecoveryDraft',
      'readRecoveryDraft',
      'clearRecoveryDraft',
      'createDocumentSnapshot',
      'listDocumentSnapshots',
      'restoreDocumentSnapshotCandidate',
      'exportDocument',
      'extractDocxDocument',
      'readLocalIndex',
      'rebuildLocalIndex',
    ])
    await expect(ctx.patentWriting.listAuthorizedMatters(new AbortController().signal)).resolves.toEqual([])
  }, 30_000)
})
