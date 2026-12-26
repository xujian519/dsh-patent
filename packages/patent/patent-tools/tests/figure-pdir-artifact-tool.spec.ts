import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import { MATTER_LOG_FILENAME } from '@deepseek-ai/dsh-patent-core-host'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { ApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-core'
import { Config } from '../src/config.ts'
import { createBuildPdirFigureArtifactTool } from '../src/tool/build-pdir-figure-artifact.ts'
import type {
  BuildPdirFigureArtifactCapabilitiesOutput,
  BuildPdirFigureArtifactToolOutput,
} from '../src/tool/build-pdir-figure-artifact.ts'
import { renderFigureCapabilityReport } from '../src/figure/capability-preflight.ts'
import type { FigureDeploymentCapability } from '../src/figure/capability-preflight.ts'

/** 正式 artifact 工具：prepare/build 两阶段与案卷解析。 */

const RECEIPT_REF = `figure_review@${'b'.repeat(64)}`

const FIGURE_INPUT = {
  figure_number: 1,
  figure_type: 'cross_section',
  numerals: {
    'section_part_fig-1_0': '1',
    'section_part_fig-1_1': '2',
  },
  sections: {
    parts: [
      { label: '壳体', outline: [[1, 1], [9, 1], [9, 9], [1, 9]], hatch: 'none' },
      { label: '底座', outline: [[11, 1], [19, 1], [19, 9], [11, 9]], hatch: 'none' },
    ],
    labels: [
      { text: '1', at: [5, 10], from: [5, 5] },
      { text: '2', at: [15, 10], from: [15, 5] },
    ],
  },
}

const SPECIFICATION = [
  '## 技术领域',
  '',
  '本发明属于机械领域。',
  '',
  '## 背景技术',
  '',
  '现有装置结构复杂。',
  '',
  '## 发明内容',
  '',
  '本发明提供一种装置。',
  '',
  '## 附图说明',
  '',
  '图1是剖视图。',
  '',
  '## 具体实施方式',
  '',
  '壳体1与底座2固定连接。',
].join('\n')

const FLOW_SPEC = [
  '## 技术领域',
  '',
  '本发明属于软件领域。',
  '',
  '## 背景技术',
  '',
  '现有流程复杂。',
  '',
  '## 发明内容',
  '',
  '本发明提供一种方法。',
  '',
  '## 附图说明',
  '',
  '图1是流程图。',
  '',
  '## 具体实施方式',
  '',
  '开始1与结束2传输数据。',
].join('\n')

const approvals: ApprovalReceiptVerifier = {
  verify: request => Promise.resolve({
    receiptRef: request.receiptRef,
    issuer: 'host',
    decision: 'approved' as const,
  }),
}

describe('build_pdir_figure_artifact tool', () => {
  it('prepares a semantic digest and builds a stored artifact after approval', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const caseDir = join(root, 'case-1')
      mkdirSync(caseDir, { recursive: true })
      const inputPath = join(root, 'figure.input.json')
      const inputText = JSON.stringify(FIGURE_INPUT)
      writeFileSync(inputPath, inputText)
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, SPECIFICATION)
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        approvals: () => approvals,
      })
      const prepare = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        figure_input_sha256: sha256Hex(inputText),
        specification: specPath,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepare.ready).toBe(true)
      expect(prepare.missingEvidence).toEqual([])
      expect(prepare.semanticDigest).toMatch(/^[0-9a-f]{64}$/)

      const built = await tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        figure_input_sha256: sha256Hex(inputText),
        specification: specPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(built.ready).toBe(true)
      expect(built.artifactRef).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
      expect(built.svgPath).toBeDefined()
      expect(existsSync(built.svgPath as string)).toBe(true)
      expect(built.geometryPath).toMatch(/figure-sources\/[0-9a-f]{64}\.geometry\.json$/u)
      expect(existsSync(built.geometryPath as string)).toBe(true)
      expect(existsSync(join(caseDir, 'figure-sources', 'current', 'fig1.json'))).toBe(true)
      expect(existsSync(join(caseDir, 'artifacts'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a non-string or malformed panel_suffix in the input file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        fontFiles: [],
        approvals: () => approvals,
      })
      const state = { signal: new AbortController().signal } as never
      const numeric = join(root, 'numeric.json')
      writeFileSync(numeric, JSON.stringify({ ...FIGURE_INPUT, panel_suffix: 5 }))
      await expect(tool.execute({ action: 'prepare', case_id: 'case-1', figure_input: numeric }, state))
        .rejects.toThrow(/panel_suffix 必须是字符串/u)
      const malformed = join(root, 'malformed.json')
      writeFileSync(malformed, JSON.stringify({ ...FIGURE_INPUT, panel_suffix: '1A' }))
      await expect(tool.execute({ action: 'prepare', case_id: 'case-1', figure_input: malformed }, state))
        .rejects.toThrow(/必须以字母开头/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('builds a panel input as fig-1A and fig1A files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const caseDir = join(root, 'case-1')
      mkdirSync(caseDir, { recursive: true })
      const inputPath = join(root, 'fig1A.figure-input.json')
      const inputText = JSON.stringify({
        ...FIGURE_INPUT,
        panel_suffix: 'A',
        numerals: { 'section_part_fig-1A_0': '1', 'section_part_fig-1A_1': '2' },
      })
      writeFileSync(inputPath, inputText)
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, SPECIFICATION)
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        approvals: () => approvals,
      })
      const prepare = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        figure_input_sha256: sha256Hex(inputText),
        specification: specPath,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepare.figureId).toBe('fig-1A')
      expect(prepare.panelSuffix).toBe('A')
      expect(prepare.ready).toBe(true)

      const built = await tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        figure_input_sha256: sha256Hex(inputText),
        specification: specPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(built.figureId).toBe('fig-1A')
      expect(built.panelSuffix).toBe('A')
      expect(built.svgPath).toMatch(/fig1A\.pdir\.svg$/u)
      expect(built.inputPath).toMatch(/figure-sources\/[0-9a-f]{64}\.input\.json$/u)
      expect(built.geometryPath).toMatch(/figure-sources\/[0-9a-f]{64}\.geometry\.json$/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('blocks a build when PDIR reports a blocking issue and marks prepare not ready', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const caseDir = join(root, 'case-1')
      mkdirSync(caseDir, { recursive: true })
      const inputPath = join(root, 'figure.input.json')
      writeFileSync(inputPath, JSON.stringify(FIGURE_INPUT))
      const conflictSpec = join(root, 'conflict-spec.md')
      // 标号 1 同时指称「壳体」与「底座」：证据齐全，但编译期给出 blocking 事项。
      writeFileSync(conflictSpec, SPECIFICATION.replace('壳体1与底座2固定连接。', '壳体1与底座2固定连接，底座1为备选。'))
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        approvals: () => approvals,
      })
      const prepare = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: conflictSpec,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepare.ready).toBe(false)
      expect(prepare.issues.join('')).toContain('同时指称')
      await expect(tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: conflictSpec,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/阻断级/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('prepares appearance designs now that view fragments reach PDIR-G', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const inputPath = join(root, 'appearance.input.json')
      writeFileSync(inputPath, JSON.stringify({
        figure_number: 1,
        figure_type: 'appearance_view',
        appearance_views: {
          views: [{ name: '主视图', body: '<rect width="10" height="5"/>', width_mm: 10, height_mm: 5 }],
        },
      }))
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
      })
      const prepared = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepared.figureId).toBe('fig-1')
      expect(prepared.semanticDigest).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('renders ready and incomplete results and handles explicit office/output options', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const inputPath = join(root, 'figure.input.json')
      writeFileSync(inputPath, JSON.stringify(FIGURE_INPUT))
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, SPECIFICATION)
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        fontFiles: [],
        approvals: () => approvals,
      })
      const ready = tool.output?.render?.({}, {
        action: 'build',
        figureId: 'fig-1',
        figureNumber: 1,
        semanticDigest: 'a'.repeat(64),
        ready: true,
        missingEvidence: [],
        issues: [],
        artifactRef: `drawing_artifact@${'b'.repeat(64)}`,
        svgPath: 'fig1.pdir.svg',
        svgSha256: 'c'.repeat(64),
        inputPath: 'input.json',
        geometryPath: 'geometry.json',
      }) as { type: string; text: string }[] | undefined
      expect(ready?.[0]?.text).toContain('PDIR 制品已就绪')
      const incomplete = tool.output?.render?.({}, {
        action: 'prepare',
        figureId: 'fig-1',
        figureNumber: 1,
        semanticDigest: 'a'.repeat(64),
        ready: false,
        missingEvidence: ['部件 a'],
        issues: ['提示'],
      }) as { type: string; text: string }[] | undefined
      expect(incomplete?.[0]?.text).toContain('PDIR 证据未齐')
      expect(incomplete?.[0]?.text).toContain('缺证据：部件 a')

      const built = await tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: specPath,
        semantic_receipt_ref: RECEIPT_REF,
        application_type: 'utility_model',
        office: 'pct',
        output_dir: join(root, 'out'),
        filename: 'custom',
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(built.svgPath).toContain('custom.pdir.svg')
      const stored = JSON.parse((await getArtifact(join(root, 'case-1'), built.artifactRef as string)).text) as { pdir: { document: { applicationType: string } } }
      expect(stored.pdir.document.applicationType).toBe('utility_model')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects missing approvals, missing input files, invalid figure numbers and unknown case ids', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const noApprovals = createBuildPdirFigureArtifactTool({ cwd: root, workRoot: root })
      const inputPath = join(root, 'figure.input.json')
      writeFileSync(inputPath, JSON.stringify(FIGURE_INPUT))
      await expect(noApprovals.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/patentFigureCapabilities/u)

      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
      })
      await expect(tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: join(root, 'missing.json'),
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/不可读/u)
      await expect(tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        figure_input_sha256: 'a'.repeat(64),
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/生成后被修改/u)
      await expect(tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: join(root, 'missing.md'),
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/说明书不可读/u)

      const noNumber = join(root, 'no-number.json')
      writeFileSync(noNumber, JSON.stringify({ figure_type: 'cross_section', sections: { parts: [] } }))
      await expect(tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: noNumber,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/figure_number/u)

      const issueSpec = join(root, 'issue-spec.md')
      writeFileSync(issueSpec, '没有章节的普通文本。')
      const withIssues = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: issueSpec,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(withIssues.issues.length).toBeGreaterThan(0)
      await expect(tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/说明书证据/u)
      const noRoot = createBuildPdirFigureArtifactTool({
        cwd: root,
        approvals: () => approvals,
      })
      await expect(noRoot.execute({
        action: 'build',
        case_id: 'plain-case',
        figure_input: inputPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/无法解析案卷目录/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolves the case from cwd and covers configured style, font and layout options', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const caseDir = join(root, 'case-1')
      mkdirSync(caseDir, { recursive: true })
      writeFileSync(join(caseDir, MATTER_LOG_FILENAME), '# log\n')
      const inputPath = join(root, 'flow.input.json')
      writeFileSync(inputPath, JSON.stringify({
        figure_number: 1,
        figure_type: 'flowchart',
        engine: 'neato',
        numerals: { a: '1', b: '2' },
        steps: [
          { id: 'a', label: '开始', next: ['b'] },
          { id: 'b', label: '结束', next: [] },
        ],
      }))
      const specPath = join(caseDir, 'spec.md')
      writeFileSync(specPath, FLOW_SPEC)
      const stylePath = join(caseDir, 'case-style.yml')
      writeFileSync(stylePath, '{}\n')
      const tool = createBuildPdirFigureArtifactTool({
        cwd: caseDir,
        config: Config({ figureFontMm: 5 }),
        approvals: () => approvals,
        renderLayout: () => Promise.reject(new Error('layout boom')),
      })
      await expect(tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: specPath,
        semantic_receipt_ref: RECEIPT_REF,
        case_style_file: stylePath,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/layout boom/u)
      // 无案级体例时仍按所级体例解析（caseStyleFile 缺省分支）。
      await expect(tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
        specification: specPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/layout boom/u)
      await expect(tool.execute({
        action: 'build',
        case_id: caseDir,
        figure_input: inputPath,
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/案号 .* 不可用/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a case directory outside the working directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    const outside = mkdtempSync(join(tmpdir(), 'dsh-pdir-outside-'))
    try {
      writeFileSync(join(root, 'figure.input.json'), JSON.stringify(FIGURE_INPUT))
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        allowCasePath: true,
        approvals: () => approvals,
      })
      await expect(tool.execute({
        action: 'build',
        case_id: outside,
        figure_input: 'figure.input.json',
        semantic_receipt_ref: RECEIPT_REF,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/案卷目录/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('defaults cwd when the tool is constructed without one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const inputPath = join(root, 'figure.input.json')
      writeFileSync(inputPath, JSON.stringify(FIGURE_INPUT))
      const tool = createBuildPdirFigureArtifactTool({ approvals: () => approvals })
      const prepared = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepared.ready).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports a graphviz figure as not ready when no layout renderer is wired', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      const inputPath = join(root, 'flow.input.json')
      writeFileSync(inputPath, JSON.stringify({
        figure_number: 1,
        figure_type: 'flowchart',
        numerals: { a: '1', b: '2' },
        steps: [
          { id: 'a', label: '开始', next: ['b'] },
          { id: 'b', label: '结束', next: [] },
        ],
      }))
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
      })
      const prepared = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepared.ready).toBe(false)
      expect(prepared.issues.join('\n')).toContain('Graphviz')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires a semantic receipt for build and reports evidence gaps for prepare', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const inputPath = join(root, 'figure.input.json')
      writeFileSync(inputPath, JSON.stringify(FIGURE_INPUT))
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        approvals: () => approvals,
      })
      const prepare = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: inputPath,
      }, { signal: new AbortController().signal } as never) as BuildPdirFigureArtifactToolOutput
      expect(prepare.ready).toBe(false)
      expect(prepare.missingEvidence.length).toBeGreaterThan(0)
      await expect(tool.execute({
        action: 'build',
        case_id: 'case-1',
        figure_input: inputPath,
      }, { signal: new AbortController().signal } as never)).rejects.toThrow(/semantic_receipt_ref/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects output and source paths that leave the workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-tool-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const inputPath = join(root, 'figure.input.json')
      writeFileSync(inputPath, JSON.stringify(FIGURE_INPUT))
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        approvals: () => approvals,
      })
      const base = {
        action: 'build' as const,
        case_id: 'case-1',
        figure_input: inputPath,
        semantic_receipt_ref: RECEIPT_REF,
      }
      const exec = { signal: new AbortController().signal } as never
      await expect(tool.execute({ ...base, output_dir: '../escape' }, exec))
        .rejects.toThrow(/越出工作目录/u)
      await expect(tool.execute({ ...base, specification: '../escape.md' }, exec))
        .rejects.toThrow(/越出工作目录/u)
      await expect(tool.execute({ ...base, case_style_file: '../escape.yml' }, exec))
        .rejects.toThrow(/越出工作目录/u)
      await expect(tool.execute({ ...base, filename: '../escape' }, exec))
        .rejects.toThrow(/filename/u)
      // 案号标签由共享的 lookupCaseRoot 统一为「案号」（与成文工具同一实现）。
      await expect(tool.execute({ ...base, case_id: '../escape' }, exec))
        .rejects.toThrow(/案号/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const FULL_DEPLOYMENT: FigureDeploymentCapability = {
  approvalVerifier: true,
  filingProviders: true,
  signingIssuer: true,
  signingKey: true,
  approvalService: true,
}

function capabilityInput(root: string, name: string, value: Record<string, unknown>): string {
  const path = join(root, name)
  writeFileSync(path, JSON.stringify(value))
  return path
}

function capabilityState(): never {
  return { signal: new AbortController().signal } as never
}

describe('build_pdir_figure_artifact capability preflight', () => {
  it('reports solvable, formally buildable and final deliverable levels before acting', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-capabilities-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const sectionPath = capabilityInput(root, 'section.json', FIGURE_INPUT)
      const flowPath = capabilityInput(root, 'flow.json', {
        figure_number: 1,
        figure_type: 'flowchart',
        numerals: { a: '1', b: '2' },
        steps: [
          { id: 'a', label: '开始', next: ['b'] },
          { id: 'b', label: '结束', next: [] },
        ],
      })
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, SPECIFICATION)
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        approvals: () => approvals,
        deployment: () => FULL_DEPLOYMENT,
        renderLayout: () => Promise.reject(new Error('capabilities must not render')),
      })
      const state = capabilityState()

      const section = await tool.execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: sectionPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(section).toMatchObject({
        action: 'capabilities',
        capabilities: {
          figureless: false,
          figureType: 'mechanical.section',
          solvable: { available: true, blockers: [] },
          formallyBuildable: { available: true, blockers: [] },
          finalDeliverable: { available: true, blockers: [] },
        },
      })
      const sectionText = tool.output?.render?.({}, section) as { type: string; text: string }[] | undefined
      expect(sectionText?.[0]?.text).toContain('能力预检（图型 mechanical.section）')
      expect(sectionText?.[0]?.text).toContain('- 可求解：可用')
      expect(sectionText?.[0]?.text).toContain('- 可正式构建：可用')
      expect(sectionText?.[0]?.text).toContain('- 可最终交付：可用')

      const flow = await tool.execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: flowPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(flow.capabilities.figureType).toBe('software.flow')
      expect(flow.capabilities.solvable.available).toBe(true)

      const figureless = await tool.execute({
        action: 'capabilities',
        case_id: 'case-1',
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(figureless.capabilities).toMatchObject({
        figureless: true,
        solvable: { available: true, blockers: [] },
        formallyBuildable: { available: true, blockers: [] },
        finalDeliverable: { available: true, blockers: [] },
      })
      expect(figureless.capabilities.figureType).toBeUndefined()
      const figurelessText = tool.output?.render?.({}, figureless) as { type: string; text: string }[] | undefined
      expect(figurelessText?.[0]?.text).toContain('能力预检（无图案件）')

      const prepared = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: sectionPath,
        specification: specPath,
      }, state) as BuildPdirFigureArtifactToolOutput
      expect(prepared.ready).toBe(true)
      expect(prepared.capabilities?.formallyBuildable.available).toBe(true)
      const preparedText = tool.output?.render?.({}, prepared) as { type: string; text: string }[] | undefined
      expect(preparedText?.[0]?.text).toContain('能力预检：可求解 可用；可正式构建 可用；可最终交付 可用')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('gives a concrete remedy for missing fonts, signing config, approval configuration and filing providers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-capabilities-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const sectionPath = capabilityInput(root, 'section.json', FIGURE_INPUT)
      const state = capabilityState()
      const run = async (options: {
        fontFiles?: readonly { readonly family: string; readonly sha256: string }[]
        deployment?: FigureDeploymentCapability
        renderLayout?: boolean
        figureInput?: string
      }) => {
        const deployment = options.deployment
        const tool = createBuildPdirFigureArtifactTool({
          cwd: root,
          workRoot: root,
          approvals: () => approvals,
          ...(options.fontFiles === undefined ? {} : { fontFiles: options.fontFiles }),
          ...(deployment === undefined ? {} : { deployment: () => deployment }),
          ...(options.renderLayout === true ? { renderLayout: () => Promise.resolve('{}') } : {}),
        })
        return await tool.execute({
          action: 'capabilities',
          case_id: 'case-1',
          ...(options.figureInput === undefined ? {} : { figure_input: options.figureInput }),
        }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      }

      const fonts = await run({ deployment: FULL_DEPLOYMENT, figureInput: sectionPath })
      expect(fonts.capabilities.solvable.available).toBe(true)
      expect(fonts.capabilities.formallyBuildable).toMatchObject({ available: false })
      const fontBlockers = fonts.capabilities.formallyBuildable.blockers
      expect(fontBlockers).toHaveLength(1)
      expect(fontBlockers[0]?.id).toBe('font-files')
      expect(fontBlockers[0]?.remedy).toContain('Config.figureFontFiles')
      expect(fonts.capabilities.finalDeliverable.blockers.map(blocker => blocker.id)).toContain('font-files')
      const fontsTool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
        deployment: () => FULL_DEPLOYMENT,
      })
      const fontsRendered = fontsTool.output?.render?.({}, fonts) as { type: string; text: string }[] | undefined
      expect(fontsRendered?.[0]?.text).toContain('[font-files]')
      expect(fontsRendered?.[0]?.text).toContain('补救：')

      const fontsPresent = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: FULL_DEPLOYMENT,
        figureInput: sectionPath,
      })
      expect(fontsPresent.capabilities.finalDeliverable.available).toBe(true)

      const noKey = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: { ...FULL_DEPLOYMENT, signingKey: false },
        figureInput: sectionPath,
      })
      const signingBlocks = noKey.capabilities.formallyBuildable.blockers.filter(blocker => blocker.id === 'signing-config')
      expect(signingBlocks).toHaveLength(1)
      expect(signingBlocks[0]?.reason).toContain('Config.figureApprovalKey')
      expect(signingBlocks[0]?.reason).not.toContain('Config.figureApprovalIssuer')
      expect(signingBlocks[0]?.remedy).toContain('Config.figureApprovalKey')

      const noIssuer = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: { ...FULL_DEPLOYMENT, signingIssuer: false },
        figureInput: sectionPath,
      })
      expect(noIssuer.capabilities.formallyBuildable.blockers.find(blocker => blocker.id === 'signing-config')?.reason)
        .toContain('Config.figureApprovalIssuer')

      const noSigning = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: { ...FULL_DEPLOYMENT, signingIssuer: false, signingKey: false },
        figureInput: sectionPath,
      })
      expect(noSigning.capabilities.formallyBuildable.blockers.find(blocker => blocker.id === 'signing-config')?.reason)
        .toContain('Config.figureApprovalIssuer、Config.figureApprovalKey')

      const noApprovalProvider = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: { ...FULL_DEPLOYMENT, approvalVerifier: false },
        figureInput: sectionPath,
      })
      const providerBlocker = noApprovalProvider.capabilities.formallyBuildable.blockers
        .find(blocker => blocker.id === 'approval-provider')
      expect(providerBlocker?.remedy).toContain('provideFigureCapabilities: true')

      const noApprovalService = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: { ...FULL_DEPLOYMENT, approvalService: false },
        figureInput: sectionPath,
      })
      const serviceBlocker = noApprovalService.capabilities.formallyBuildable.blockers
        .find(blocker => blocker.id === 'approval-service')
      expect(serviceBlocker?.remedy).toContain('approval 服务')

      const noFilingProviders = await run({
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: { ...FULL_DEPLOYMENT, filingProviders: false },
        figureInput: sectionPath,
      })
      expect(noFilingProviders.capabilities.formallyBuildable.available).toBe(true)
      expect(noFilingProviders.capabilities.finalDeliverable.available).toBe(false)
      expect(noFilingProviders.capabilities.finalDeliverable.blockers.map(blocker => blocker.id))
        .toContain('filing-providers')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('stops explicit unsupported solvers with remedies and does not require CAD for figureless cases', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-capabilities-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const flowPath = capabilityInput(root, 'flow.json', {
        figure_number: 1,
        figure_type: 'flowchart',
        numerals: { a: '1', b: '2' },
        steps: [{ id: 'a', label: '开始', next: [] }],
      })
      const mechanicalPath = capabilityInput(root, 'mechanical.json', {
        figure_number: 1,
        figure_type: 'mechanical.structure',
      })
      const assemblyPath = capabilityInput(root, 'assembly.json', {
        figure_number: 1,
        figure_type: 'mechanical.assembly',
      })
      const rawPath = capabilityInput(root, 'raw.json', {
        figure_number: 1,
        figure_type: 'dot.raw',
      })
      const state = capabilityState()
      const tool = (options: { renderLayout?: boolean; deployment?: FigureDeploymentCapability } = {}) => {
        const deployment = options.deployment
        return createBuildPdirFigureArtifactTool({
          cwd: root,
          workRoot: root,
          approvals: () => approvals,
          fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
          ...(deployment === undefined ? {} : { deployment: () => deployment }),
          ...(options.renderLayout === true ? { renderLayout: () => Promise.resolve('{}') } : {}),
        })
      }

      const flow = await tool().execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: flowPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(flow.capabilities.solvable.available).toBe(false)
      const flowBlockers = flow.capabilities.solvable.blockers
      expect(flowBlockers).toHaveLength(1)
      expect(flowBlockers[0]?.id).toBe('graphviz-layout')
      expect(flowBlockers[0]?.remedy).toContain('renderLayout')
      expect(flow.capabilities.formallyBuildable.available).toBe(false)
      expect(flow.capabilities.finalDeliverable.available).toBe(false)

      const mechanicalTool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: () => FULL_DEPLOYMENT,
        renderStructure: () => Promise.reject(new Error('capabilities must not render')),
        mechanicalStructureEnabled: true,
        mechanicalReady: typeId => typeId !== 'mechanical.structure',
      })
      const unready = await mechanicalTool.execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: mechanicalPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(unready.capabilities.solvable.available).toBe(false)
      expect(unready.capabilities.solvable.blockers[0]?.id).toBe('mechanical-solver')
      const ready = await createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        deployment: () => FULL_DEPLOYMENT,
        renderStructure: () => Promise.reject(new Error('capabilities must not render')),
        mechanicalStructureEnabled: true,
        mechanicalAssemblyEnabled: true,
        mechanicalReady: () => true,
      }).execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: mechanicalPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(ready.capabilities.solvable.available).toBe(true)

      for (const [path, label] of [[mechanicalPath, 'mechanical.structure'], [assemblyPath, 'mechanical.assembly']] as const) {
        const mechanical = await tool({ renderLayout: true, deployment: FULL_DEPLOYMENT }).execute({
          action: 'capabilities',
          case_id: 'case-1',
          figure_input: path,
        }, state) as BuildPdirFigureArtifactCapabilitiesOutput
        expect(mechanical.capabilities.solvable).toMatchObject({ available: false })
        const mechanicalBlocker = mechanical.capabilities.solvable.blockers[0]
        expect(mechanicalBlocker?.id).toBe('mechanical-solver')
        expect(mechanicalBlocker?.reason).toContain(label)
        expect(mechanicalBlocker?.reason).toContain('CAD')
        expect(mechanicalBlocker?.remedy).toContain('FreeCAD')
      }

      const raw = await tool({ renderLayout: true, deployment: FULL_DEPLOYMENT }).execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: rawPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      const rawBlocker = raw.capabilities.solvable.blockers[0]
      expect(rawBlocker?.id).toBe('solver')
      expect(rawBlocker?.reason).toContain('没有 PDIR 求解器')
      expect(rawBlocker?.remedy).toContain('PDIR 图型')

      const figureless = await tool({
        deployment: {
          approvalVerifier: false,
          filingProviders: false,
          signingIssuer: false,
          signingKey: false,
          approvalService: false,
        },
      }).execute({
        action: 'capabilities',
        case_id: 'case-1',
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(figureless.capabilities.figureless).toBe(true)
      expect(figureless.capabilities.solvable.available).toBe(true)
      expect(figureless.capabilities.formallyBuildable.available).toBe(true)
      expect(figureless.capabilities.finalDeliverable.available).toBe(false)
      const figurelessJson = JSON.stringify(figureless.capabilities)
      expect(figurelessJson).not.toContain('CAD')
      expect(figurelessJson).not.toContain('FreeCAD')
      expect(figurelessJson).not.toContain('font-files')
      expect(figurelessJson).not.toContain('mechanical-solver')
      expect(figureless.capabilities.finalDeliverable.blockers.map(blocker => blocker.id).sort()).toEqual([
        'approval-provider',
        'approval-service',
        'filing-providers',
        'signing-config',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not misreport a missing semantic receipt as an unconfigured service', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-capabilities-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const sectionPath = capabilityInput(root, 'section.json', FIGURE_INPUT)
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        fontFiles: [{ family: 'Helvetica', sha256: 'a'.repeat(64) }],
        approvals: () => approvals,
        deployment: () => FULL_DEPLOYMENT,
      })
      const state = capabilityState()
      const capabilities = await tool.execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: sectionPath,
      }, state) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(capabilities.capabilities.finalDeliverable.available).toBe(true)
      let error: unknown
      try {
        await tool.execute({
          action: 'build',
          case_id: 'case-1',
          figure_input: sectionPath,
        }, state)
      } catch (caught) {
        error = caught
      }
      expect(error).toMatchObject({ code: 'invalid_tool_input' })
      expect(error instanceof Error ? error.message : '').toContain('semantic_receipt_ref')
      expect(error instanceof Error ? error.message : '').not.toContain('patentFigureCapabilities')
      await expect(tool.execute({
        action: 'prepare',
        case_id: 'case-1',
      }, state)).rejects.toThrow(/figure_input/u)
      await expect(tool.execute({
        action: 'build',
        case_id: 'case-1',
      }, state)).rejects.toThrow(/figure_input/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports default deployment gaps when no deployment facts are supplied', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pdir-capabilities-'))
    try {
      mkdirSync(join(root, 'case-1'), { recursive: true })
      const sectionPath = capabilityInput(root, 'section.json', FIGURE_INPUT)
      const specPath = join(root, 'spec.md')
      writeFileSync(specPath, SPECIFICATION)
      const tool = createBuildPdirFigureArtifactTool({
        cwd: root,
        workRoot: root,
        approvals: () => approvals,
      })
      const capabilities = await tool.execute({
        action: 'capabilities',
        case_id: 'case-1',
        figure_input: sectionPath,
      }, capabilityState()) as BuildPdirFigureArtifactCapabilitiesOutput
      expect(capabilities.capabilities.formallyBuildable.available).toBe(false)
      expect(capabilities.capabilities.formallyBuildable.blockers.map(blocker => blocker.id)).toEqual([
        'font-files',
        'signing-config',
        'approval-service',
      ])
      expect(capabilities.capabilities.finalDeliverable.blockers.map(blocker => blocker.id))
        .toContain('filing-providers')
      const prepared = await tool.execute({
        action: 'prepare',
        case_id: 'case-1',
        figure_input: sectionPath,
        specification: specPath,
      }, capabilityState()) as BuildPdirFigureArtifactToolOutput
      const preparedText = tool.output?.render?.({}, prepared) as { type: string; text: string }[] | undefined
      expect(preparedText?.[0]?.text).toContain('可正式构建 不可用（')

      const { figureType: _ignored, ...withoutType } = capabilities.capabilities
      expect(renderFigureCapabilityReport({ ...withoutType, figureless: false })[0]).toContain('图型 未知')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
