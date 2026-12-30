import { describe, expect, it } from 'vitest'
import {
  checkBackgroundCitations,
  checkEffectComparison,
  checkSequenceListing,
  checkTermConsistency,
  checkTextMedia,
  checkUtilityModelFigureContent,
  checkUtilityModelSubjectMatter,
  evaluateUtilityModelFigureContent,
  evaluateUtilityModelFigureContents,
} from '../src/tool/spec-description-extras.ts'

/** 组合一段带指定小节正文的说明书文本。 */
function spec(background: string, summary = '', embodiment = ''): string {
  return [
    '## 技术领域',
    '本发明涉及检测技术领域。',
    '## 背景技术',
    background,
    '## 发明内容',
    summary,
    '## 具体实施方式',
    embodiment || '实施例1：本实施例提供一种检测装置。',
  ].join('\n')
}

describe('checkBackgroundCitations', () => {
  it('完整专利引证不报，缺国别/号/日期逐项报', () => {
    expect(checkBackgroundCitations(spec('对比文件1（CN1234567A，2020年1月1日公开）公开了一种装置。'))).toEqual([])
    const missing = checkBackgroundCitations(spec('对比文件1公开了一种装置。'))
    expect(missing).toHaveLength(1)
    expect(missing[0]?.message).toContain('国别')
    expect(missing[0]?.message).toContain('公开号/专利号')
    expect(missing[0]?.message).toContain('公开日/公告日')
  })

  it('非专利文献缺出处时 warning，给出书名不报', () => {
    expect(checkBackgroundCitations(spec('期刊论文指出该结构存在缺陷。'))[0]?.message).toContain('未注明出处')
    expect(checkBackgroundCitations(spec('期刊《检测技术》指出该结构存在缺陷。'))).toEqual([])
    expect(checkBackgroundCitations(spec('《检测技术手册》指出该结构存在缺陷。'))).toEqual([])
  })

  it('标准只在给出标准号或代号时才算引证', () => {
    expect(checkBackgroundCitations(spec('本发明符合国家标准的要求。'))).toEqual([])
    expect(checkBackgroundCitations(spec('本发明符合国家标准 GB/T 1234—2016 的要求。'))).toEqual([])
    expect(checkBackgroundCitations(spec('本发明符合标准号 GB/T 1234 的要求。'))).toEqual([])
  })

  it('没有引证句或没有背景技术时不报', () => {
    expect(checkBackgroundCitations(spec('现有技术存在精度不足的问题。'))).toEqual([])
    expect(checkBackgroundCitations('## 技术领域\n检测。')).toEqual([])
  })
})

describe('checkEffectComparison', () => {
  it('有益效果缺少对比对象时 warning', () => {
    const violations = checkEffectComparison(spec('', '有益效果：提高检测精度，降低误报率。'))
    expect(violations[0]?.rule).toBe('effect_prior_art_comparison')
  })

  it('有对比对象或效果过短时不报', () => {
    expect(checkEffectComparison(spec('', '有益效果：相比现有技术，检测精度提高 20%。'))).toEqual([])
    expect(checkEffectComparison(spec('', '有益效果：精度高。'))).toEqual([])
    expect(checkEffectComparison(spec('', '本发明提供一种装置。'))).toEqual([])
  })
})

describe('checkSequenceListing', () => {
  it('出现序列但没有序列表时 warning', () => {
    const violations = checkSequenceListing(spec('', '本发明使用 SEQ ID NO: 1 所示序列。'))
    expect(violations[0]?.rule).toBe('sequence_listing')
  })

  it('提及序列表或没有序列时不报', () => {
    expect(checkSequenceListing(spec('', '序列见独立序列表 SEQ ID NO: 1。'))).toEqual([])
    expect(checkSequenceListing(spec('', '本发明不使用生物序列。'))).toEqual([])
  })
})

describe('checkTextMedia', () => {
  it('正文图片报 error', () => {
    const violations = checkTextMedia(spec('', '结构见 ![图1](fig1.png)。'))
    expect(violations.find(violation => violation.rule === 'image_in_text')?.severity).toBe('error')
  })

  it('表格在具体实施方式之外时 warning，在具体实施方式内不报', () => {
    const outside = checkTextMedia(spec('| 参数 | 值 |\n| --- | --- |\n| a | 1 |'))
    expect(outside.find(violation => violation.rule === 'table_outside_embodiment')?.severity).toBe('warning')
    const inside = checkTextMedia(spec('', '', '| 参数 | 值 |\n| --- | --- |\n| a | 1 |'))
    expect(inside).toEqual([])
  })
})

describe('checkTermConsistency', () => {
  it('同一标号对应多个名称、同一名称对应多个标号时 warning', () => {
    const ref = checkTermConsistency('壳体（1）与底座（1）连接。')
    expect(ref[0]?.message).toContain('标记 1 对应多个部件名')
    const name = checkTermConsistency('壳体（1）与壳体（2）连接。')
    expect(name[0]?.message).toContain('部件「壳体」使用了多个附图标记')
  })

  it('重复使用同一组名称与标号、或程序性标号时不报', () => {
    expect(checkTermConsistency('壳体（1）设置于底座（2），壳体（1）与底座（2）连接。')).toEqual([])
    expect(checkTermConsistency('实施例（1）与实施例（2）。')).toEqual([])
  })

  it('裸标号同样参与同物同号与同号异物', () => {
    expect(checkTermConsistency('壳体1与底座1连接。')[0]?.message).toContain('标记 1 对应多个部件名')
    expect(checkTermConsistency('壳体1与壳体2连接。')[0]?.message).toContain('部件「壳体」使用了多个附图标记')
    expect(checkTermConsistency('壳体1与底座2连接，壳体1与底座2固定。')).toEqual([])
  })

  it('数值、单位与程序性编号不参与一致性比较', () => {
    expect(checkTermConsistency('压力为5 MPa，含量为100%，实施例1，图2，步骤S1，权利要求1，轴承6205。')).toEqual([])
  })
})

describe('checkUtilityModelFigureContent', () => {
  const text = '## 附图说明\n图1为现有技术结构图。\n图2为性能曲线图。'

  it('无结构化分析时图名只作线索：不直接报违法，返回未评估', () => {
    expect(checkUtilityModelFigureContent(text, 'utility_model')).toEqual([])
    const report = evaluateUtilityModelFigureContent(text, 'utility_model')
    expect(report.status).toBe('not_assessed')
    expect(report.violations).toEqual([])
    expect(report.notAssessed[0]?.id).toBe('figure-structure-expression')
    expect(report.notAssessed[0]?.reason).toContain('图名线索')
  })

  it('仅流程图或改名的性能图不能证明实用新型结构', () => {
    const flow = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构工艺图。',
      'utility_model',
      [{ figureNumber: 1, usable: true, figureType: 'flowchart', components: [{ refNumber: '1', name: '开始', kind: 'software' }] }],
    )
    expect(flow.status).toBe('failed')
    expect(flow.violations[0]?.rule).toBe('utility_model_figure_content')
    expect(flow.violations[0]?.message).toContain('不能证明产品的形状、构造')

    const renamedPlot = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为整体结构图。',
      'utility_model',
      [{ figureNumber: 1, usable: true, figureType: 'plot', components: [{ refNumber: '1', name: '温度', kind: 'mechanical' }] }],
    )
    expect(renamedPlot.status).toBe('failed')
    expect(renamedPlot.violations[0]?.message).toContain('效果、性能')
  })

  it('识图结果缺少线稿来源证据时转人工，不因组件证据齐全直接放行', () => {
    const circuit = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为电路图。',
      'utility_model',
      [{
        figureNumber: 1,
        usable: true,
        figureType: 'electrical.circuit',
        components: [{ refNumber: '1', name: '电源', kind: 'electrical' }],
        connections: [{ source: '1', target: '2', kind: 'electrical' }],
      }],
    )
    expect(circuit.status).toBe('not_assessed')
    expect(circuit.violations).toEqual([])
    expect(circuit.notAssessed[0]?.reason).toContain('缺少线稿来源证据')

    const mixed = '## 附图说明\n图1为温度变化曲线图。\n图2为压力容器结构图。'
    const withEvidence = evaluateUtilityModelFigureContent(mixed, 'utility_model', [
      { figureNumber: 1, usable: true, figureType: 'plot', components: [{ refNumber: '1', name: '温度', kind: 'mechanical' }] },
      { figureNumber: 2, usable: true, figureType: 'cross_section', components: [{ refNumber: '2', name: '壳体', kind: 'mechanical' }] },
    ])
    expect(withEvidence.status).toBe('failed')
  })

  it('结构图型缺证据时未评估，不伪造确定性违法结论', () => {
    const missing = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为整体结构图。',
      'utility_model',
      [{ figureNumber: 1, usable: true, figureType: 'mechanical.section', components: [] }],
    )
    expect(missing.status).toBe('not_assessed')
    expect(missing.violations).toEqual([])
    expect(missing.notAssessed[0]?.blocking).toBe(true)
    expect(missing.notAssessed[0]?.reason).toContain('缺少组件、视图或关系证据')
  })

  it('发明或没有附图说明时不检查', () => {
    expect(checkUtilityModelFigureContent(text, 'invention')).toEqual([])
    expect(evaluateUtilityModelFigureContent('## 技术领域\n检测。', 'utility_model').status).toBe('not_applicable')
  })

  it('无图型时从组件或连接推断结构，并处理缺字段与不可用分析', () => {
    const inferredByComponent = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{ figureNumber: 1, usable: true, components: [{ refNumber: '1', kind: 'mechanical' }] }],
    )
    expect(inferredByComponent.status).toBe('not_assessed')
    expect(inferredByComponent.assessments[0]?.identity.content).toBe('structure')
    expect(inferredByComponent.notAssessed[0]?.reason).toContain('缺少线稿来源证据')

    const inferredByConnection = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{
        figureNumber: 1,
        usable: true,
        components: [{ refNumber: '1', kind: 'other' }],
        connections: [{ source: '1', target: '1', kind: 'connects' }],
      }],
    )
    expect(inferredByConnection.assessments[0]?.identity.content).toBe('structure')

    const unknown = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{
        figureNumber: 1,
        usable: true,
        components: [{ refNumber: '1' }],
        connections: [{ source: '1', target: '1', kind: 'data-flow' }],
      }],
    )
    expect(unknown.assessments[0]?.identity.content).toBe('unknown')

    const sparse = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{ figureNumber: 1, usable: true }],
    )
    expect(sparse.status).toBe('not_assessed')

    const unusable = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{ figureNumber: 1, usable: false, figureType: 'mechanical.section' }],
    )
    expect(unusable.status).toBe('not_assessed')
    expect(unusable.assessments[0]?.reason).toContain('图面分析不可用')

    const mismatchedNumber = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{ figureNumber: 2, usable: true, figureType: 'mechanical.section' }],
    )
    expect(mismatchedNumber.status).toBe('not_assessed')

    const fallbackNumber = evaluateUtilityModelFigureContent(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [{ usable: true, figureType: 'mechanical.section' }],
    )
    expect(fallbackNumber.status).toBe('not_assessed')
  })

  it('按逐图 artifact 结论汇总，空输入委托逐图分析与图名线索提示', () => {
    const entry = (overrides: Record<string, unknown> = {}) => ({
      figureNumber: 1,
      content: 'structure' as const,
      source: 'vector' as const,
      purpose: '整体结构图',
      structureStatus: 'passed' as const,
      basis: ['component:1@[0012]'],
      reason: '结构图证据齐全',
      ...overrides,
    })
    expect(evaluateUtilityModelFigureContents(text, 'invention', [entry()]).status).toBe('not_applicable')
    const empty = evaluateUtilityModelFigureContents('## 附图说明\n图1为整体结构图。', 'utility_model', [])
    expect(empty.status).toBe('not_assessed')

    const passed = evaluateUtilityModelFigureContents('## 附图说明\n图1为结构图。', 'utility_model', [entry()])
    expect(passed.status).toBe('passed')

    const failed = evaluateUtilityModelFigureContents(
      '## 附图说明\n图1为性能曲线图。',
      'utility_model',
      [entry({ structureStatus: 'failed', reason: '效果图不能证明形状构造' })],
    )
    expect(failed.status).toBe('failed')
    expect(failed.violations[0]?.message).toContain('图名线索')
    expect(failed.notAssessed[0]?.reason).toContain('效果图不能证明形状构造')

    const unassessed = evaluateUtilityModelFigureContents(
      '## 附图说明\n图1为结构图。',
      'utility_model',
      [entry({ structureStatus: 'not_assessed', reason: '缺少线稿来源证据' })],
    )
    expect(unassessed.status).toBe('not_assessed')
    expect(unassessed.notAssessed[0]?.reason).toContain('缺少线稿来源证据')
  })
})

describe('checkUtilityModelSubjectMatter', () => {
  const methodClaims = '1. 一种螺栓的制造方法，其特征在于：包括依次执行的热镦粗步骤与搓丝步骤。'
  const compositionClaims = '1. 一种润滑脂组合物，其特征在于：由基础油与稠化剂组成。'

  it('实用新型的方法主题报 error，并点出项号', () => {
    const found = checkUtilityModelSubjectMatter(methodClaims, 'utility_model')
    expect(found).toHaveLength(1)
    expect(found[0]?.rule).toBe('utility_model_method_claim')
    expect(found[0]?.severity).toBe('error')
    expect(found[0]?.message).toContain('第 1 项权利要求')
    expect(found[0]?.message).toContain('螺栓的制造方法')
  })

  it('实用新型的组合物主题报 error', () => {
    const found = checkUtilityModelSubjectMatter(compositionClaims, 'utility_model')
    expect(found[0]?.rule).toBe('utility_model_composition')
    expect(found[0]?.severity).toBe('error')
  })

  it('从属项主题读作「所述方法」时不重复报错', () => {
    const claims = [
      '1. 一种螺栓的制造方法，其特征在于：包括依次执行的热镦粗步骤与搓丝步骤。',
      '2. 根据权利要求 1 所述的方法，其特征在于：热镦粗前对坯料进行退火。',
    ].join('\n')
    const found = checkUtilityModelSubjectMatter(claims, 'utility_model')
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain('第 1 项权利要求')
  })

  it('以工艺命名的产品不误报，发明类型不检查', () => {
    expect(checkUtilityModelSubjectMatter('1. 一种用于制造螺栓的模具，其特征在于：包括上模与下模。', 'utility_model')).toEqual([])
    expect(checkUtilityModelSubjectMatter(methodClaims, 'invention')).toEqual([])
  })

  it('未给权利要求、空白权利要求或无法解析主题时不报', () => {
    expect(checkUtilityModelSubjectMatter(undefined, 'utility_model')).toEqual([])
    expect(checkUtilityModelSubjectMatter('   ', 'utility_model')).toEqual([])
    expect(checkUtilityModelSubjectMatter('权利要求书如下。', 'utility_model')).toEqual([])
    // 权项能切分但主题名称取不到（句首不是「一种」）时跳过，不误报。
    expect(checkUtilityModelSubjectMatter('1. 其特征在于：包括壳体。', 'utility_model')).toEqual([])
  })

  it('多项缺陷按权项顺序各报一条', () => {
    const claims = [methodClaims, '2. 一种螺母的制造工艺，其特征在于：包括冷镦步骤。', compositionClaims].join('\n')
    const found = checkUtilityModelSubjectMatter(claims, 'utility_model')
    expect(found.map(v => v.rule)).toEqual([
      'utility_model_method_claim',
      'utility_model_method_claim',
      'utility_model_composition',
    ])
  })
})

describe('非专利文献引证语境（F-PAT-373）', () => {
  it('技术对象中的「会议」不触发引证检查，会议论文与会议录缺出处仍报', () => {
    expect(checkBackgroundCitations(spec('现有技术的会议系统存在回声消除不彻底的问题。'))).toEqual([])
    expect(checkBackgroundCitations(spec('现有技术的会议终端存在回声消除不彻底的问题。'))).toEqual([])
    expect(checkBackgroundCitations(spec('视频会议设备难以同步音视频。'))).toEqual([])
    expect(checkBackgroundCitations(spec('会议室中的投屏设备存在时延。'))).toEqual([])
    expect(checkBackgroundCitations(spec('现有技术的会议论文指出该结构存在缺陷。'))[0]?.message).toContain('未注明出处')
    expect(checkBackgroundCitations(spec('现有技术的会议录指出该结构存在缺陷。'))[0]?.message).toContain('未注明出处')
    expect(checkBackgroundCitations(spec('会议论文《检测技术》指出该结构存在缺陷。'))).toEqual([])
    expect(checkBackgroundCitations(spec('现有技术的期刊《检测技术》指出该结构存在缺陷。'))).toEqual([])
    expect(checkBackgroundCitations(spec('现有技术的论文引用了一种检测结构。'))[0]?.message).toContain('未注明出处')
  })
})

describe('有益效果对比关系（F-PAT-372）', () => {
  it('对比度、对比剂等复词与否定对比句不消除警告', () => {
    expect(checkEffectComparison(spec('', '有益效果：本发明的图像对比度提高，检测灵敏度增强。'))[0]?.rule).toBe('effect_prior_art_comparison')
    expect(checkEffectComparison(spec('', '有益效果：加入对比剂后图像增强效果明显。'))[0]?.rule).toBe('effect_prior_art_comparison')
    expect(checkEffectComparison(spec('', '有益效果：通过图像对比增强提高了检测效果。'))[0]?.rule).toBe('effect_prior_art_comparison')
    expect(checkEffectComparison(spec('', '本发明的有益效果是：提高了检测精度，未与现有技术进行对比。'))[0]?.rule).toBe('effect_prior_art_comparison')
    expect(checkEffectComparison(spec('', '本发明的有益效果是：提高了检测精度，无需与现有技术对比。'))[0]?.rule).toBe('effect_prior_art_comparison')
  })

  it('肯定且实际的比较对象消除警告', () => {
    expect(checkEffectComparison(spec('', '有益效果：与现有技术相比，检测精度提高 20%。'))).toEqual([])
    expect(checkEffectComparison(spec('', '有益效果：相对于对比例1，检测精度提高 20%。'))).toEqual([])
    expect(checkEffectComparison(spec('', '本发明的有益效果是：与现有技术对比，误报率明显降低。'))).toEqual([])
    expect(checkEffectComparison(spec('', '本发明的有益效果是：较现有技术检测精度提高 20%。'))).toEqual([])
  })
})

describe('序列表标记语境（F-PAT-371）', () => {
  it('设备序列号等通用编号不触发序列表警告', () => {
    expect(checkSequenceListing(spec('', '每台设备具有唯一序列号，用于远程管理。'))).toEqual([])
    expect(checkSequenceListing(spec('', '软件流水号记录订单序列号字段。'))).toEqual([])
    expect(checkSequenceListing(spec('', '追溯编号与产品序列号一一对应。'))).toEqual([])
    expect(checkSequenceListing(spec('', '本发明不使用生物序列。'))).toEqual([])
  })

  it('真实序列标记仍触发序列表警告，写明独立序列表后不报', () => {
    expect(checkSequenceListing(spec('', '本发明使用 SEQ ID NO: 1 所示序列。'))[0]?.rule).toBe('sequence_listing')
    expect(checkSequenceListing(spec('', '核苷酸序列为 ATGCGTACGTTAGCGCTAGCTAGCTAG。'))[0]?.rule).toBe('sequence_listing')
    expect(checkSequenceListing(spec('', '多肽序列为 Ala-Gly-Ser-Thr-Val。'))[0]?.rule).toBe('sequence_listing')
    expect(checkSequenceListing(spec('', '序列见独立序列表，包含 SEQ ID NO: 1。'))).toEqual([])
  })
})
