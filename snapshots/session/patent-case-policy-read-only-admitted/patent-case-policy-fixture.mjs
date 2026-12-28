const matterId = 'matter_11111111111111111111111111111111'

export const inject = ['tools']

const resultSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { text: { type: 'string', required: true } },
}

function probeTool(defineTool, name, run) {
  return defineTool({
    name,
    description: name,
    parameters: {},
    output: {
      schema: resultSchema,
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(_args, exec) { return { text: await run(exec) } },
  })
}

export async function apply(ctx) {
  const entry = process.env.DSH_EXAMPLE_MODE === 'lib' ? 'lib/index.js' : 'src/index.ts'
  const [{ defineTool }] = await Promise.all([
    import(new URL(`../../../packages/core/tools/${entry}`, import.meta.url).href),
  ])
  const workspace = process.cwd()
  ctx.provide('patentCase', {
    config: { workspaces: [workspace] },
    async listAuthorizedCases() { return [matterId] },
    async readWorkspaceMode() { return 'managed-local' },
    async readCaseProjection() {
      return { restrictionGeneration: 0, restrictions: [], securityIssues: [], resources: [], records: [] }
    },
    async readCaseMaterializations() { return { matterId, heads: [], bindings: [] } },
  })
  ctx.tools.register(probeTool(defineTool, 'case_bind_probe', async (exec) => {
    await ctx.get('patentCasePolicy').bindSession(exec.agent, { workspaceRoot: workspace, matterId })
    return 'bound'
  }))
  ctx.tools.register(probeTool(defineTool, 'patent_readonly_probe', async () => 'read-only admitted'))
  ctx.tools.register(probeTool(defineTool, 'patent_legacy_writer_probe', async () => 'legacy writer executed'))
  ctx.tools.register(probeTool(defineTool, 'patent_undeclared_probe', async () => 'undeclared executed'))
  ctx.inject(['patentCasePolicy'], (scope) => {
    scope.effect(() => {
      const policy = scope.get('patentCasePolicy')
      const declarations = [
        { name: 'case_bind_probe', owner: 'snapshot-fixture', category: 'coordination', caseAccess: 'none', baseRevisionMode: 'none' },
        { name: 'patent_readonly_probe', owner: 'snapshot-fixture', category: 'read-only', caseAccess: 'none', baseRevisionMode: 'none' },
        { name: 'patent_legacy_writer_probe', owner: 'snapshot-fixture', category: 'explicit-deny', caseAccess: 'write', baseRevisionMode: 'none', denyReason: '旧路径直接写入案卷目录，未接入受管作用域' },
      ]
      const disposers = declarations.map(declaration => policy.registerManagedToolDeclaration(declaration))
      return () => { for (const dispose of disposers.reverse()) dispose() }
    }, 'snapshot-fixture: managed declarations')
  })
}
