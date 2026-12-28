/**
 * Declarative managed-case admission records owned by patent-tools.
 * @module @deepseek-ai/dsh-patent-tools/managed-declarations
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { FILING_REVIEW_MANIFEST_ID, isJsonRecord } from '@deepseek-ai/dsh-patent-core'
import type { ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import {
  type ManagedToolDeclarationInput,
  type ManagedToolParsedRequest,
} from '@deepseek-ai/dsh-patent-case-policy'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import { MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE } from './managed-scope.ts'
import type { Config } from './config.ts'

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return isJsonRecord(value) ? value : undefined
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

/**
 * Parse one verify_patent_figure call for managed admission and scope resolution.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseVerifyFigureRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  const record = recordOf(args)
  if (record === undefined) return undefined
  const caseId = stringField(record, 'case_id')
  return {
    kind: 'managed-operation',
    action: 'figure.verify',
    ...(caseId === undefined ? {} : { caseId }),
    targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
  }
}

/**
 * Parse one record_figure_review call for managed admission and scope resolution.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseRecordFigureRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  const record = recordOf(args)
  if (record === undefined) return undefined
  const caseId = stringField(record, 'case_id')
  return {
    kind: 'managed-operation',
    action: 'figure.review',
    ...(caseId === undefined ? {} : { caseId }),
    targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
  }
}

/**
 * Parse one patent_workflow_run call for managed admission.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parsePatentWorkflowRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  const record = recordOf(args)
  if (record === undefined) return undefined
  const caseId = stringField(record, 'caseId')
  const graph = stringField(record, 'graph')
  const manifestId = graph === undefined ? stringField(record, 'manifestId') ?? 'patent_disclosure_v1' : undefined
  if (graph === undefined && manifestId === FILING_REVIEW_MANIFEST_ID) {
    const draftResourceId = stringField(record, 'draft_resource_id')
    const draftRevisionId = stringField(record, 'draft_revision_id')
    return {
      kind: 'managed-operation',
      action: 'filing.review',
      ...(caseId === undefined ? {} : { caseId }),
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      ...(draftResourceId !== undefined && draftRevisionId !== undefined
        ? {
          baseRevisions: [{
            resourceId: brandString<ResourceId>(draftResourceId),
            revisionId: brandString<RevisionId>(draftRevisionId),
          }],
        }
        : {}),
    }
  }
  return {
    kind: 'managed-operation',
    action: 'workflow.run',
    ...(caseId === undefined ? {} : { caseId }),
  }
}

/**
 * Parse one matter_log_append call for managed admission.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseMatterLogRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  const record = recordOf(args)
  if (record === undefined) return undefined
  const caseDir = stringField(record, 'case_dir')
  const caseId = caseDir !== undefined && /^matter_[0-9a-f]{32}$/u.test(caseDir) ? caseDir : undefined
  return {
    kind: 'managed-operation',
    action: 'matter.log.append',
    ...(caseId === undefined ? {} : { caseId }),
    caseLevel: true,
  }
}

function readOnlyWithNetwork(tool: string, purposes: readonly string[]): ManagedToolDeclarationInput {
  return {
    name: tool,
    category: 'read-only',
    caseAccess: 'none',
    baseRevisionMode: 'none',
    parseRequest: (args) => {
      const record = recordOf(args)
      if (record === undefined) return undefined
      return {
        kind: 'case-restriction',
        action: 'network.fetch',
        purposes,
        recipients: ['remote', tool],
      }
    },
  }
}

function readOnly(name: string): ManagedToolDeclarationInput {
  return { name, category: 'read-only', caseAccess: 'none', baseRevisionMode: 'none' }
}

function readOnlyCase(name: string, action: string, purposes: readonly string[]): ManagedToolDeclarationInput {
  return {
    name,
    category: 'read-only',
    caseAccess: 'read',
    baseRevisionMode: 'none',
    parseRequest: (args) => {
      const record = recordOf(args)
      if (record === undefined) return undefined
      return {
        kind: 'case-restriction',
        action,
        purposes,
      }
    },
  }
}

function pureCompute(name: string): ManagedToolDeclarationInput {
  return { name, category: 'pure-compute', caseAccess: 'none', baseRevisionMode: 'none' }
}

function denied(name: string, denyReason: string, caseAccess: ManagedToolDeclarationInput['caseAccess'] = 'none'): ManagedToolDeclarationInput {
  return { name, category: 'explicit-deny', caseAccess, baseRevisionMode: 'none', denyReason }
}

/** Declaration for the knowledge-conditional patent_case_anchors tool. */
export const PATENT_CASE_ANCHORS_DECLARATION: ManagedToolDeclarationInput = readOnly('patent_case_anchors')

/**
 * Build declarations for every patent-tools tool registered with the given config.
 * @param config - Validated patent-tools configuration controlling registered tools.
 * @returns Declarations for the enabled patent-tools tools.
 */
export function patentToolDeclarations(config: Config): readonly ManagedToolDeclarationInput[] {
  const declarations: ManagedToolDeclarationInput[] = [
    // Read-only retrieval: external providers request case restrictions; local indexes are read-only.
    readOnlyWithNetwork('patent_search', ['search', 'patent_search']),
    readOnlyWithNetwork('patent_metadata', ['search', 'patent_metadata']),
    readOnlyWithNetwork('patent_legal_status', ['search', 'patent_legal_status']),
    readOnly('patent_case_search'),
    readOnly('law_search'),
    readOnly('patent_corpus_status'),
    readOnly('patent_wiki_search'),
    readOnly('patent_kg_query'),
    readOnlyCase('search_patent_figure', 'figure.search', ['search', 'search_patent_figure']),

    // Deterministic compute with no case or model I/O.
    pureCompute('draft_claims'),
    pureCompute('draft_specification'),
    pureCompute('validate_specification'),
    pureCompute('claim_lint'),
    pureCompute('rule_check'),
    pureCompute('domain_check'),
    pureCompute('parse_office_action'),
    pureCompute('patent_worker_validate'),
    pureCompute('patent_eval'),
    pureCompute('patent_plan_task'),
    pureCompute('evaluate_evidence'),
    pureCompute('check_claim_figure_coverage'),
    pureCompute('check_patent_figure_consistency'),
    pureCompute('compare_patent_figure_analysis'),

    // Adapted managed writes.
    {
      name: 'verify_patent_figure',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
      baseRevisionMode: 'current-head',
      parseRequest: parseVerifyFigureRequest,
    },
    {
      name: 'record_figure_review',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
      baseRevisionMode: 'current-head',
      parseRequest: parseRecordFigureRequest,
    },
    {
      name: 'patent_workflow_run',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      baseRevisionMode: 'current-head',
      parseRequest: parsePatentWorkflowRequest,
    },
    {
      name: 'matter_log_append',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'case-level',
      parseRequest: parseMatterLogRequest,
    },

    // Explicitly denied legacy writers and model-backed paths until adapted.
    denied('generate_patent_figure', '旧路径直接写附图文件与索引，未接入受管案件作用域', 'write'),
    denied('generate_structure_figure', '旧路径直接写结构附图文件，未接入受管案件作用域', 'write'),
    denied('add_patent_figure_references', '直接改写 SVG 文件，未接入受管案件作用域', 'write'),
    denied('assemble_patent_figures', '直接写拼版输出文件，未接入受管案件作用域', 'write'),
    denied('preview_patent_figure', '写预览文件并调用图像模型，未接入受管案件作用域', 'write'),
    denied('build_pdir_figure_artifact', '旧路径直接写 PDIR 制品到案卷目录，未接入受管作用域', 'write'),
    denied('analyze_patent_figure', '图像模型调用与落盘未接入受管案件作用域', 'write'),
    denied('claim_chart_build', '模型分析与旧案卷路径读写未接入受管案件作用域', 'write'),
    denied('patent_analysis_report', '模型分析与旧路径产物写入未接入受管案件作用域', 'write'),
    denied('triz_contradiction_analysis', '模型旁路工具未声明受管案件作用域与资源限制', 'none'),
    denied('flexible_plan', '旧规划运行直接写案卷目录，未接入受管案件作用域', 'write'),
    denied('recognize_chemical_structure', '化学识别路径未接入受管案件作用域', 'none'),
    denied('response_diff', '按旧案卷目录读取 artifacts，未接入受管案件作用域', 'read'),
    denied('review_patent_application', '直接读取工作区 SVG 路径，未接入受管文件与案件访问限制', 'read'),
    denied('patent_pdf_download', '直接向工作区写下载文件与清单，未接入案件外部变更登记', 'write'),
    denied('knowledge_note_save', '直接写知识库笔记文件，未接入案件外部变更登记', 'write'),
    denied('workbench_link_patent_case', '直接读取旧案卷目录并写工作台链接，未接入受管案件作用域', 'write'),
  ]
  if (config.pfieRelationReviewEnabled === true) {
    declarations.push(denied('pfie_relation_review', '模型旁路工具未声明受管案件作用域与资源限制'))
  }
  if (config.pfieCoreSummaryEnabled === true) {
    declarations.push(denied('pfie_core_summary', '模型旁路工具未声明受管案件作用域与资源限制'))
  }
  if (config.pfieExplorationEnabled === true) {
    declarations.push(denied('pfie_explore', '模型旁路工具未声明受管案件作用域与资源限制'))
  }
  if (config.cadSourcesEnabled === true) {
    declarations.push(
      denied('import_cad_source', '写本地 CAD 来源状态与工作台文件，未接入受管案件作用域', 'write'),
      denied('register_cad_component', '写本地 CAD 组件映射，未接入受管案件作用域', 'write'),
      denied('save_cad_binding_table', '写本地 CAD 绑定表，未接入受管案件作用域', 'write'),
      denied('resolve_cad_mapping', '读取或写入本地 CAD 映射状态，未接入受管案件作用域', 'read'),
    )
  }
  return declarations
}

/**
 * Install every patent-tools managed admission declaration for the current config.
 * @param ctx - Owning plugin context.
 * @param config - Validated patent-tools configuration controlling registered tools.
 */
export function registerPatentToolManagedDeclarations(ctx: Context, config: Config): void {
  installDeclarations(ctx, patentToolDeclarations(config))
}

/**
 * Install the declaration for the knowledge-conditional patent_case_anchors tool.
 * @param ctx - Context in which patentKnowledge registered the tool.
 */
export function registerPatentCaseAnchorsDeclaration(ctx: Context): void {
  installDeclarations(ctx, [PATENT_CASE_ANCHORS_DECLARATION])
}

function installDeclarations(ctx: Context, declarations: readonly ManagedToolDeclarationInput[]): void {
  ctx.inject(['patentCasePolicy'], (scope) => {
    for (const declaration of declarations) {
      scope.effect(() => scope.patentCasePolicy.registerManagedToolDeclaration({ ...declaration, owner: 'patent-tools' }), `patent-tools: ${declaration.name}`)
    }
  })
}
