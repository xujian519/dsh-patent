/**
 * `add_patent_figure_references` tool: 为既有 SVG 附图追加参考标号。
 *
 * 处理用户自己渲染/已有的流程图或框图（Graphviz 或同结构 SVG），按
 * label 文本匹配在 `<tspan>`/`<text>` 末尾追加 ` (numeral)`。用于
 * generate_patent_figure 之外的自有图或旧图补标号；标号体系与主工具
 * 一致（每图 100 系列，跨图同件同号）。移植自 Claude-Patent-Creator
 * 的 add_reference_numbers（MIT）。
 * @module @deepseek-ai/dsh-patent-tools/tool/add-patent-figure-references
 */

import { lstat, open, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { errorMessage, isENOENT } from '@deepseek-ai/dsh-value'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import { SvgAnnotateError, annotateSvg } from '../figure/svg-annotate.ts'
import { annotateSvgWithLeaderLines } from '../figure/leader-line.ts'
import { figureWordingWarnings } from '../figure/wording-rules.ts'
import type { FigureNumeralItem, NumeralMergeConflict } from '../figure/numeral-store.ts'
import type { LeaderGeometry } from '../figure/leader-line.ts'
import { resolveOfficeLeaderStyle, StyleError } from '../figure/style.ts'
import { styleErrorToolError } from '../figure/style-io.ts'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type { DrawingStyle } from '../figure/drawing-style.ts'
import type { TargetOffice } from '../figure/office-profile.ts'
import { registerFigureNumerals } from './figure-output.ts'
import { SVG_PATH_PARAM, SVG_PATH_RESULT_FIELDS, readSvgInput } from './internal/svg-input.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import type { SvgAnnotateReference } from '../figure/svg-annotate.ts'
import { WARNINGS_SCHEMA, warningSection } from './internal/tool-output.ts'

/** 依赖注入。cwd 为路径基准，默认 process.cwd()。 */
export type AddPatentFigureReferencesDeps = {
  /** 工作目录（缺省 process.cwd()）。 */
  cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  resolveCwd?: ToolCwdResolver
  /** 部署工作区根；给出时输入与输出都必须留在其中（缺省以 cwd 为根）。 */
  workspaceRoot?: string
  /** 可选读取作用域标号表（`figure_family` 即作用域），用于补全调用方未给出的标号。 */
  loadNumerals?: (scope: string) => Promise<FigureNumeralItem[]>
  /** 可选合并写入作用域标号表；登记调用方本次显式给出的标号。 */
  upsertNumerals?: (scope: string, items: readonly FigureNumeralItem[]) => Promise<NumeralMergeConflict[]>
  /** 引线标号净距（毫米，Config.figureLeaderClearanceMm）。 */
  leaderClearanceMm?: number
  /** 引线非部件端到标号文字框边的源图净距（毫米，Config.figureLeaderLabelGapMm）；缺省沿用字号比例。 */
  leaderLabelGapMm?: number
  /** 引线放置冲突时的外推步长（毫米，Config.figureLeaderPushStepMm）。 */
  leaderPushStepMm?: number
  /** 引线外推距离上限（毫米，Config.figureLeaderPushLimitMm）。 */
  leaderPushLimitMm?: number
  /** 引线候选尝试顺序（Config.figureLeaderGeometry）；缺省斜向优先。 */
  leaderGeometry?: LeaderGeometry
  /** 平台字体解析（含 CJK 时选平台字体），默认 Helvetica；用于引线标号的 `font-family`。 */
  resolveFont?: (labels: readonly string[]) => string
  /** 目标法域（Config.figureTargetOffice）；缺省 `cnipa`。 */
  targetOffice?: TargetOffice
  /** 所级引线策略解析；缺省用内置基线。 */
  resolveLeaderStyle?: (office: TargetOffice) => Promise<DrawingStyle['leader']>
}

/** 输入：SVG 路径 + 参考标号表。 */
export type AddPatentFigureReferencesInput = {
  /** SVG 图片路径（工作区相对或绝对路径）。 */
  svg_path: string
  /** 参考标号（label 匹配图内文本；未命中项进 warnings）。 */
  references: SvgAnnotateReference[]
  /** 输出文件名（不含扩展名，仅单个文件名、不含目录，默认 <原名>_annotated）。 */
  output_filename?: string
  /** true 时改用引线模式：标号置于组件外侧并以引线相连；默认 false 内嵌「 (标号)」。 */
  leader_lines?: boolean
  /** 标号作用域（与 generate_patent_figure 的 figure_family 同义）：给出时用标号表补全 references，并登记本次给出的标号。 */
  figure_family?: string
}

/** 输出：标注后路径 + 未命中警告。 */
export type AddPatentFigureReferencesOutput = {
  /** 标注后的 SVG 路径（工作区相对）。 */
  path: string
  /** 标注后的 SVG 绝对路径（与输入同目录，且留在工作区根内）。 */
  absolutePath: string
  /** 请求的参考数（含未命中项）。 */
  numReferences: number
  /** 实际落到图上的参考数（至少命中一个文本元素）。 */
  annotatedReferences: number
  /** 未命中任何文本元素的参考 label（原文顺序）。 */
  warnings: string[]
}

const DESCRIPTION = [
  '为已有 SVG 附图追加专利参考标号：按组件文本匹配标注，默认输出 <原名>_annotated.svg（不改动原图，也不覆盖已存在的输出文件）。默认在匹配文本末尾内嵌「 (标号)」；leader_lines=true 时改用引线模式，标号置于组件外侧并以引线相连（仅 Graphviz/同构节点组 SVG 支持）。用户提供了自绘流程图/框图或已渲染 SVG，需要补标记、与说明书标号对齐时使用。',
  '',
  '匹配规则：子串匹配（大小写不敏感）；每个文本元素至多命中一个参考；同名组件出现在多个位置时全部同号标注；未命中的参考列为警告返回。',
  '',
  '标号形式：非阿拉伯数字标号（如 S101）按《专利审查指南》第一部分第一章 4.3「附图标记应当使用阿拉伯数字编号」返回警告（照常标注）。',
  '',
  '引线模式：标号置于组件轮廓外侧，引线避开图内已绘的边线与箭头，并在越出画布时扩展画布使之完整可见；无可放置位置或缺轮廓时退化为内嵌标号并警告。',
  '',
  '标号作用域：给出 figure_family 时，用该作用域已有的附图标记表补全 references 未列出的部件（调用方给出的标签优先），并把本次给出的标号登记进表；不给出时行为不变——纯回填，不读写标号表。',
  '',
  '不覆盖既有输出：输出文件已存在（含符号链接或悬空链接）时以 file_conflict 拒绝，不改动既有文件；需要对同一输入再次标注时换一个 output_filename。',
].join('\n')

/**
 * Build the `add_patent_figure_references` tool.
 * @param deps - optional cwd.
 * @returns a registry-ready tool definition.
 */
export function createAddPatentFigureReferencesTool(deps: AddPatentFigureReferencesDeps = {}): ToolDefinition {
  return defineTool({
    name: 'add_patent_figure_references',
    description: DESCRIPTION,
    parameters: {
      svg_path: SVG_PATH_PARAM,
      references: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', required: true, description: '图内组件文本（子串匹配）' },
            numeral: { type: 'string', required: true, description: '参考标号（如 20、101）' },
          },
        },
        description: '参考标号表',
      },
      output_filename: { type: 'string', description: '输出文件名（不含扩展名，默认 <原名>_annotated；目标已存在时拒绝覆盖）' },
      leader_lines: { type: 'boolean', description: 'true 时改用引线模式（标号置于组件外侧并以引线相连）；默认 false 内嵌「 (标号)」' },
      figure_family: {
        type: 'string',
        description: '标号作用域（与 generate_patent_figure 的 figure_family 同义）：给出时用附图标记表补全 references 未列出的部件，并把本次给出的标号登记进表',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...SVG_PATH_RESULT_FIELDS,
          numReferences: { type: 'integer', required: true },
          annotatedReferences: { type: 'integer', required: true },
          warnings: WARNINGS_SCHEMA,
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: [
            `已生成标注 SVG：${value.path}`,
            `绝对路径：${value.absolutePath}`,
            `参考标号：请求 ${value.numReferences}，已落图 ${value.annotatedReferences}`,
            ...warningSection(value.warnings, '未命中'),
          ].join('\n'),
        },
      ],
    },
    async execute(args, exec) {
      const cwd = await callCwd(deps, exec)
      const root = deps.workspaceRoot === undefined ? cwd : resolve(cwd, deps.workspaceRoot)
      const confinedPath = resolveConfinedPath(args.svg_path, root, 'svg_path', message => new PatentToolError(
        'invalid_tool_input',
        message,
        { tool: 'add_patent_figure_references' },
      ))
      const { absolutePath: absPath, svg } = await readSvgInput(confinedPath, cwd, 'add_patent_figure_references')
      const tableWarnings: string[] = []
      const references = await resolveReferences(args, deps, tableWarnings)
      let result: { svg: string; warnings: string[]; matchedReferences: number }
      try {
        if (args.leader_lines === true) {
          // 只有引线模式需要体例；内嵌模式不读部署体例，也不因体例损坏而失败。
          const office = deps.targetOffice ?? 'cnipa'
          const leaderStyle = deps.resolveLeaderStyle === undefined
            ? resolveOfficeLeaderStyle({ office })
            : await deps.resolveLeaderStyle(office)
          result = annotateSvgWithLeaderLines(svg, references, {
            ...(deps.leaderClearanceMm === undefined ? {} : { clearanceMm: deps.leaderClearanceMm }),
            ...(deps.leaderLabelGapMm === undefined ? {} : { labelGapMm: deps.leaderLabelGapMm }),
            ...(deps.leaderPushStepMm === undefined ? {} : { pushStepMm: deps.leaderPushStepMm }),
            ...(deps.leaderPushLimitMm === undefined ? {} : { pushLimitMm: deps.leaderPushLimitMm }),
            ...(deps.leaderGeometry === undefined ? {} : { geometry: deps.leaderGeometry }),
            bend: leaderStyle.bend,
            baseline: leaderStyle.baseline,
            fontFamily: (deps.resolveFont ?? ((): string => 'Helvetica'))(references.map(reference => reference.label)),
          })
        } else {
          result = annotateSvg(svg, references)
        }
      } catch (error) {
        if (error instanceof StyleError) throw styleErrorToolError(error, 'add_patent_figure_references')
        if (error instanceof SvgAnnotateError) {
          throw new PatentToolError('invalid_tool_input', `SVG 标注被拒：${error.message}`, { tool: 'add_patent_figure_references' })
        }
        throw error
      }
      const dir = resolve(absPath, '..')
      const base = args.output_filename ?? `${baseName(absPath)}_annotated`
      const outPath = resolveOutputPath(dir, base)
      if (resolve(outPath) === resolve(absPath)) {
        throw new PatentToolError('file_conflict', `输出路径与输入 SVG 相同，拒绝覆盖原图：${base}.svg`, { tool: TOOL_NAME })
      }
      await assertNewOutputPath(outPath, root, `${base}.svg`)
      await writeNewSvg(outPath, result.svg, `${base}.svg`)
      // 图面用语检查：标号由调用方给出，非阿拉伯数字标号违反指南 4.3。
      const warnings = [
        ...result.warnings,
        ...figureWordingWarnings([], references.map(reference => reference.numeral)),
        ...tableWarnings,
      ]
      // 只登记调用方显式给出的标号：表内既有项不是本次新增的事实。
      await registerFigureNumerals(deps.upsertNumerals, args.figure_family, {
        numeralMap: args.references.map(reference => ({
          componentId: reference.label,
          label: reference.label,
          numeral: reference.numeral,
        })),
        warnings,
      })
      return {
        path: relative(cwd, outPath),
        absolutePath: outPath,
        numReferences: args.references.length,
        annotatedReferences: result.matchedReferences,
        warnings,
      }
    },
  })
}

/**
 * 合并调用方给出的标号与标号表中尚未列出的部件。
 *
 * 表只读：调用方给出的标签优先，表里同标签的项被忽略；读取失败时退回调用方的
 * 清单并记警告，而不是退化成「没有标号」。
 * @param args - 工具输入。
 * @param deps - 工具依赖。
 * @param warnings - 表读取失败的警告去处。
 * @returns 用于标注的标号清单。
 */
async function resolveReferences(
  args: AddPatentFigureReferencesInput,
  deps: AddPatentFigureReferencesDeps,
  warnings: string[],
): Promise<SvgAnnotateReference[]> {
  if (args.figure_family === undefined || deps.loadNumerals === undefined) return [...args.references]
  let table: FigureNumeralItem[]
  try {
    table = await deps.loadNumerals(args.figure_family)
  } catch (error) {
    warnings.push(`读取附图标记表失败：${error instanceof Error ? error.message : String(error)}；本次只用调用方给出的标号`)
    return [...args.references]
  }
  const given = new Set(args.references.map(reference => reference.label))
  const appended = table
    .filter(item => item.label.trim() !== '' && !given.has(item.label))
    .map(item => ({ label: item.label, numeral: item.numeral }))
  return [...args.references, ...appended]
}

/** 输出文件名（不含扩展名，默认 `<原名>_annotated`）。 */
function baseName(path: string): string {
  const name = basename(path)
  return name.endsWith('.svg') ? name.slice(0, -4) : name
}

const TOOL_NAME = 'add_patent_figure_references'

/**
 * 确认输出路径指向工作区内尚不存在的新文件。
 *
 * 已有目标（普通文件、符号链接或悬空链接）一律拒绝，避免覆盖原图或沿既有链接写出工作区；
 * 目标不存在时再核对父目录的真实位置仍在根内。
 * @param outPath - 解析后的输出文件绝对路径。
 * @param root - 工作区根目录。
 * @param fileName - 用于报错和结果展示的输出文件名。
 * @throws PatentToolError 目标已存在（`file_conflict`）、父目录越界（`path_not_allowed`）或无法检查时。
 */
async function assertNewOutputPath(outPath: string, root: string, fileName: string): Promise<void> {
  try {
    await lstat(outPath)
  } catch (error) {
    if (isENOENT(error)) {
      /* v8 ignore start -- outPath 已由 resolveOutputPath 限定在输入目录内，输入目录在进入本函数前也通过了根校验；此回调只防并发替换父目录为越界链接。 */
      resolveConfinedPath(outPath, root, '输出文件', message => new PatentToolError(
        'path_not_allowed',
        message,
        { tool: TOOL_NAME },
      ))
      /* v8 ignore stop */
      return
    }
    throw new PatentToolError('tool_execution_failed', `无法检查输出路径：${fileName}（${errorMessage(error)}）`, { tool: TOOL_NAME })
  }
  throw new PatentToolError('file_conflict', `输出文件已存在，拒绝覆盖：${fileName}`, { tool: TOOL_NAME })
}

/**
 * 以独占新建方式写入输出 SVG，避免并发创建同一目标时互相覆盖。
 * @param outPath - 尚不存在的输出文件绝对路径。
 * @param svg - 已完成标注的 SVG 文本。
 * @param fileName - 用于报错的输出文件名。
 * @throws PatentToolError 并发创建导致目标已存在（`file_conflict`）或写入失败时。
 */
async function writeNewSvg(outPath: string, svg: string, fileName: string): Promise<void> {
  let handle: FileHandle
  try {
    handle = await open(outPath, 'wx')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new PatentToolError('file_conflict', `输出文件已存在，拒绝覆盖：${fileName}`, { tool: TOOL_NAME })
    }
    throw new PatentToolError('tool_execution_failed', `无法创建输出文件：${fileName}（${errorMessage(error)}）`, { tool: TOOL_NAME })
  }
  try {
    await handle.writeFile(svg, 'utf8')
    await handle.close()
  } catch (error) {
    await cleanupFailedNewFile(handle, outPath)
    throw new PatentToolError('tool_execution_failed', `无法写入标注 SVG：${fileName}（${errorMessage(error)}）`, { tool: TOOL_NAME })
  }
}

/**
 * 写入失败后关闭句柄并移除本次独占创建的部分输出。
 * @param handle - 本次新建文件的句柄。
 * @param outPath - 本次新建的文件路径。
 */
async function cleanupFailedNewFile(handle: FileHandle, outPath: string): Promise<void> {
  try {
    await handle.close()
  } catch (_closeFailed) {
    // 关闭失败不改变写入失败的结论，仍继续清理部分文件。
  }
  try {
    await unlink(outPath)
  } catch (_unlinkFailed) {
    // 清理失败不掩盖原始写入错误，且该文件由独占新建产生，不会覆盖既有内容。
  }
}

/**
 * 解析输出路径：`output_filename` 是模型输入，必须解析为图目录内的单个文件。
 * 名称检查挡分隔符与 `.`/`..`；包含性检查是最终不变量，同时覆盖 Windows 盘符
 * 相对名（`C:evil`）这类平台特有的名称语义。
 * 不用 {@link sanitizeDotFilename} 净化：它会替换 `[^\w\-]`，把中文附图名静默改名。
 * @param dir - 输入 SVG 所在目录（绝对路径）。
 * @param base - 输出文件名（不含扩展名）。
 * @returns 输出 SVG 的绝对路径。
 * @throws PatentToolError 名称为空、为 `.`/`..`、含路径分隔符或 NUL，或解析结果越出 dir。
 */
function resolveOutputPath(dir: string, base: string): string {
  const notASingleName = base.trim() === '' || base === '.' || base === '..'
    || base.includes('/') || base.includes('\\') || base.includes('\0')
  if (notASingleName) {
    throw new PatentToolError('invalid_tool_input', `output_filename 必须是单个文件名（不含目录）：${base}`, { tool: 'add_patent_figure_references' })
  }
  const outPath = resolve(dir, `${base}.svg`)
  const rel = relative(dir, outPath)
  /* v8 ignore start -- the name checks above reject separators, dots and NUL, so the resolved file stays inside dir */
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new PatentToolError('invalid_tool_input', `output_filename 越出图目录：${base}`, { tool: 'add_patent_figure_references' })
  }
  /* v8 ignore stop */
  return outPath
}
