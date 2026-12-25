import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import {
  CAD_PRECHECK_FILENAME,
  buildCadPrecheckScript,
} from '../src/figure/freecad-cad-precheck-script.ts'
import {
  parseCadPrecheckReportJson,
  precheckCadModels,
  type CadPrecheckModel,
} from '../src/figure/cad-precheck.ts'
import { evaluateCadAdmission, resolveCadAdmissionConfig } from '../src/figure/cad-admission.ts'
import { findFreeCadCmd } from '../src/figure/freecad-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import type { CadByteStore } from '../src/figure/pdir/cad-binary-cas.ts'

const tempDirs: string[] = []

function tempDir(): string {
  const path = mkdtempSync(join(tmpdir(), 'dsh-cad-precheck-'))
  tempDirs.push(path)
  return path
}

function fakeExecutable(): string {
  const path = join(tempDir(), 'freecadcmd')
  writeFileSync(path, '')
  return path
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function handleWith(outcome: SubprocessOutcome, stderr = ''): SubprocessHandle {
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: {
      stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    done: Promise.resolve(outcome),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

function report(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    algorithm: { name: 'freecad-cad-precheck', version: 1 },
    freecadVersion: '1.1.3',
    durationMs: 1,
    models: [{
      index: 0,
      sha256: 'a'.repeat(64),
      shapeNull: false,
      isValid: true,
      faces: 6,
      edges: 12,
      closedShell: true,
      manifold: true,
      volumeMm3: 8,
      boundingBoxMm: [2, 2, 2],
      durationMs: 1,
    }],
    ...overrides,
  })
}

function modelFor(bytes: Uint8Array): CadPrecheckModel {
  const digest = sha256(bytes)
  return {
    format: 'STEP',
    source: {
      ref: `figure-sources/${digest}.step`,
      sha256: digest,
      mediaType: 'model/step',
    },
  }
}

function memoryStore(bytesByRef: ReadonlyMap<string, Uint8Array>): Pick<CadByteStore, 'read'> {
  return {
    async read(ref) {
      const bytes = bytesByRef.get(ref)
      if (bytes === undefined) throw new Error('missing')
      return bytes
    },
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('CAD precheck result parsing', () => {
  it('rejects missing fields, non-arrays and non-JSON NaN', () => {
    expect(() => parseCadPrecheckReportJson('{"schemaVersion":1}')).toThrow(/缺失/u)
    expect(() => parseCadPrecheckReportJson(report({ models: {} }))).toThrow(/数组/u)
    expect(() => parseCadPrecheckReportJson(report({ durationMs: Number.NaN }).replace('null', 'NaN'))).toThrow(/合法 JSON/u)
  })

  it('builds a script which hashes files and reports null shapes', () => {
    const script = buildCadPrecheckScript([{ index: 0, path: '/tmp/model.step' }])
    expect(script).toContain('hashlib.sha256')
    expect(script).toContain('Part.read(path)')
    expect(script).toContain('shapeNull')
    expect(script).toContain('allow_nan=False')
  })
})

describe('CAD precheck host verification', () => {
  it('rejects evidence when the declared model digest differs from CAS bytes', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const fake: SubprocessSpawner = {
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        writeFileSync(join(spec.cwd, CAD_PRECHECK_FILENAME), report().replace('a'.repeat(64), 'c'.repeat(64)))
        return handleWith({ exitCode: 0, signal: null })
      },
    }
    await expect(precheckCadModels({
      store: memoryStore(new Map([[model.source.ref, bytes]])),
      models: [model],
      outputDir: tempDir(),
      subprocess: fake,
      executable: fakeExecutable(),
      timeoutMs: 1_000,
    })).rejects.toMatchObject({ code: 'file_conflict' })
  })

  it('maps cancellation and timeout to distinct tool errors', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const waiting: SubprocessSpawner = {
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        const done = new Promise<SubprocessOutcome>((resolve) => {
          const finish = (): void => { resolve({ exitCode: null, signal: 'SIGTERM' }) }
          if (spec.signal?.aborted === true) finish()
          else spec.signal?.addEventListener('abort', finish, { once: true })
        })
        return { ...handleWith({ exitCode: null, signal: null }), done }
      },
    }
    const controller = new AbortController()
    controller.abort()
    await expect(precheckCadModels({
      store: memoryStore(new Map([[model.source.ref, bytes]])),
      models: [model],
      outputDir: tempDir(),
      subprocess: waiting,
      executable: fakeExecutable(),
      timeoutMs: 1_000,
      signal: controller.signal,
    })).rejects.toMatchObject({ code: 'tool_aborted' })
    await expect(precheckCadModels({
      store: memoryStore(new Map([[model.source.ref, bytes]])),
      models: [model],
      outputDir: tempDir(),
      subprocess: waiting,
      executable: fakeExecutable(),
      timeoutMs: 5,
    })).rejects.toMatchObject({ code: 'tool_timeout' })
  })

  it('maps non-zero exit to a structured failure with stderr', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const fake: SubprocessSpawner = {
      spawn: () => handleWith({ exitCode: 1, signal: null }, 'broken FreeCAD script'),
    }
    await expect(precheckCadModels({
      store: memoryStore(new Map([[model.source.ref, bytes]])),
      models: [model],
      outputDir: tempDir(),
      subprocess: fake,
      executable: fakeExecutable(),
      timeoutMs: 1_000,
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })
  })

  it('records both measurement sources and keeps host recomputation authoritative on disagreement', async () => {
    const bytes = Buffer.from('solid model')
    const model = modelFor(bytes)
    const digest = model.source.sha256
    const fake: SubprocessSpawner = {
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        writeFileSync(join(spec.cwd, CAD_PRECHECK_FILENAME), report().replace('a'.repeat(64), digest))
        return handleWith({ exitCode: 0, signal: null })
      },
    }
    const result = await precheckCadModels({
      store: memoryStore(new Map([[model.source.ref, bytes]])),
      models: [model],
      outputDir: tempDir(),
      subprocess: fake,
      executable: fakeExecutable(),
      timeoutMs: 1_000,
      providerEvidence: [{
        modelSha256: digest,
        source: { kind: 'provider', implementation: 'cad-studio-export', version: '0.50.0' },
        recomputable: false,
        shapeNull: false,
        isValid: false,
        faces: 6,
        edges: 12,
        closedShell: false,
        manifold: true,
        volumeMm3: 8,
        boundingBoxMm: [2, 2, 2],
      }],
    })
    expect(result.evidence[0]?.isValid).toBe(true)
    expect(result.comparisons[0]?.sources.map(source => source.kind)).toEqual(['host-freecad', 'provider'])
    expect(result.comparisons[0]?.conflicts).toEqual(expect.arrayContaining([
      expect.stringContaining('isValid'),
      expect.stringContaining('closedShell'),
    ]))
  })
})

function realSubprocessSpawner(): SubprocessSpawner {
  return {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0] as string, spec.argv.slice(1), {
        cwd: spec.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: spec.env === undefined ? process.env : { ...process.env, ...spec.env },
      })
      let stdoutText = ''
      let stderrText = ''
      child.stdout.on('data', (chunk: Buffer) => { stdoutText += chunk.toString() })
      child.stderr.on('data', (chunk: Buffer) => { stderrText += chunk.toString() })
      const done = new Promise<SubprocessOutcome>((resolve) => {
        child.on('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
      })
      spec.signal?.addEventListener('abort', () => { child.kill('SIGTERM') }, { once: true })
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: () => ({ text: stdoutText, nextOffset: stdoutText.length, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderrText, nextOffset: stderrText.length, lossy: false }) },
        },
        done,
        terminate: () => { child.kill('SIGTERM') },
        waitForExit: () => Promise.resolve(true),
      }
    },
  }
}

const hasFreeCad = findFreeCadCmd() !== undefined

describe.skipIf(!hasFreeCad)('real FreeCAD CAD precheck', () => {
  it('accepts a valid STEP fixture and fails a null BREP shape with the same digest check', async () => {
    const valid = readFileSync(new URL('./fixtures/structure-bracket.step', import.meta.url))
    const executable = findFreeCadCmd()
    if (executable === undefined) throw new Error('FreeCAD executable disappeared during the test')
    const validModel = modelFor(valid)
    const empty = new Uint8Array()
    const emptyDigest = sha256(empty)
    const emptyModel: CadPrecheckModel = {
      format: 'BREP',
      source: {
        ref: `figure-sources/${emptyDigest}.brep`,
        sha256: emptyDigest,
        mediaType: 'application/octet-stream',
      },
    }
    const store = memoryStore(new Map([
      [validModel.source.ref, valid],
      [emptyModel.source.ref, empty],
    ]))
    const validResult = await precheckCadModels({
      store,
      models: [validModel],
      outputDir: tempDir(),
      subprocess: realSubprocessSpawner(),
      executable,
      timeoutMs: 120_000,
    })
    expect(validResult.report.models[0]).toMatchObject({
      sha256: validModel.source.sha256,
      shapeNull: false,
      isValid: true,
      closedShell: true,
    })
    expect(validResult.evidence[0]?.source.kind).toBe('host-freecad')

    const configuration = resolveCadAdmissionConfig({
      requireInterferenceCheck: false,
      requireWallThicknessCheck: false,
    })
    expect(evaluateCadAdmission({
      purpose: 'formal-structure',
      source: {
        bundleRef: { ref: `cad_source_bundle@${'b'.repeat(64)}`, sha256: 'b'.repeat(64), mediaType: 'application/json' },
        exportFiles: [{ source: validModel.source }],
      },
      geometry: validResult.evidence,
      config: configuration,
    }).status).toBe('passed')

    const invalidResult = await precheckCadModels({
      store,
      models: [emptyModel],
      outputDir: tempDir(),
      subprocess: realSubprocessSpawner(),
      executable,
      timeoutMs: 120_000,
    })
    expect(invalidResult.report.models[0]).toMatchObject({
      sha256: emptyModel.source.sha256,
      shapeNull: true,
    })
    expect(evaluateCadAdmission({
      purpose: 'formal-structure',
      source: {
        bundleRef: { ref: `cad_source_bundle@${'b'.repeat(64)}`, sha256: 'b'.repeat(64), mediaType: 'application/json' },
        exportFiles: [{ source: emptyModel.source }],
      },
      geometry: invalidResult.evidence,
      config: configuration,
    }).status).toBe('failed')
  })
})
