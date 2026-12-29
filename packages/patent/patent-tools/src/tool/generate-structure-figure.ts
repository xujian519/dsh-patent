/**
 * `generate_structure_figure` tool: 用本机 FreeCAD 把 3D 模型投影为结构线稿附图。
 *
 * 与 `generate_patent_figure`（Graphviz 示意图）平行的独立工具：输入
 * STEP/IGES/BREP 模型（或其目录批量），经 freecad-renderer 子进程调用
 * FreeCAD TechDraw 投影出多视图黑白线稿 SVG（无边框/标题栏/图号，件号以引线
 * 锚定到真实顶点投影），返回标号映射表与「图N是…的结构示意图」附图说明，并按
 * persist_index 写入既有附图索引（figureIndexStore，figureType='structure'），
 * 使生成图可被 search_patent_figure 检索、被 analyze_patent_figure 回读核验。
 *
 * CAD 隔离、默认关闭、fail-loud：结构线稿依赖本机 FreeCAD，默认
 * `Config.structureFigureEnabled=false`，未开启或 freecadcmd 缺失均返回
 * setup_required 与配置/安装引导，绝不静默降级为示意图。风格依据《专利审查
 * 指南》第一部分第一章 4.3：黑色墨水线条、阿拉伯数字标记、图号不落在几何片段内
 * （片段本身不含图号；附图总数在两幅以上时由 target_office 落版阶段把「图N」写在
 * 图形正下方，符合该条「该编号应当标注在相应附图的正下方」）。
 * @module @deepseek-ai/dsh-patent-tools/tool/generate-structure-figure
 */


import { join, resolve } from 'node:path'
import { defineTool, validateJsonSchemaValue, valueSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import { FIGURE_TYPE_NAMES } from './analyze-patent-figure.ts'
import type { FigureAnalysisResult, FigureComponent } from './analyze-patent-figure.ts'
import { clearanceMmForDrawingType } from '../figure/render-check.ts'
import { gateRenderedSvg, recordCheckedSvg } from '../figure/render-check-gate.ts'
import { figureWordingWarnings } from '../figure/wording-rules.ts'
import { STRUCTURE_VIEWS } from '../figure/freecad-structure-script.ts'
import { STRUCTURE_LINE_WIDTH_SERIES } from '../figure/structure-svg-postprocess.ts'
import { TARGET_OFFICES } from '../figure/office-profile.ts'
import { attachSiblingDxf } from './figure-delivery.ts'
import { findMatterRoot } from './internal/matter-root.ts'
import {
  STRUCTURE_REUSE_WARNING,
  hashModelFile,
  nonEmptyFile,
  readJsonRecord,
  readReuseText,
  readStringArray,
  removeReuseFile,
  renderKeyPath,
  renderReuseKey,
  reusableProduct,
  writeRenderKey,
  writeReuseText,
} from '../figure/render-reuse.ts'
import { upsertFigureIndex } from './figure-output.ts'
import { warningSection } from './internal/tool-output.ts'
import { STRUCTURE_FIGURE_MODEL_USED, STRUCTURE_FIGURE_OUTPUT_SCHEMA } from './structure-types.ts'
export { STRUCTURE_FIGURE_MODEL_USED } from './structure-types.ts'
export type {
  GenerateStructureFigureDeps,
  GenerateStructureFigureInput,
  GenerateStructureFigureOutput,
  StructureCalloutInput,
  StructureCenterlineInput,
  StructureFigureView,
  StructureManifest,
  StructureManifestAnchor,
  StructureManifestView,
} from './structure-types.ts'
import type { GenerateStructureFigureDeps, GenerateStructureFigureOutput, StructureFigureView, StructureManifest, StructureManifestCylinder } from './structure-types.ts'
import {
  applyStructureLayout,
  applyViewCenterlines,
  applyViewLineStyles,
  describeStructureFigures,
  outlineStructureViews,
  renderStructureFigures,
  resolveStructureRun,
  structureAssembly,
  structureComponents,
  structureNumeralMap,
} from './structure-render.ts'
import { callCwd } from './internal/cwd.ts'
import {
  immutableCadRefFromString,
  loadLegacyVerifiedCadSource,
  resolveCadSourceCaseDir,
} from '../figure/pdir/cad-source-binding.ts'

const STRUCTURE_FIGURE_OUTPUT_JSON_SCHEMA = valueSchemaSpecToJsonSchema(STRUCTURE_FIGURE_OUTPUT_SCHEMA)

const CALLOUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    numeral: { type: 'string', required: true, description: '参考标号（阿拉伯数字字符串）' },
    point3d: {
      type: 'array',
      description: '锚定的模型 3D 坐标 [x,y,z]（毫米，与模型单位一致）；省略时脚本在该零件的真实顶点里自动选一个（投影后离零件轮廓中心最远者）',
      items: { type: 'number' },
    },
    label: { type: 'string', description: '可选部件名称（写入标号表/manifest，不进图面像素）' },
    model: { type: 'integer', description: '该件号所属零件在输入模型列表中的下标（0 起）；给定时核对锚点确实落在该零件上（偏离超过 0.5 毫米即报错）。装配体（model_paths）下必填' },
  },
} as const

const DETAIL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    base: { type: 'string', required: true, enum: STRUCTURE_VIEWS, description: '窗口所在的基视图，必须是本次 views 里的视图' },
    center: {
      type: 'array',
      required: true,
      description: '窗口圆心的模型 3D 坐标 [x,y,z]（毫米，与模型单位一致）',
      items: { type: 'number' },
    },
    radius_mm: { type: 'number', required: true, description: '窗口半径（模型毫米），必须为正' },
    scale: { type: 'number', description: '放大倍数（正数），缺省 2' },
    reference: { type: 'string', description: '窗口标号（如「Ⅰ」），缺省该细节的序号' },
  },
} as const

const CENTERLINE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    view: { type: 'string', required: true, enum: STRUCTURE_VIEWS, description: '视图名，必须是本次 views 之一' },
    from: {
      type: 'array',
      required: true,
      description: '起点 [x,y]（毫米，视图 SVG 自身坐标，与结果里 manifest 的 bbox 同帧）',
      items: { type: 'number' },
    },
    to: {
      type: 'array',
      required: true,
      description: '终点 [x,y]（毫米，与 from 同帧）；与 from 重合会被拒绝',
      items: { type: 'number' },
    },
  },
} as const

const DESCRIPTION = [
  '从 3D 模型生成专利结构线稿附图：用本机 FreeCAD（TechDraw）把 STEP/IGES/BREP 投影为多视图黑白线稿 SVG（等轴测/三视图等），件号以引线锚定到真实顶点投影。未配置 figureOutputDir 时输出到案卷目录的 04-撰写/；显式 figureOutputDir 按其路径写出。返回标号映射表与「图N是…的结构示意图」附图说明。需要机械结构真实投影（而非示意框图）时使用。',
  '',
  '默认关闭：结构线稿依赖本机 FreeCAD，需先设 Config.structureFigureEnabled=true；未开启或未安装 freecadcmd 时返回 setup_required 与配置/安装引导。',
  '',
  '可选 cad_source_ref 为不可变 cad_source_bundle@<sha256>。给出时只投影 CAS 中已核验的导出模型字节，输出 sourceIntegrity=verified 与 evidenceLevel；它是非正式预览通路，不应用正式构建的来源门禁，也不返回整图 passed。未传时 sourceIntegrity=not_assessed。',
  '',
  'jpg/png 不是模型，读图用 analyze_patent_figure。用户确认后的零件名才写成 callouts；未确认的分析标号不是件号。生成后用 verify_patent_figure 复核 SVG。',
  '',
  '视图：views 缺省 iso/front/top/right，可选 iso/front/rear/top/bottom/left/right；scale 为 TechDraw 投影比例；show_hidden 开启时绘制隐藏线（细实线，FreeCAD 1.1.3 实测隐藏线 0.35 毫米、可见线 0.7 毫米，输出不含 stroke-dasharray，不是虚线）。',
  '',
  '线宽与线型：line_width_mm 取 GB/T 4457.4 线宽系列之一改写可见线线宽，hidden_line_style="dashed" 把隐藏线画成虚线；缺省两者都不改写，输出与 FreeCAD 原始投影一致（hidden_line_style 省略时取部署配置 figureHiddenLineStyle，未配置则为 solid）。',
  '',
  '中心线：centerlines 传 [{view, from:[x,y], to:[x,y]}]，按视图 SVG 自身坐标（毫米，原点在该视图画面左下角，与结果里 assembly.viewBounds 的投影占位同帧；不是 manifest 的模型 bbox）画细点划线，如轴类件的轴线；坐标可用首次生成返回的 assembly.viewBounds 定位。中心线在轮廓之上绘制，并随落版一起缩放。',
  '',
  '自动中心线：默认开启（取部署配置 structureFigureAutoCenterlines，缺省 true；单次传 auto_centerlines:false 可关闭）。对每个普通视图中实际可见的圆柱特征（通孔、盲孔、轴）自动生成细点划线中心线，不输出任何文字标注；iso、分解图与局部放大视图不画自动线。识别到的圆柱数据始终写入 manifest 并在结果摘要中按物理特征去重报告；关闭画线后仍返回识别数据与摘要。',
  '',
  '件号锚定：callouts 传 [{numeral, point3d:[x,y,z], label?, model?}]，把参考标号绑定到模型 3D 坐标，脚本投影到每个视图的真实 2D 位置并以引线标注；标号应为阿拉伯数字，非数字标号与部件名会触发图面用语告警。省略 point3d 时由脚本自动选点——在该零件的真实顶点里取投影后离零件轮廓中心最远的一个，标号因此落在实体外侧；此时须给出 model（单模型可省，默认零件 0），同一零件上的多个自动件号会轮流选不同顶点。',
  '',
  '装配体：model_paths 传至少两个模型文件时，所有零件投影到同一张图（TechDraw 一次投影处理零件之间的遮挡），callouts[].model 指明该件号属于第几个零件（0 起，对应 model_paths 的顺序），脚本按该零件的真实几何核对锚点确实落在它上面，偏离超过 0.5 毫米即报错；装配体下每个件号都必须写明归属，以免标号指错零件。传入 model_paths 的调用按装配图（mechanical.assembly）取体例，单模型或目录批量按结构线稿（mechanical.structure）取体例。',
  '',
  '几何事实：结果附带 assembly——每零件在 model_paths 中的下标与路径、3D 包围盒 [x,y,z,xLength,yLength,zLength] 与体积，以及各视图下该零件的投影占位 [x,y,width,height]（画布帧，与该视图件号落点同帧；该朝向看不见的零件为 null）。用它判断「哪个零件叫什么、该标几号」，并按占位避开标号压到别的零件。目录批量（一个 model_path 出多图）不给出 assembly：摘要只描述其中一张，会给错印象。',
  '',
  '分解图：exploded=true 时沿装配轴（各零件包围盒中心的第一主成分方向）把零件拉开成一维串，每个零件单独投影——零件之间互不遮挡，装配顺序一目了然；这是总装图「全部零件一次消隐」之外的另一条路径。需要 model_paths 传至少两个零件。位置按各零件自身沿轴尺寸加「中位尺寸 × 1.2」的间隙逐段累加。视线与装配轴近乎平行时主轴在投影面上退化成点、零件排不开，工具报错而不是画一张叠在一起的图；此时换一个垂直于轴的视图（轴为 z 时用 front/top）。',
  '',
  '局部放大：details 传 [{base, center:[x,y,z], radius_mm, scale?, reference?}]，把 base 视图上以模型坐标 center 为圆心、radius_mm 为半径的圆形区域按 scale（缺省 2）放大成一张独立视图（fig{N}_detail{M}.svg），并在 base 视图上画出该窗口的圆与标号。窗口按模型坐标给出，故与视图朝向、投影比例无关；base 必须是本次 views 里的视图，放大视图随 paths/manifest 一并返回（manifest 里该视图带 kind="detail" 与 base/center3d/radiusMm/scale/reference）。',
  '',
  '批量：model_path 传目录时，对目录内每个受支持模型各出一图，图号自 figure_number 起递增；批量模式不支持 callouts、details 与 centerlines（件号锚点、放大窗口是模型专属坐标，中心线是视图坐标，套到目录内每张图都会落错位置），多个零件要合成一张图时改用 model_paths。',
  '',
  '产物为纯几何片段，不含模板边框、标题栏与图号，符合《专利审查指南》第一部分第一章 4.3 对线条与版面的要求；给定 target_office 或取部署默认 figureTargetOffice 时按该法域的 A4 幅面与页边距落版，并在图形正下方落图号（中国单幅也编号；PCT/USPTO 两幅以上才编号）。传 target_office: none 退出落版。页码由成文文档承载，附图图片不画页码；sheet_number 系列参数已弃用，传值不生效并给出 warning，2027-01-01 之后删除。落版页另写 `data-dsh-caption` 转路径追踪声明；成文门禁仍核对可见图号、绑定与最终图面复核；fit_to_page=false 不写这枚证据。',
].join('\n')

/**
 * Build the `generate_structure_figure` tool over the injected FreeCAD renderer.
 * @param deps - renderer + gate/outputDir/index/cwd/scale/views defaults.
 * @returns a registry-ready tool definition.
 */
export function createGenerateStructureFigureTool(deps: GenerateStructureFigureDeps): ToolDefinition {
  return defineTool({
    name: 'generate_structure_figure',
    description: DESCRIPTION,
    parameters: {
      model_path: { type: 'string', description: '模型文件路径（STEP/IGES/BREP），或其目录（批量：目录内每个受支持模型各出一图）；与 model_paths 二选一' },
      model_paths: { type: 'array', items: { type: 'string' }, description: '装配体：至少两个模型文件一起投影成一张图（每个文件一个零件）；与 model_path 二选一' },
      cad_source_ref: { type: 'string', description: '可选不可变 CAD 来源清单引用 cad_source_bundle@<64 位 sha256>；给出时只投影 CAS 中已核验的导出模型' },
      cad_source_sha256: { type: 'string', description: '可选来源清单完整 SHA-256；给出时必须与 cad_source_ref 尾摘要一致' },
      views: { type: 'array', items: { type: 'string', enum: STRUCTURE_VIEWS }, description: '请求视图，缺省 iso/front/top/right' },
      exploded: { type: 'boolean', description: '分解图：沿装配轴把零件拉开成一维串后逐件投影（零件之间互不遮挡），需要 model_paths 传至少两个零件；视线与装配轴近乎平行时会报错' },
      scale: { type: 'number', description: 'TechDraw 投影比例（正数）；缺省取部署配置或 1' },
      show_hidden: { type: 'boolean', description: '绘制隐藏线（细实线，实测 0.35 毫米；不是虚线），默认 false' },
      line_width_mm: { type: 'number', enum: STRUCTURE_LINE_WIDTH_SERIES, description: '可见线线宽（毫米），须取 GB/T 4457.4 线宽系列之一；缺省保持 FreeCAD 输出的 0.7 毫米档' },
      hidden_line_style: { type: 'string', enum: ['solid', 'dashed'], description: '隐藏线线型，默认取部署配置 figureHiddenLineStyle，未配置时 solid（FreeCAD 原始细实线）；dashed 时按线宽加 stroke-dasharray 画成虚线' },
      auto_centerlines: { type: 'boolean', description: '是否自动为视图中可见的圆柱特征画细点划线中心线；缺省取部署配置 structureFigureAutoCenterlines（默认 true），传 false 关闭；识别数据仍会返回' },
      centerlines: { type: 'array', items: CENTERLINE_SCHEMA, description: '视图中心线 [{view, from:[x,y], to:[x,y]}]：按视图 SVG 自身坐标（毫米）画细点划线；view 必须是本次 views 之一，from/to 不得重合；目录批量不支持' },
      callouts: { type: 'array', items: CALLOUT_SCHEMA, description: '件号锚定 [{numeral, point3d:[x,y,z], label?, model?}]；model 为所属零件下标，装配体下必填；目录批量不支持' },
      details: { type: 'array', items: DETAIL_SCHEMA, description: '局部放大视图 [{base, center:[x,y,z], radius_mm, scale?, reference?}]：把 base 视图上以模型坐标 center 为圆心、radius_mm 为半径的区域放大成独立视图；目录批量不支持' },
      case_id: {
        type: 'string',
        description: '案号。未设置 figureOutputDir 时与 workbenchCaseRoot 一起选定案卷目录，附图写入该目录的 04-撰写/。',
      },
      figure_number: { type: 'integer', description: '图号（正整数），默认 1（批量时作为起始图号）' },
      invention_name: { type: 'string', description: '发明名称（附图说明模板句）' },
      target_office: { type: 'string', enum: [...TARGET_OFFICES, 'none'], description: '目标法域：给定或取部署默认 figureTargetOffice 时，把每个视图 SVG 落版到该法域的 A4 幅面与页边距，并返回落版尺寸（仅 SVG 产物生效）；none 退出落版' },
      figure_count: { type: 'integer', description: '本案附图总数（缺省取图号）：中国单幅也编号，PCT/USPTO 两幅以上才编号' },
      sheet_index: { type: 'integer', description: '已弃用：页码由文档层承载，传值不生效；2027-01-01 之后删除' },
      sheet_total: { type: 'integer', description: '已弃用：页码由文档层承载，传值不生效；2027-01-01 之后删除' },
      sheet_number: { type: 'boolean', description: '已弃用：页码由文档层承载，传值不生效；2027-01-01 之后删除' },
      caption: { type: 'string', description: '图号文字（如「图1」）；缺省不落图号——多视图如何编号由调用方按整案附图顺序决定' },
      fit_to_page: { type: 'boolean', description: '默认 true：落版到目标法域幅面；false 时只核算尺寸' },
      rotate_deg: { type: 'integer', enum: [0, 90, 180, 270], description: '落版时把每个视图绕绘图区中心顺时针旋转的角度（默认 0）：横长的视图配竖向版心时用 270（= 逆时针 90°，中国要求横放时图顶朝左），落版宽高随之互换；未给 target_office 时不生效' },
      persist_index: { type: 'boolean', description: '默认 true：写入附图索引（供 search_patent_figure 检索）' },
      export_dxf: { type: 'boolean', description: '默认 false。为 true 时在文字转路径之前，为每个视图 SVG 另写一份可编辑 DXF；主交付物与索引路径仍是 SVG' },
      reuse: { type: 'boolean', description: '默认 true。模型字节与投影参数未变、且线稿未被改过时不再调用 FreeCAD。false 时重新投影' },
    },
    output: {
      schema: STRUCTURE_FIGURE_OUTPUT_SCHEMA,
      render: (_args, value) => renderStructureResult(value),
    },
    async execute(args, exec) {
      // 门禁：结构线稿默认关闭，未显式开启即 fail-loud（不静默降级为示意图）。
      if (deps.enabled !== true) {
        throw new PatentToolError('setup_required', '结构线稿默认关闭，设 Config.structureFigureEnabled=true 后重试（需本机安装 FreeCAD 1.1+）。', { tool: 'generate_structure_figure' })
      }
      const cwd = await callCwd(deps, exec)
      let source: {
        readonly ref: { ref: string; sha256: string }
        readonly evidenceLevel: 'authored' | 'export-only' | 'reference-only'
        readonly modelPaths: readonly string[]
        readonly limitations: readonly string[]
      } | undefined
      let sourceLimitations: readonly string[] = []
      if (args.cad_source_ref !== undefined) {
        const ref = immutableCadRefFromString(
          args.cad_source_ref,
          args.cad_source_sha256,
          'cad_source_bundle',
          'generate_structure_figure',
        )
        const caseDir = resolveCadSourceCaseDir(
          args.case_id,
          deps.workRoot,
          cwd,
          'generate_structure_figure',
        )
        const verified = await loadLegacyVerifiedCadSource(
          caseDir,
          { scopeType: 'case', caseId: args.case_id as string },
          ref,
          'generate_structure_figure',
        )
        const modelPaths = verified.exportFiles.map((file) => {
          if (file.localPath === undefined) {
            throw new PatentToolError(
              'setup_required',
              `来源导出文件 ${file.source.ref} 尚未物化为当前案卷内的受限路径`,
              { tool: 'generate_structure_figure' },
            )
          }
          return file.localPath
        })
        source = {
          ref,
          evidenceLevel: verified.evidenceLevel,
          modelPaths,
          limitations: verified.bundle.limitations,
        }
        sourceLimitations = source.limitations
      }
      let run = await resolveStructureRun(
        args,
        deps,
        cwd,
        source === undefined ? undefined : {
          modelPaths: source.modelPaths,
          assembly: source.modelPaths.length > 1,
        },
      )
      if (source !== undefined) {
        run = {
          ...run,
          modelPaths: [...source.modelPaths],
          cadSource: { ref: source.ref.ref, sha256: source.ref.sha256, evidenceLevel: source.evidenceLevel },
        }
      }
      if (run.input.reuse === false) await clearStructureReuse(run)
      else {
        const reused = await loadStructureReuse(run)
        if (reused !== undefined) return { ...reused, warnings: [...reused.warnings, STRUCTURE_REUSE_WARNING] }
      }
      const warnings: string[] = [
        '由 3D 模型（FreeCAD TechDraw）投影生成的结构线稿',
        ...sourceLimitations.map(limitation => `CAD 来源限制：${limitation}`),
      ]
      const figures = await renderStructureFigures(run, exec.signal)
      await applyViewLineStyles({ run, figures, warnings })
      const centerlineStats = await applyViewCenterlines({ run, figures, warnings })
      // 标号放置的降级说明随 manifest 回来：脚本退回首选方向时那句话必须到调用方手上，
      // 否则「图面有标号」与「标号位置合规」会被混为一谈。
      for (const figure of figures) {
        for (const view of figure.manifest.views) {
          for (const note of view.warnings ?? []) {
            warnings.push(`图${figure.figureNumber} ${view.name}：${note}`)
          }
        }
        for (const note of figure.manifest.modelWarnings ?? []) {
          warnings.push(`图${figure.figureNumber} 模型：${note}`)
        }
      }
      // 组件列表只派生一次，不随图数累加，否则每个索引条目会被其他图的组件重复污染。
      const components = structureComponents(run.callouts)
      const numeralMap = structureNumeralMap(figures, run.callouts)
      const { figureDescription, numeralText } = describeStructureFigures({
        figures,
        numeralMap,
        inventionName: run.input.invention_name,
      })
      warnings.push(...figureWordingWarnings(
        run.callouts.flatMap(callout => (callout.label === undefined ? [] : [callout.label])),
        run.callouts.map(callout => callout.numeral),
      ))
      const layouts = await applyStructureLayout({ run, figures, warnings })
      // 复核放在落版之后、文字转路径之前：落版改写坐标与画布，转路径后图面已无 `<text>`。
      const checked = { checkedSvgs: [] as { path: string; checkedSvgSha256: string }[] }
      for (const figure of figures) {
        for (const viewPath of figure.paths) {
          const checkedPath = resolve(run.cwd, viewPath)
          const gate = await gateRenderedSvg({
            path: checkedPath,
            warnings,
            clearanceMm: clearanceMmForDrawingType(run.assembly ? 'mechanical.assembly' : 'mechanical.structure'),
            failOnFindings: deps.failOnRenderFindings === true,
            ...(deps.minSheetFillRatio === undefined ? {} : { minSheetFillRatio: deps.minSheetFillRatio }),
            tool: 'generate_structure_figure',
            label: `图${figure.figureNumber} `,
          })
          recordCheckedSvg(checked, checkedPath, gate)
        }
      }
      const dxfOutput: { warnings: string[]; dxfPaths?: string[] } = { warnings }
      if (run.input.export_dxf === true) {
        for (const figure of figures) {
          for (const viewPath of figure.paths) {
            await attachSiblingDxf(resolve(run.cwd, viewPath), dxfOutput, 'generate_structure_figure')
          }
        }
      }
      await outlineStructureViews({ run, figures, signal: exec.signal })
      const caseDir = findMatterRoot(run.cwd)
      let indexed = false
      if ((run.input.persist_index ?? true) && deps.upsertIndex !== undefined) {
        indexed = true
        for (const figure of figures) {
          if (!await upsertFigureIndex({
            upsertIndex: deps.upsertIndex,
            /* v8 ignore next -- the manifest validates at least one view, so paths[0] always exists */
            imagePath: figure.paths[0] ?? '',
            analysis: structureAnalysis(figure, components, numeralText, warnings),
            warnings,
            label: `图${figure.figureNumber} `,
            ...(caseDir === undefined ? {} : { caseDir }),
          })) {
            indexed = false
          }
        }
      }
      const assembly = structureAssembly(figures)
      const cylinderSummary = summarizeCylinders(figures, centerlineStats, run.autoCenterlines)
      const result: GenerateStructureFigureOutput = {
        paths: figures.flatMap(figure => figure.paths),
        figures,
        ...(assembly === undefined ? {} : { assembly }),
        ...(cylinderSummary === undefined ? {} : { cylinderSummary }),
        figureDescription,
        ...(layouts === undefined ? {} : { layouts }),
        numeralMap,
        components,
        warnings,
        indexed,
        // 空数组表示没有视图完成复核；调用方不得把缺记录当作通过。
        checkedSvgs: checked.checkedSvgs,
        sourceIntegrity: run.cadSource === null ? 'not_assessed' : 'verified',
        ...(run.cadSource === null ? {} : { evidenceLevel: run.cadSource.evidenceLevel }),
        ...(dxfOutput.dxfPaths === undefined ? {} : { dxfPaths: dxfOutput.dxfPaths }),
      }
      exec.signal.throwIfAborted()
      await commitStructureReuse(run, result)
      return result
    },
  })
}

/** 结构线稿收据文件名（一次调用一份，盖住批量里的全部视图）。 */
const STRUCTURE_REUSE_RECEIPT = 'structure-reuse.json'

/** `resolveStructureRun` 的结果。类型未导出，这里只取复用需要的字段。 */
type StructureReuseRun = Awaited<ReturnType<typeof resolveStructureRun>>

/**
 * 结构投影的复用键。请求含落版、线型、件号、是否写 DXF，以及本次是否做文字转路径。
 * 模型只取字节摘要。
 * @param run - 已归一的调用。
 * @returns 本次键。
 */
async function structureReuseKey(run: StructureReuseRun): Promise<string> {
  const modelHashes: string[] = []
  for (const modelPath of run.modelPaths) modelHashes.push(await hashModelFile(modelPath))
  return renderReuseKey({
    tool: 'structure',
    request: {
      cadSource: run.cadSource === null
        ? null
        : { ref: run.cadSource.ref, sha256: run.cadSource.sha256, checkVersion: 1 },
      views: run.views,
      scale: run.scale,
      showHidden: run.showHidden,
      lineWidthMm: run.lineWidthMm ?? null,
      // 解析后的体例描边改变投影字节；进入复用键，体例变化时旧收据落空。
      strokeWidth: run.strokeWidth,
      hiddenLineStyle: run.hiddenLineStyle,
      autoCenterlines: run.autoCenterlines,
      cylinderDetection: 2,
      exploded: run.exploded,
      callouts: run.callouts,
      details: run.details,
      centerlines: run.centerlines,
      baseFigure: run.baseFigure,
      assembly: run.assembly,
      // 图号总数决定逐幅编号是否写入图面（FIG.N），旋转角改变落版宽高。
      figureCount: run.input.figure_count ?? Math.max(1, run.input.figure_number ?? 1),
      rotateDeg: run.rotateDeg,
      targetOffice: run.targetOffice ?? null,
      caption: run.input.caption ?? null,
      fitToPage: run.input.fit_to_page ?? null,
      inventionName: run.input.invention_name ?? null,
      exportDxf: run.input.export_dxf === true,
      outlineText: run.deps.outlineText !== undefined,
      persistIndex: (run.input.persist_index ?? true) && run.deps.upsertIndex !== undefined,
      failOnRenderFindings: run.deps.failOnRenderFindings === true,
      minSheetFillRatio: run.deps.minSheetFillRatio ?? null,
    },
    modelHashes,
  })
}

/**
 * 命中时返回上次的工具结果（不含复用提示）。键、SVG 或 DXF 对不上时返回 undefined。
 * @param run - 已归一的调用。
 * @returns 上次的结果，或 undefined。
 */
async function loadStructureReuse(run: StructureReuseRun): Promise<GenerateStructureFigureOutput | undefined> {
  const key = await structureReuseKey(run)
  const receiptPath = join(run.outputDir, STRUCTURE_REUSE_RECEIPT)
  const text = await readReuseText(receiptPath)
  if (text === undefined) return undefined
  const loaded = parseStructureReceipt(text, key)
  if (loaded === undefined) return undefined
  for (const relPath of loaded.paths) {
    if (!await reusableProduct(resolve(run.cwd, relPath), key)) return undefined
  }
  if (loaded.result.dxfPaths !== undefined) {
    for (const dxfPath of loaded.result.dxfPaths) {
      if (!await nonEmptyFile(dxfPath)) return undefined
    }
  }
  return loaded.result
}

/**
 * 删除收据列出的键文件和收据本身。`reuse: false` 在投影前调用。
 * @param run - 已归一的调用。
 */
async function clearStructureReuse(run: StructureReuseRun): Promise<void> {
  const receiptPath = join(run.outputDir, STRUCTURE_REUSE_RECEIPT)
  const text = await readReuseText(receiptPath)
  if (text !== undefined) {
    const record = readJsonRecord(text)
    const paths = readStringArray(record?.paths)
    if (paths !== undefined) {
      for (const relPath of paths) await removeReuseFile(renderKeyPath(resolve(run.cwd, relPath)))
    }
  }
  await removeReuseFile(receiptPath)
}

/**
 * 投影、落版和文字转路径都成功之后写收据，再写每个视图的键，使 SVG mtime 不晚于键。
 * @param run - 已归一的调用。
 * @param result - 本次工具结果（不含复用提示）。
 */
async function commitStructureReuse(run: StructureReuseRun, result: GenerateStructureFigureOutput): Promise<void> {
  const key = await structureReuseKey(run)
  await writeReuseText(join(run.outputDir, STRUCTURE_REUSE_RECEIPT), JSON.stringify({
    key,
    paths: result.paths,
    result,
  }))
  for (const relPath of result.paths) await writeRenderKey(resolve(run.cwd, relPath), key)
}

/**
 * 收据正文。键不一致、路径为空、或结果缺字段时返回 undefined。
 * @param text - 收据 JSON。
 * @param key - 本次键。
 * @returns 路径与结果，或 undefined。
 */
function parseStructureReceipt(text: string, key: string): { paths: string[]; result: GenerateStructureFigureOutput } | undefined {
  const record = readJsonRecord(text)
  if (record === undefined || record.key !== key) return undefined
  const paths = readStringArray(record.paths)
  if (paths === undefined || paths.length === 0) return undefined
  if (!isStructureResult(record.result)) return undefined
  const result = record.result
  if (!samePathLists(paths, result.paths)) return undefined
  if (!samePathLists(result.paths, result.figures.flatMap(figure => figure.paths))) return undefined
  return { paths, result }
}

/** 两个路径列表是否逐项一致。 */
function samePathLists(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((path, index) => path === right[index])
}

/** 一个值是否为数值数组。 */
function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(item => typeof item === 'number')
}

/**
 * `assembly.viewBounds` 的公开类型比开放 JSON schema 更窄，收据边界补做值级校验。
 * @param value - 已通过输出 schema 的结果。
 * @returns assembly 缺省或每个视图占位都符合 `(number[] | null)[]`。
 */
function hasValidAssemblyViewBounds(value: GenerateStructureFigureOutput): boolean {
  const viewBounds = value.assembly?.viewBounds
  if (viewBounds === undefined) return true
  return Object.values(viewBounds).every(bounds =>
    Array.isArray(bounds) && bounds.every(bound => bound === null || isNumberArray(bound)))
}

/**
 * 工具结果的文件边界：完整匹配输出 schema，深层 manifest、assembly 与路径损坏时回退重投影。
 * @param value - 收据里的 result。
 * @returns 是否可当作结构线稿结果。
 */
function isStructureResult(value: unknown): value is GenerateStructureFigureOutput {
  if (validateJsonSchemaValue(STRUCTURE_FIGURE_OUTPUT_JSON_SCHEMA, value).length > 0) return false
  const result = value as GenerateStructureFigureOutput
  return hasValidAssemblyViewBounds(result)
}

/** 构造索引用 analysis（确定性投影：组件由 callouts 还原，置信度 1）。 */
function structureAnalysis(
  figure: StructureFigureView,
  components: FigureComponent[],
  numeralText: string,
  warnings: string[],
): FigureAnalysisResult {
  return {
    /* v8 ignore next -- the manifest validates at least one view, so paths[0] always exists */
    imagePath: figure.paths[0] ?? '',
    figureNumber: figure.figureNumber,
    figureType: 'structure',
    overallDescription: `由 generate_structure_figure 生成（FreeCAD TechDraw 投影，模型 ${figure.modelPaths.join('、')}）。${numeralText}`,
    components,
    connections: [],
    figureDescription: `图${figure.figureNumber}是${FIGURE_TYPE_NAMES.structure}`,
    confidence: 1,
    warnings,
    usable: figure.manifest.views.length > 0,
    modelUsed: STRUCTURE_FIGURE_MODEL_USED,
    drawingStatus: 'drawn',
  }
}

/** 简单文本渲染：标号表 + 附图说明 + 路径。 */
function manifestViewNames(manifest: StructureManifest): string {
  return manifest.views.map(view => view.name).join('/')
}

function roundMetric(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** 无向规范化轴向量：保证相反方向的同一物理轴得到相同键。 */
function canonicalAxis(axis: readonly number[]): number[] {
  const rounded = axis.map(value => roundMetric(value, 6))
  const first = rounded.find(value => Math.abs(value) > 1e-9)
  return first !== undefined && first < 0 ? rounded.map(value => -value) : rounded
}

/**
 * 跨视图按物理特征几何去重并生成可选摘要：仅当本次渲染的 manifest 至少一个视图带
 * `cylinders` 字段时给出；旧录制 manifest 无该字段时返回 undefined，保持旧基线结果不变。
 */
function summarizeCylinders(
  figures: readonly StructureFigureView[],
  stats: { drawn: number; retried: number; skipped: number },
  autoCenterlines: boolean,
): GenerateStructureFigureOutput['cylinderSummary'] | undefined {
  let hasDetectionData = false
  const physical = new Map<string, StructureManifestCylinder>()
  for (const figure of figures) {
    for (const view of figure.manifest.views) {
      if (view.cylinders === undefined) continue
      hasDetectionData = true
      for (const cylinder of view.cylinders) {
        const modelPath = cylinder.model === null
          ? null
          : figure.manifest.modelPaths[cylinder.model]
        const key = JSON.stringify([
          figure.figureNumber,
          cylinder.model,
          modelPath,
          canonicalAxis(cylinder.axis),
          cylinder.center3d.map(value => roundMetric(value, 3)),
          cylinder.axialRange.map(value => roundMetric(value, 3)),
          roundMetric(cylinder.diameter, 3),
        ])
        if (!physical.has(key)) physical.set(key, cylinder)
      }
    }
  }
  if (!hasDetectionData) return undefined
  const list = [...physical.values()]
  const diameters = [...new Set(list.map(cylinder => roundMetric(cylinder.diameter, 3)))]
    .sort((left, right) => left - right)
  return {
    autoCenterlines,
    throughHoles: list.filter(cylinder => cylinder.role === 'through_hole').length,
    blindHoles: list.filter(cylinder => cylinder.role === 'blind_hole').length,
    shafts: list.filter(cylinder => cylinder.role === 'shaft').length,
    diameters,
    drawn: stats.drawn,
    skipped: stats.skipped,
    retried: stats.retried,
  }
}

function renderStructureResult(value: Pick<GenerateStructureFigureOutput, 'paths' | 'figures' | 'figureDescription' | 'layouts' | 'numeralMap' | 'warnings' | 'cylinderSummary' | 'sourceIntegrity' | 'evidenceLevel'>): { type: 'text'; text: string }[] {
  const summary = value.cylinderSummary
  const lines = [
    `已生成结构线稿附图（${value.figures.length} 张图，${value.paths.length} 个视图）：`,
    ...value.figures.map(figure => `- 图${figure.figureNumber}（${manifestViewNames(figure.manifest)}）：${figure.paths.join('、')}`),
    '',
    value.figureDescription,
    `来源完整性：${value.sourceIntegrity}${value.evidenceLevel === undefined ? '' : `；证据水平：${value.evidenceLevel}`}`,
  ]
  if (summary !== undefined) {
    const totalCylinders = summary.throughHoles + summary.blindHoles + summary.shafts
    lines.push('', '## 圆柱特征')
    if (totalCylinders === 0) {
      lines.push('未识别到圆柱特征。')
    } else {
      const diameters = summary.diameters.map(value => `Ø${String(value)}`).join('、')
      lines.push(
        `共 ${String(totalCylinders)} 个：通孔 ${String(summary.throughHoles)}、`
        + `盲孔 ${String(summary.blindHoles)}、轴 ${String(summary.shafts)}；直径 ${diameters}。`,
      )
    }
    if (summary.autoCenterlines) {
      lines.push(`自动中心线：绘制 ${String(summary.drawn)} 组，缩短 ${String(summary.retried)} 组，跳过 ${String(summary.skipped)} 组。`)
    } else if (totalCylinders > 0) {
      lines.push(`检测到 ${String(totalCylinders)} 个圆柱特征，未开启自动中心线。`)
    }
  }
  if (value.layouts !== undefined) {
    lines.push('', '## 落版')
    for (const item of value.layouts) {
      lines.push(
        `- ${item.path}（${item.office}）：缩放 ${String(item.pageScale)}，`
        + `图形 ${String(item.placedWidthMm)}×${String(item.placedHeightMm)} 毫米`,
      )
    }
  }
  if (value.numeralMap.length > 0) {
    lines.push('', '## 参考标号')
    for (const entry of value.numeralMap) lines.push(`- ${entry.numeral} ${entry.label}`.trimEnd())
  }
  lines.push(...warningSection(value.warnings))
  return [{ type: 'text', text: lines.join('\n') }]
}
