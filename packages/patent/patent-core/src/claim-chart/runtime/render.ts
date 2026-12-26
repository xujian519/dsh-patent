/**
 * Claim-chart Markdown rendering: the gap list, disclaimer, and per-element
 * mapping table a host writes beside the persisted JSON chart.
 * @module @deepseek-ai/dsh-patent-core/claim-chart/runtime/render
 */

import type { ClaimChart } from '../protocol/types.ts'

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

/**
 * 渲染 claim chart 的 Markdown 交付物（gap list + 免责声明 + 逐要素映射表）。
 * @param chart - 待渲染的 ClaimChart。
 * @returns Markdown 文本。
 */
export function renderChartMarkdown(chart: ClaimChart): string {
  const byId = new Map(chart.elements.map(el => [el.id, el]))
  const lines: string[] = []
  lines.push(`# 权利要求对照表（Claim Chart）— ${chart.mode}`, '')
  lines.push(`> ${chart.draftNotice}`, '')
  lines.push('## Gap List（优先处理）', '')
  if (chart.gaps.length === 0) {
    lines.push('（无缺口：全部要素均有证据映射）', '')
  } else {
    for (const g of chart.gaps) {
      const el = byId.get(g.elementId)
      lines.push(`- [ ] \`${g.elementId}\` ${el?.text ?? ''} → ${g.targetId}（${g.kind}）：${g.suggestion}`)
    }
    lines.push('')
  }
  lines.push('## 逐要素映射表', '')
  lines.push('| # | Element | 目标特征/证据 | Evidence (pin-cite) | Mapping | Verified |', '|---|---|---|---|---|---|')
  for (const r of chart.rows) {
    const el = byId.get(r.elementId)
    lines.push(
      `| ${r.elementId} | ${escapeCell(el?.text ?? '')} | ${escapeCell(r.quote)} | ${escapeCell(r.pinCite)} | ${r.mapping} | ${r.verified ? '✓' : '☐'} |`,
    )
  }
  if (chart.claims.length > 0) {
    lines.push('', '## 权利要求引用关系', '')
    lines.push('| 权利要求 | 类型 | 引用 |', '|---|---|---|')
    for (const claim of chart.claims) {
      lines.push(
        `| ${claim.claimNo} | ${claim.claimType === 'dependent' ? '从属' : '独立'} | ${claim.refersTo.join('、') || '—'} |`,
      )
    }
  }
  return lines.join('\n')
}
