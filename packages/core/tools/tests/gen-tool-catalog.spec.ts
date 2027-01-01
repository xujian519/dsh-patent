/**
 * Guarantee tests for the tool-schema catalog generator (`scripts/gen-tool-catalog.ts`).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import ScheduleService from '@deepseek-ai/dsh-schedule'
import {
  assertManifestComplete,
  assertToolsHarvested,
  collectToolCatalog,
  render,
  type ToolCatalog,
  type ToolPackage,
} from '../../../../scripts/gen-tool-catalog.ts'

/** JSON Schema shape enough to reach the values AST extraction can't. */
interface JsonSchema {
  type: string
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
  enum?: string[]
  required?: string[]
}

describe('gen-tool-catalog collectToolCatalog', () => {
  it('boots every shipped tool package and harvests its model-facing schemas', async () => {
    const catalog = await collectToolCatalog()
    const names = catalog.flatMap(entry => entry.schemas.map(s => s.name)).sort()
    expect(names).toEqual([
      'add_patent_figure_references', 'analyze_patent_figure', 'apply_patch', 'ask_user_question', 'assemble_patent_figures', 'bash', 'bash',
      'build_patent_filing', 'build_pdir_figure_artifact', 'change_host', 'check_claim_figure_coverage', 'check_patent_figure_consistency', 'claim_chart_build', 'claim_lint', 'compare_patent_figure_analysis',
      'cordis_inspect', 'create_goal', 'cua_run_code', 'document_convert', 'document_deliver', 'document_recalculate', 'document_render',
      'domain_check', 'draft_claims', 'draft_patent_figure', 'draft_specification', 'edit', 'enter_worktree', 'evaluate_evidence',
      'evaluate_legal_evidence', 'exit_plan_mode', 'exit_worktree', 'finalize_patent_figure', 'flexible_plan', 'generate_patent_figure', 'generate_structure_figure',
      'get_goal', 'glob', 'grep', 'im_history', 'im_members', 'im_read',
      'im_read_file', 'im_read_image', 'im_reply', 'im_send', 'im_send_file', 'interrupt_agent',
      'job_kill', 'job_list', 'job_output', 'knowledge_note_save', 'law_search', 'law_verify',
      'legal_knowledge_search', 'legal_law_verify', 'list_agents', 'list_doc_templates', 'list_host', 'list_mcp_resource_templates', 'list_mcp_resources',
      'list_session', 'list_subagent_models', 'list_workspace', 'load_workspace_dependencies', 'lsp', 'macos_app',
      'macos_clipboard_get', 'macos_clipboard_set', 'macos_notify', 'macos_open_path', 'macos_open_url', 'macos_speak',
      'market_plugin_preview', 'market_plugin_search', 'market_source_list', 'matter_log_append', 'media', 'paper_download',
      'paper_list_sources', 'paper_search', 'parse_office_action', 'patent_analysis_report', 'patent_case_search', 'patent_corpus_status',
      'patent_deadlines', 'patent_eval', 'patent_fees', 'patent_kg_query', 'patent_legal_status', 'patent_metadata',
      'patent_pdf_download', 'patent_plan_task', 'patent_search', 'patent_teams_add_member', 'patent_teams_archive', 'patent_teams_claim_task',
      'patent_teams_create', 'patent_teams_create_task', 'patent_teams_delete', 'patent_teams_reassign_task', 'patent_teams_remove_member', 'patent_teams_send_message',
      'patent_teams_status', 'patent_teams_update_task', 'patent_teams_wait', 'patent_wiki_search', 'patent_worker_validate',
      'patent_workflow_run', 'plugin_manager', 'plugin_market', 'present', 'preview_patent_figure', 'pwsh', 'pwsh',
      'query_writing_patterns', 'read', 'read_image', 'read_mcp_resource', 'recognize_chemical_structure', 'record_figure_review', 'render_cad_base_drawing',
      'render_doc_template', 'render_patent_document', 'response_diff', 'review_patent_application', 'rule_check', 'run_code', 'save_patent_filing_draft', 'schedule_create',
      'schedule_edit', 'schedule_list', 'schedule_view', 'search_patent_figure', 'self_evolve_inspect_patterns', 'self_evolve_now',
      'send_message', 'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_send_message',
      'session_trace', 'skill', 'stagehand_act', 'stagehand_extract', 'stagehand_navigate', 'stagehand_observe',
      'stagehand_screenshot', 'stagehand_tabs', 'str_replace_editor', 'subagent', 'subagent_oar', 'team_task_create',
      'team_task_get', 'team_task_list', 'team_task_update', 'terminal_close', 'terminal_list', 'terminal_open',
      'terminal_read', 'terminal_send', 'terminal_signal', 'todo_write', 'triz', 'triz_contradiction_analysis',
      'update_goal', 'user_terminal_list', 'user_terminal_read', 'validate_specification', 'verify_deliverable', 'verify_patent_electronic_delivery', 'verify_patent_figure',
      'verify_patent_filing', 'video_assemble', 'video_deliver', 'video_project', 'wait_agent', 'web_fetch',
      'web_search', 'workbench_link_patent_case', 'write',
    ])
    // Every tool carries a JSON-Schema `parameters` object (what the model sees).
    for (const entry of catalog) {
      for (const schema of entry.schemas) {
        expect((schema.parameters as unknown as JsonSchema).type).toBe('object')
      }
    }
    const worktree = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-experimental-tool-worktree')
    expect(worktree?.sources.enter_worktree).toBe('packages/experimental/tool-worktree/src/index.ts')
    const parameters = worktree?.schemas.find(schema => schema.name === 'enter_worktree')?.parameters
    expect(parameters).toHaveProperty('properties.name.type', 'string')
    expect(parameters?.required ?? []).not.toContain('name')
  })

  it('resolves a runtime-spread enum to its literal members (the payoff over AST)', async () => {
    const catalog = await collectToolCatalog()
    const todo = catalog
      .flatMap(entry => entry.schemas)
      .find(s => s.name === 'todo_write')
    // `todo-todo` writes `enum: [...STATUSES]` — a source AST would see the
    // spread, not the values. Booting yields the shipped enum literals.
    const status = (((todo?.parameters as unknown as JsonSchema).properties?.todos)?.items)?.properties?.status
    expect(status?.enum).toEqual(['pending', 'in_progress', 'completed'])
  })

  it('attributes each harvested tool with its registering plugin source', async () => {
    const catalog = await collectToolCatalog()
    const ptc = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-registry-ptc')
    expect(ptc?.sources.run_code).toBe('packages/core/tool-registry-ptc/src/ptc.ts')
    const bash = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-bash')
    expect(bash?.sources.bash).toBe('packages/shell/tool-bash/src/index.ts')
    const control = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-subagent-control')
    expect(control?.sources).toEqual({
      interrupt_agent: 'packages/subagent/tool-subagent-control/src/index.ts',
      list_agents: 'packages/subagent/tool-subagent-control/src/list-agents.ts',
      send_message: 'packages/subagent/tool-subagent-control/src/index.ts',
      wait_agent: 'packages/subagent/tool-subagent-control/src/wait-agent.ts',
    })
  })

  it('lists Schedule prompt dependencies and reads delivery limits from Schedule Config', async () => {
    const config = vi.spyOn(ScheduleService, 'Config').mockReturnValue({ newSessionIntervalSeconds: 900 })
    try {
      const catalog = await collectToolCatalog()
      const schedule = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-schedule')
      expect(schedule?.requires).toEqual(['ctx.tools', 'ctx.schedule', 'ctx.systemPrompt'])
      expect(config).toHaveBeenCalledWith({})
      expect(schedule?.schemas.find(schema => schema.name === 'schedule_create')?.parameters).toMatchObject({
        properties: { target: { description: expect.stringContaining('at most once every 15 minutes') as string } },
      })
    } finally {
      config.mockRestore()
    }
  })

  it('harvests search tools without depending on the generator process PATH', async () => {
    const oldPath = process.env.PATH
    try {
      process.env.PATH = ''
      const catalog = await collectToolCatalog()
      const search = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-fs-search')
      expect(search?.schemas.map(s => s.name).sort()).toEqual(['glob', 'grep'])
    } finally {
      if (oldPath === undefined) delete process.env.PATH
      else process.env.PATH = oldPath
    }
  })

  it('records the shipped `subagent_fork` alias in a note (config-driven tool name)', async () => {
    // `tool-subagent`'s registered name is the load-time `toolName` config, so the shipped
    // agents surface this one package as both `subagent` and `subagent_fork`.
    const catalog = await collectToolCatalog()
    const subagent = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-subagent')
    expect(subagent?.schemas.map(s => s.name)).toEqual(['list_subagent_models', 'subagent'])
    expect(subagent?.note).toMatch(/subagent_fork/)
  })
})

describe('gen-tool-catalog assertManifestComplete', () => {
  it('passes when the manifest lists every on-disk tool package (the default)', () => {
    expect(() => { assertManifestComplete() }).not.toThrow()
  })

  it('throws, naming the omitted package, when a tool package is missing from the manifest', () => {
    // An empty manifest scanned against the real tree: every `tool-*` package
    // is unlisted, so the guard must fire and name them.
    expect(() => { assertManifestComplete([]) }).toThrow(/not in the boot manifest/)
    expect(() => { assertManifestComplete([]) }).toThrow(/tool-bash/)
  })

  it('covers a package whose tool lives behind a ./tool subpath export', () => {
    // `legal-knowledge` ships its tool from a companion plugin, so the directory
    // has no `tool-` prefix and the glob alone would leave it undocumented.
    const scanRoot = mkdtempSync(join(tmpdir(), 'dsh-tool-catalog-'))
    try {
      const subpath = join(scanRoot, 'packages/legal/legal-knowledge')
      mkdirSync(subpath, { recursive: true })
      writeFileSync(join(subpath, 'package.json'), JSON.stringify({
        exports: { '.': './lib/index.js', './tool': './lib/tool.js' },
      }))
      expect(() => { assertManifestComplete([], scanRoot) }).toThrow(/legal-knowledge/)
      const plain = join(scanRoot, 'packages/legal/legal-plain')
      mkdirSync(plain, { recursive: true })
      writeFileSync(join(plain, 'package.json'), JSON.stringify({ exports: { '.': './lib/index.js' } }))
      let message = ''
      try {
        assertManifestComplete([], scanRoot)
      } catch (error) {
        message = String(error)
      }
      expect(message).toContain('legal-knowledge')
      expect(message).not.toContain('legal-plain')
    } finally {
      rmSync(scanRoot, { recursive: true, force: true })
    }
  })
})

describe('gen-tool-catalog assertToolsHarvested', () => {
  const entry: ToolPackage = {
    pkg: '@deepseek-ai/dsh-tool-demo',
    dir: 'tool-demo',
    source: 'packages/demo/tool-demo/src/index.ts',
    requires: ['ctx.tools', 'ctx.somethingUnmounted'],
    writes: ['tool/result'],
    mount: () => Promise.resolve(),
  }

  it('accepts a boot that registered at least one tool', () => {
    expect(() => { assertToolsHarvested(entry, 1) }).not.toThrow()
  })

  it('throws, naming the package and its requirements, when a boot registers nothing', () => {
    // The failure this guards is silent by construction: the package is in the
    // manifest, its plugin merely stays PENDING on an unmounted service, and the
    // catalog would ship without its tools while every gate stays green.
    expect(() => { assertToolsHarvested(entry, 0) }).toThrow(/@deepseek-ai\/dsh-tool-demo booted without registering a single tool/)
    expect(() => { assertToolsHarvested(entry, 0) }).toThrow(/ctx.somethingUnmounted/)
  })
})

describe('gen-tool-catalog render', () => {
  it('emits a package heading, a tool heading, and a json schema fence', () => {
    const catalog: ToolCatalog = [
      {
        pkg: '@deepseek-ai/dsh-tool-demo',
        sources: { demo: 'packages/demo/tool-demo/src/index.ts' },
        requires: ['ctx.tools'],
        writes: ['tool/result'],
        schemas: [{ name: 'demo', description: 'A demo tool.', parameters: { type: 'object', properties: {} } }],
      },
    ]
    const md = render(catalog)
    expect(md).toContain('| `@deepseek-ai/dsh-tool-demo` | `demo` | `ctx.tools` | `tool/result` |')
    expect(md).toContain('## `@deepseek-ai/dsh-tool-demo`')
    expect(md).toContain('### `demo`')
    expect(md).toContain('A demo tool.')
    expect(md).toContain('```json')
    expect(md).toContain('Source: [`packages/demo/tool-demo/src/index.ts`]')
  })
})
