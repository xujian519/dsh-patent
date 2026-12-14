/**
 * Keep rendered patent documents inside the mechanical rules that 对外文书 must satisfy:
 * section numbering unique and ascending, no internal working records (a heading carrying an
 * internal-work term, or body text carrying one), and evidence ids the body cites and the evidence
 * list registers covering each other.
 *
 * The `invalidation-opinion` template's `references/conventions.md` and `references/checklist.md`
 * state these rules; this gate gives them an executable entry point, and applies the checks to every
 * template's examples, so a template whose references do not state the rules still has to ship a
 * compliant example. The render pipeline reports the same checks as warnings (the
 * `documentCompliance` module), so a produced artifact and the shipped template examples can be
 * rechecked offline without rendering again.
 *
 * With no arguments it checks every template's `example.html`, which keeps the shipped examples
 * honest. With path arguments it checks those files, which is how a produced document is rechecked.
 *
 * A file's scope — 对外文书 or internal record — comes from the template directory it lies in: the
 * shipped examples sit at `<templateRoot>/<template>/example.html`, and a produced document
 * rechecked from `assets/templates/patent/<template>/` lands in the same place. A file outside that
 * layout is checked as an 对外文书, which is the pipeline's own default for a template the manifest
 * does not list as an internal records template. The evidence cross-check runs in both scopes.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { checkDocumentCompliance, isInternalRecordTemplate } from '@deepseek-ai/dsh-patent-document'
import { rootArg } from './gate-root-arg.ts'
import type { ComplianceScope } from '@deepseek-ai/dsh-patent-document'

/** Shipped patent template root, relative to the repository root. */
export const TEMPLATE_ROOT = 'packages/patent/patent-document/assets/templates/patent'

/**
 * Collect each template directory's `example.html`, the default check targets.
 * @param templateRoot - absolute path of the shipped template root.
 * @returns absolute paths of the example documents, ordered by template directory name.
 */
export function collectTemplateExamples(templateRoot: string): string[] {
  if (!existsSync(templateRoot)) return []
  return readdirSync(templateRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(templateRoot, entry.name, 'example.html'))
    .filter(file => existsSync(file))
    .sort()
}

/**
 * Check that the shipped template corpus is present before any example is checked.
 *
 * A renamed template root or a template directory that lost its `example.html`
 * used to leave the gate with nothing to check, which read as a pass.
 * @param templateRoot - absolute path of the shipped template root.
 * @returns one message per missing piece; empty when the corpus is complete.
 */
export function templateCorpusProblems(templateRoot: string): string[] {
  if (!existsSync(templateRoot)) return [`模板根不存在: ${templateRoot}`]
  const problems = readdirSync(templateRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => !existsSync(join(templateRoot, name, 'example.html')))
    .sort()
    .map(name => `${name}：模板目录缺少 example.html`)
  if (collectTemplateExamples(templateRoot).length === 0) problems.push(`${templateRoot}：没有可检查的文书样例`)
  return problems
}

/**
 * Check the given documents for compliance problems.
 * @param files - absolute paths of the documents to check.
 * @returns one message per problem; empty when every document passes.
 */
export function documentOutputProblems(files: readonly string[]): string[] {
  const problems: string[] = []
  for (const file of files) {
    if (!existsSync(file)) {
      problems.push(`文件不存在: ${file}`)
      continue
    }
    for (const issue of checkDocumentCompliance(readFileSync(file, 'utf8'), scopeOf(file))) {
      problems.push(`${file}: [${issue.rule}] ${issue.message}`)
    }
  }
  return problems
}

/**
 * 文书所在模板目录决定检查范围：目录名是内部记录模板名时按内部记录检查。
 * @param file - 文书绝对路径。
 * @returns 该文书适用的检查范围。
 */
function scopeOf(file: string): ComplianceScope {
  return isInternalRecordTemplate(basename(dirname(file))) ? 'internal-record' : 'external-filing'
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const root = rootArg(argv, resolve(import.meta.dirname, '..'))
  const args = argv.filter((arg, index) => arg !== '--root' && argv[index - 1] !== '--root')
  const templateRoot = resolve(root, TEMPLATE_ROOT)
  const corpus = args.length > 0 ? [] : templateCorpusProblems(templateRoot)
  if (corpus.length > 0) {
    console.error('verify-patent-document-output failed:\n')
    for (const problem of corpus) console.error(`  ${problem}`)
    console.error('\n随包模板必须每个目录都带 example.html：样例是这些规则的唯一执行证据，缺样例即没有可检查的文书。')
    process.exit(1)
  }
  const files = args.length > 0
    ? args.map(arg => resolve(arg))
    : collectTemplateExamples(templateRoot)
  if (files.length === 0) {
    console.error('verify-patent-document-output failed:\n\n  没有可检查的文书样例')
    process.exit(1)
  }
  const problems = documentOutputProblems(files)
  if (problems.length > 0) {
    console.error('verify-patent-document-output failed:\n')
    for (const problem of problems) console.error(`  ${problem}`)
    console.error('\n章节标题随节内容一起给出：传给的节会替换骨架的整个内层（含章节标题本身）。内部工作记录写入案卷内部文件。证据编号两侧共用同一写法：正文引用的编号必须已登记，登记的编号必须被引用。')
    process.exit(1)
  }
  console.log(`verify-patent-document-output: ${files.length} 份文书通过章节编号、内部章节与证据编号检查。`)
}
