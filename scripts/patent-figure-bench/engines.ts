/**
 * Engine metadata recorded beside the benchmark: version, license, platform
 * support, installation size, and the fallback when an engine is unavailable.
 *
 * @module patent-figure-bench/engines
 */

import { createRequire } from 'node:module'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { EngineRecord } from './types.ts'
import {
  commandOutput,
  installRootForExecutable,
  packageRootFromEntry,
  pathSizeBytes,
  runCapture,
  type HostEnvironment,
} from './host.ts'

/** Static metadata for each measured engine. */
const ENGINE_METADATA: readonly Omit<EngineRecord, 'hostVersion' | 'installBytes' | 'available'>[] = [
  {
    id: 'graphviz-wasm',
    name: 'Graphviz WASM (@viz-js/viz)',
    license: 'MIT',
    platforms: ['macOS', 'Linux', 'Windows'],
    fallback: 'Set figureRenderer="cli" to use system dot; png/pdf and oversized DOT already route to CLI.',
  },
  {
    id: 'graphviz-cli',
    name: 'Graphviz dot CLI',
    license: 'EPL-2.0',
    platforms: ['macOS', 'Linux', 'Windows'],
    fallback: 'Bundled WASM engine renders SVG; install dot or set graphvizExecutable / DSH_GRAPHVIZ_DOT for CLI formats.',
  },
  {
    id: 'inkscape',
    name: 'Inkscape CLI',
    license: 'GPL-3.0-or-later',
    platforms: ['macOS', 'Linux', 'Windows'],
    fallback: 'Set figureTextToPath=false to skip outlining; png/pdf export falls back to the direct renderer with a warning.',
  },
  {
    id: 'chromium',
    name: 'Chromium / Google Chrome headless',
    license: 'BSD-3-Clause (Chromium); Google Chrome distribution uses Google Chrome Terms of Service',
    platforms: ['macOS', 'Linux', 'Windows'],
    fallback: 'Set chromePath to an installed browser. SVG path needs Chrome only; HTML fallback also needs pymupdf.',
  },
  {
    id: 'python-filing',
    name: 'Python filing engine (build.py / verify.py / render_figures.py)',
    license: 'PSF-2.0 (Python); MIT (python-docx); BSD-3-Clause (lxml); MIT-CMU (Pillow); AGPL-3.0 or commercial (pymupdf, HTML fallback only)',
    platforms: ['macOS', 'Linux', 'Windows'],
    fallback: 'Set pythonPath / DSH_PYTHON_PATH or install the packaged runtime at DSH_PRIMARY_RUNTIME.',
  },
]

/** Python engine metadata printed as JSON. */
const PYTHON_PROBE = [
  'import importlib, importlib.metadata as md, json, os',
  'specs = [("python-docx", "docx"), ("lxml", "lxml"), ("Pillow", "PIL"), ("pymupdf", "fitz")]',
  'def size_of(path):',
  '    if os.path.isfile(path): return os.path.getsize(path)',
  '    total = 0',
  '    for base, _, files in os.walk(path):',
  '        for name in files:',
  '            p = os.path.join(base, name)',
  '            if not os.path.islink(p): total += os.path.getsize(p)',
  '    return total',
  'components = []',
  'for dist_name, module_name in specs:',
  '    try:',
  '        dist = md.distribution(dist_name)',
  '        license_text = dist.metadata.get("License-Expression") or dist.metadata.get("License") or ""',
  '        version = dist.version',
  '    except Exception:',
  '        continue',
  '    try:',
  '        mod = importlib.import_module(module_name)',
  '        path = os.path.dirname(mod.__file__) if getattr(mod, "__file__", None) else None',
  '        bytes_value = size_of(path) if path else None',
  '    except Exception:',
  '        bytes_value = None',
  '    components.append({"name": dist_name, "version": version, "license": license_text.strip() or "unknown", "bytes": bytes_value})',
  'print(json.dumps({"version": ".".join(str(v) for v in __import__("sys").version_info[:3]), "components": components}, ensure_ascii=False))',
].join('\n')

/**
 * Read package version and license fields from a resolved package entry.
 * @param entry - Resolved entry file inside a package.
 * @param packageName - Expected package name.
 * @returns Version, license, and package root; nulls when unavailable.
 */
function packageMetadata(entry: string | undefined, packageName: string): {
  readonly version: string
  readonly license: string
  readonly root: string | undefined
} {
  if (entry === undefined) return { version: 'not-found', license: 'unknown', root: undefined }
  const root = packageRootFromEntry(entry, packageName)
  if (root === undefined) return { version: 'unknown', license: 'unknown', root: undefined }
  try {
    const parsed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      version?: unknown
      license?: unknown
    }
    return {
      version: typeof parsed.version === 'string' ? parsed.version : 'unknown',
      license: typeof parsed.license === 'string' ? parsed.license : 'unknown',
      root,
    }
  } catch (error) {
    // A malformed package manifest makes the version unknown without failing the benchmark.
    void error
    return { version: 'unknown', license: 'unknown', root }
  }
}

/**
 * Resolve the @viz-js/viz entry from the patent-tools package that owns the dependency.
 * @returns Entry path or undefined.
 */
function resolveVizEntry(): string | undefined {
  try {
    const requireFromTools = createRequire(new URL('../../packages/patent/patent-tools/package.json', import.meta.url))
    return requireFromTools.resolve('@viz-js/viz')
  } catch (error) {
    // A missing optional dependency is reported as unavailable instead of failing the host probe.
    void error
    return undefined
  }
}

/**
 * Measure an executable tree or fall back to the file size.
 * @param executable - Resolved executable path.
 * @returns Installation size in bytes, or null.
 */
function executableSize(executable: string | undefined): number | null {
  if (executable === undefined) return null
  const root = installRootForExecutable(executable)
  if (root !== undefined) return pathSizeBytes(root)
  try {
    return statSync(executable).size
  } catch (error) {
    // An unreadable executable path is reported as an unknown size.
    void error
    return null
  }
}

/**
 * Measure Inkscape's macOS app bundle when the wrapper script resolves to it.
 * @param host - Detected host environment.
 * @returns Installation size in bytes, or null.
 */
function inkscapeSize(host: HostEnvironment): number | null {
  const app = '/Applications/Inkscape.app'
  if (existsSync(app)) return pathSizeBytes(app)
  return executableSize(host.inkscape)
}

/**
 * Probe installed engine versions, sizes, and Python components.
 * @param host - Detected host environment.
 * @returns Engine records in metadata order.
 */
export function probeEngines(host: HostEnvironment): EngineRecord[] {
  const viz = packageMetadata(resolveVizEntry(), '@viz-js/viz')
  const dotVersion = host.dot === undefined ? 'not-found' : (/version\s+([^\s(]+)/.exec(commandOutput([host.dot, '-V']))?.[1] ?? 'unknown')
  const inkscapeVersion = host.inkscape === undefined ? 'not-found' : (commandOutput([host.inkscape, '--version']).split('\n')[0] ?? 'unknown')
  const chromeVersion = host.chrome === undefined ? 'not-found' : (commandOutput([host.chrome, '--version'], 5_000) || 'unknown')
  const pythonProbe = host.python === undefined
    ? undefined
    : runCapture([host.python, '-c', PYTHON_PROBE], undefined, 15_000)
  let pythonData: {
    version?: string
    components?: { name: string; version: string; license: string; bytes: number | null }[]
  } = {}
  if (pythonProbe?.status === 0) {
    try {
      pythonData = JSON.parse(pythonProbe.stdout) as typeof pythonData
    } catch (error) {
      // Malformed probe output leaves Python recorded as unknown rather than aborting the suite.
      void error
    }
  }
  const pythonComponents = Array.isArray(pythonData.components) ? pythonData.components : []
  const pythonBytes = pythonComponents.reduce((sum, component) => sum + (component.bytes ?? 0), 0)
  const values: Record<string, { version: string; bytes: number | null; available: boolean; components?: EngineRecord['components'] }> = {
    'graphviz-wasm': {
      version: viz.version,
      bytes: viz.root === undefined ? null : pathSizeBytes(viz.root),
      available: viz.version !== 'not-found',
    },
    'graphviz-cli': {
      version: dotVersion,
      bytes: executableSize(host.dot),
      available: host.dot !== undefined,
    },
    inkscape: {
      version: inkscapeVersion,
      bytes: inkscapeSize(host),
      available: host.inkscape !== undefined,
    },
    chromium: {
      version: chromeVersion,
      bytes: executableSize(host.chrome),
      available: host.chrome !== undefined,
    },
    'python-filing': {
      version: host.python === undefined ? 'not-found' : `Python ${pythonData.version ?? 'unknown'}`,
      bytes: pythonBytes > 0 ? pythonBytes : null,
      available: host.python !== undefined && pythonProbe?.status === 0,
      components: pythonComponents,
    },
  }
  return ENGINE_METADATA.map((metadata) => {
    const measured = values[metadata.id]
    return {
      ...metadata,
      license: metadata.id === 'graphviz-wasm' && viz.license !== 'unknown'
        ? `${viz.license} (@viz-js/viz)`
        : metadata.license,
      hostVersion: measured?.version ?? 'not-found',
      installBytes: measured?.bytes ?? null,
      available: measured?.available ?? false,
      ...(measured?.components === undefined ? {} : { components: measured.components }),
    }
  })
}
