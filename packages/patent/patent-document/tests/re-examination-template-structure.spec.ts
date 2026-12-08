/**
 * 复审请求书模板的结构防线：四节 h2 结构与示例一致；ground-2 无内容时，
 * 「（二）针对……理由 2」的标题与段落一并折叠，成品不留空标题——
 * 复审只回应一条驳回理由时，模板的固定第二节标题最容易漏进交付物。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderPatentDocument } from '@deepseek-ai/dsh-patent-document'
import { unusedSubprocess } from './helpers.ts'

const TEMPLATE_DIR = join(import.meta.dirname, '../assets/templates/patent/re-examination-request')

/** 抽取 `<h2>…</h2>` 的小节标题，保持文档顺序。 */
function sectionsOf(file: string): string[] {
  const html = readFileSync(join(TEMPLATE_DIR, file), 'utf8')
  return [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(match => (match[1] ?? '').trim())
}

/** 用给定字段渲染一份复审请求书 HTML（不产出 PDF）。 */
async function render(fields: Record<string, string>): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 're-exam-'))
  try {
    const result = await renderPatentDocument(
      {
        template: 're-examination-request',
        outputName: 'tmp-re-exam',
        outputDir: dir,
        format: 'html',
        templateDraft: { fields, sections: [] },
      },
      dir,
      { subprocess: unusedSubprocess() },
    )
    expect(existsSync(result.htmlPath)).toBe(true)
    return readFileSync(result.htmlPath, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('re-examination-request 模板结构', () => {
  it('template 与 example 都是四节 h2 结构，编号一~四连续', () => {
    const template = sectionsOf('assets/template.html')
    expect(template.map(section => section.slice(0, 1))).toEqual(['一', '二', '三', '四'])
    expect(sectionsOf('example.html')).toEqual(template)
  })

  it('只有一条驳回理由时，不渲染「理由 2」的空标题与段落', async () => {
    const html = await render({ 'meta-title': '测试申请', 'ground-1': '针对理由一的回应' })
    expect(html).toContain('针对理由一的回应')
    expect(html).not.toContain('理由 2')
  })

  it('提供第二条理由时，标题与内容都保留', async () => {
    const html = await render({
      'meta-title': '测试申请',
      'ground-1': '针对理由一的回应',
      'ground-2': '针对理由二的回应',
    })
    expect(html).toContain('理由 2')
    expect(html).toContain('针对理由二的回应')
  })
})
