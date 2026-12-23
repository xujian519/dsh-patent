import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Rolldown, type UserConfig } from 'tsdown'
import { clientBundle } from '../tsdown.client.ts'

const require = createRequire(import.meta.url)
const workerSpecifier = 'pdfjs-dist/build/pdf.worker.min.mjs?raw'
const workerModule = '\0dsh-pdf-worker.mjs'

/** FortuneSheet omits its repository license from the npm payload. */
function excelLicenseBanner(): string {
  const fortune = readFileSync(join(import.meta.dirname, 'licenses/FortuneSheet.txt'), 'utf8')
  const excel = readFileSync(join(dirname(require.resolve('exceljs/package.json')), 'LICENSE'), 'utf8')
  const xml = readFileSync(join(dirname(dirname(require.resolve('fast-xml-parser'))), 'LICENSE'), 'utf8')
  const csv = readFileSync(join(dirname(require.resolve('papaparse/package.json')), 'LICENSE'), 'utf8')
  const zip = readFileSync(join(dirname(require.resolve('fflate/package.json')), 'LICENSE'), 'utf8')
  const xlsRoot = dirname(require.resolve('xlsx'))
  const xls = readdirSync(xlsRoot).filter(name => /^(LICENSE|NOTICE)(\.|$)/u.test(name)).sort()
    .map(name => readFileSync(join(xlsRoot, name), 'utf8')).join('\n')
  return ['//! Bundled spreadsheet license notices', ...`${fortune}\n${excel}\n${xml}\n${csv}\n${zip}\n${xls}`.trimEnd().split('\n').map(line => `// ${line}`)].join('\n')
}

/** License files for PDF.js and the data embedded beside its runtime. */
function pdfLicenseFiles(root: string): string[] {
  return ['LICENSE', ...['cmaps', 'standard_fonts', 'wasm'].flatMap(directory =>
    readdirSync(join(root, directory)).filter(name => name.startsWith('LICENSE')).sort()
      .map(name => `${directory}/${name}`),
  )]
}

/** Keep every bundled PDF.js license visible in the published client artifact. */
function pdfLicenseBanner(): string {
  const root = dirname(require.resolve('pdfjs-dist/package.json'))
  const notice = pdfLicenseFiles(root).map(name =>
    `${name}\n\n${readFileSync(join(root, name), 'utf8').trimEnd()}`,
  ).join('\n\n')
  return ['//! Bundled PDF.js license notices', ...notice.split('\n').map(line => `// ${line}`)].join('\n')
}

/** Keep font mappings and image decoders in the same artifact as their PDF.js runtime. */
function pdfAssets(): string {
  const root = dirname(require.resolve('pdfjs-dist/package.json'))
  return JSON.stringify(Object.fromEntries([
    ['cMapUrl', 'cmaps'], ['standardFontDataUrl', 'standard_fonts'], ['wasmUrl', 'wasm'],
  ].map(([kind, directory]) => [kind, Object.fromEntries(
    readdirSync(join(root, directory!)).filter(name => !name.startsWith('LICENSE')).sort()
      .map(name => [name, readFileSync(join(root, directory!, name)).toString('base64')]),
  )])))
}

/** Runtime packages bundled only into the lazy Rich Markdown editor chunk. */
const richRuntimeRoots = [
  '@tiptap/core', '@tiptap/markdown', '@tiptap/react', '@tiptap/starter-kit',
  '@tiptap/extension-heading', '@tiptap/extension-image', '@tiptap/extension-list',
  '@tiptap/extension-paragraph', '@tiptap/extension-placeholder', '@tiptap/extension-table',
  '@tiptap/pm', 'lucide-react',
]

/** Locate one installed package directory from a dependent package directory. */
function locatePackage(name: string, from: string): string | undefined {
  let directory = from
  while (true) {
    const candidate = join(directory, 'node_modules', ...name.split('/'))
    try {
      const real = realpathSync(candidate)
      const manifest = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')) as { name?: string }
      if (manifest.name === name) return real
    } catch (error: unknown) {
      if (!(error instanceof Error)) throw error
    }
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/** License notices for every runtime package bundled into the lazy Rich Markdown chunk. */
function richLicenseBanner(): string {
  const notices = new Set<string>()
  const seen = new Set<string>()
  const visit = (name: string, from: string): void => {
    if (seen.has(name)) return
    seen.add(name)
    const directory = locatePackage(name, from)
    if (directory === undefined) throw new Error(`tsdown: Rich Markdown dependency ${name} is not installed`)
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
      readonly dependencies?: Record<string, string>
    }
    if (!name.startsWith('@types/')) {
      const files = readdirSync(directory).filter(entry => /^(?:LICENSE|NOTICE)/iu.test(entry)).sort()
      for (const file of files) notices.add(`${name}\n\n${readFileSync(join(directory, file), 'utf8').trimEnd()}`)
    }
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, directory)
  }
  for (const root of richRuntimeRoots) visit(root, import.meta.dirname)
  return ['//! Bundled Rich Markdown license notices', ...[...notices].join('\n\n').split('\n').map(line => `// ${line}`)].join('\n')
}

/** The dynamic client factory has no module URL from which to resolve a Worker file. */
const pdfWorker: NonNullable<UserConfig['plugins']> = [{
  name: 'dsh-pdf-worker-source',
  resolveId(source) {
    return source === workerSpecifier ? workerModule : null
  },
  load(id) {
    if (id !== workerModule) return null
    const path = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs')
    this.addWatchFile(path)
    return `export default ${JSON.stringify(readFileSync(path, 'utf8'))};`
  },
}]

/** Embed a self-contained browser parser without giving it a loader-module dependency. */
const excelWorker: NonNullable<UserConfig['plugins']> = [{
  name: 'dsh-excel-worker-source',
  resolveId(source) { return source === './worker.ts?raw' ? '\0dsh-excel-worker-source' : null },
  async load(id) {
    if (id !== '\0dsh-excel-worker-source') return null
    const parent = this
    const worker = await Rolldown.rolldown({
      input: join(import.meta.dirname, 'src/client/excel/worker.ts'), platform: 'browser',
      resolve: { mainFields: ['browser', 'module', 'main'], aliasFields: [['browser']] },
      transform: { define: { 'process.env.NODE_ENV': JSON.stringify('production') } },
      plugins: [{
        name: 'dsh-excel-worker-dependencies',
        async resolveId(source, importer) {
          // The outer build's license analysis must also see imports embedded in Worker text.
          if (importer?.startsWith(join(import.meta.dirname, 'src')) && !source.startsWith('.')) await parent.resolve(source, importer)
          return null
        },
      }],
    })
    try {
      const result = await worker.generate({ format: 'iife', minify: true })
      const chunk = result.output[0]
      if (chunk?.type !== 'chunk') throw new Error('Excel parser did not emit a JavaScript chunk')
      for (const path of Object.keys(chunk.modules)) this.addWatchFile(path)
      return `export default ${JSON.stringify(chunk.code)};`
    } finally { await worker.close() }
  },
}]

export default (options: Parameters<ReturnType<typeof clientBundle>>[0]): UserConfig[] => {
  const richLicenses = richLicenseBanner()
  const bundle = clientBundle(import.meta.dirname, ['lib/types/index.js'], {
    clientBanner: (fileName) => {
      if (fileName.endsWith('client.pdf.js')) return pdfLicenseBanner()
      if (fileName.endsWith('client.excel.js')) return excelLicenseBanner()
      if (fileName.endsWith('client.RichBody.js')) return richLicenses
      return undefined
    },
  })
  return bundle(options).map(config =>
    config.name?.endsWith('/client') === true ? {
      ...config,
      inputOptions: {
        ...config.inputOptions,
        resolve: { ...config.inputOptions?.resolve, mainFields: ['browser', 'module', 'main'], aliasFields: [['browser']] },
      },
      plugins: [config.plugins, pdfWorker, excelWorker],
      define: { ...config.define, __DSH_PDFJS_ASSETS__: pdfAssets() },
    } : config,
  )
}
