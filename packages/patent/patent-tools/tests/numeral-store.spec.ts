import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  allocateNumerals,
  DEFAULT_FIGURE_NUMERALS_RELATIVE_PATH,
  FIGURE_NUMERAL_STORE_VERSION,
  figureNumeralStore,
  loadNumerals,
  mergeNumerals,
  NumeralAllocationError,
  numeralAllocationDigest,
} from '../src/figure/numeral-store.ts'

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-numeral-store-'))
  file = join(dir, 'figure-numerals.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('numeral store constants', () => {
  it('默认路径与版本固定', () => {
    expect(DEFAULT_FIGURE_NUMERALS_RELATIVE_PATH).toBe('.sati/figure-numerals.json')
    expect(FIGURE_NUMERAL_STORE_VERSION).toBe(1)
  })
})

describe('loadNumerals', () => {
  it('文件不存在时返回空表', async () => {
    await expect(loadNumerals(file, 'CN2024-0001')).resolves.toEqual([])
  })

  it('作用域不存在时返回空表', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    await expect(loadNumerals(file, 'scope-b')).resolves.toEqual([])
  })

  it('读回已写入的标号', async () => {
    await mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
      { componentId: 'cover', label: '盖板', numeral: '20' },
    ])
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([
      { componentId: 'shell', label: '壳体', numeral: '10' },
      { componentId: 'cover', label: '盖板', numeral: '20' },
    ])
  })
})

describe('mergeNumerals', () => {
  it('首次写入后按标号数值升序落盘', async () => {
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'c', label: '丙', numeral: '20' },
      { componentId: 'a', label: '甲', numeral: '2' },
      { componentId: 'b', label: '乙', numeral: '10' },
    ])

    expect(conflicts).toEqual([])
    expect(merged.map(item => item.numeral)).toEqual(['2', '10', '20'])
    const raw = JSON.parse(await readFile(file, 'utf8')) as { version: number; entries: unknown[] }
    expect(raw.version).toBe(FIGURE_NUMERAL_STORE_VERSION)
    expect(raw.entries).toHaveLength(1)
  })

  it('同号重复写入不产生冲突也不重复', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])

    expect(conflicts).toEqual([])
    expect(merged).toEqual([{ componentId: 'shell', label: '壳体', numeral: '10' }])
  })

  it('异号时保留表内旧号并报告冲突', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '外壳', numeral: '30' },
    ])

    expect(conflicts).toEqual([{ componentId: 'shell', kept: '10', dropped: '30' }])
    expect(merged).toEqual([{ componentId: 'shell', label: '壳体', numeral: '10' }])
  })

  it('新组件追加到既有表', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'cover', label: '盖板', numeral: '20' },
    ])

    expect(merged.map(item => item.componentId)).toEqual(['shell', 'cover'])
  })

  it('空组件标识被跳过', async () => {
    const { merged } = await mergeNumerals(file, 'scope-a', [
      { componentId: '  ', label: '空', numeral: '10' },
    ])

    expect(merged).toEqual([])
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([])
  })

  it('不同作用域互不影响', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    await mergeNumerals(file, 'scope-b', [{ componentId: 'shell', label: '壳体', numeral: '50' }])

    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])
    await expect(loadNumerals(file, 'scope-b')).resolves.toEqual([
      { componentId: 'shell', label: '壳体', numeral: '50' },
    ])
  })

  it('并发合并同一文件时不丢条目', async () => {
    await Promise.all([
      mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }]),
      mergeNumerals(file, 'scope-a', [{ componentId: 'cover', label: '盖板', numeral: '20' }]),
      mergeNumerals(file, 'scope-a', [{ componentId: 'spring', label: '弹簧', numeral: '30' }]),
    ])

    const stored = await loadNumerals(file, 'scope-a')
    expect(stored.map(item => item.componentId).sort()).toEqual(['cover', 'shell', 'spring'])
  })

  it('损坏的标号表按空表处理并仍可写入', async () => {
    await writeFile(file, '{ not json', 'utf8')
    const { merged } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])

    expect(merged).toHaveLength(1)
    await expect(loadNumerals(file, 'scope-a')).resolves.toHaveLength(1)
  })

  it('结构不符的作用域条目被忽略', async () => {
    await writeFile(file, JSON.stringify({
      version: FIGURE_NUMERAL_STORE_VERSION,
      updatedAt: new Date().toISOString(),
      entries: [{ scope: 'scope-a', numerals: [{ componentId: 1, label: '壳体', numeral: '10' }] }],
    }), 'utf8')

    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([])
  })

  it('条目不是对象、作用域不是字符串或标号表不是数组时整条被忽略', async () => {
    await writeFile(file, JSON.stringify({
      version: FIGURE_NUMERAL_STORE_VERSION,
      updatedAt: new Date().toISOString(),
      entries: [
        'not-an-entry',
        null,
        { scope: 1, numerals: [] },
        { scope: 'scope-a', numerals: 'not-an-array' },
        { scope: 'scope-b', numerals: [null] },
        { scope: 'scope-c', numerals: ['x'] },
        { scope: 'scope-d', numerals: [{ componentId: 'shell', label: 1, numeral: '10' }] },
        { scope: 'scope-e', numerals: [{ componentId: 'shell', label: '壳体', numeral: 1 }] },
      ],
    }), 'utf8')

    for (const scope of ['scope-a', 'scope-b', 'scope-c', 'scope-d', 'scope-e']) {
      await expect(loadNumerals(file, scope)).resolves.toEqual([])
    }
  })

  it('组件 id 找不到但标签相同时按标签对齐同一部件', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [
      { componentId: '壳体', label: '壳体', numeral: '99' },
    ])

    expect(conflicts).toEqual([{ componentId: 'shell', kept: '10', dropped: '99' }])
    expect(merged).toEqual([{ componentId: 'shell', label: '壳体', numeral: '10' }])
  })

  it('表内历史重复标号不影响后续合并且仍按已有归属拒绝争用', async () => {
    await figureNumeralStore.save(file, [{
      scope: 'scope-a',
      numerals: [
        { componentId: 'shell', label: '壳体', numeral: '10' },
        { componentId: 'cover', label: '盖板', numeral: '10' },
      ],
    }])
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'bolt', label: '螺栓', numeral: '10' },
    ])

    expect(conflicts).toEqual([{ componentId: 'bolt', kept: '10', dropped: '10' }])
    expect(merged.map(item => item.componentId)).toEqual(['shell', 'cover'])
  })

  it('不同部件争用同一标号时保留已有归属并记冲突', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'cover', label: '盖板', numeral: '10' },
    ])

    expect(conflicts).toEqual([{ componentId: 'cover', kept: '10', dropped: '10' }])
    expect(merged).toEqual([{ componentId: 'shell', label: '壳体', numeral: '10' }])
  })

  it('组件 id 与标签都不同时新增一条', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'cover', label: '盖板', numeral: '20' },
    ])

    expect(merged.map(item => item.componentId)).toEqual(['shell', 'cover'])
  })

  it('旧版 v1 文件没有位置字段时照常读取', async () => {
    await writeFile(file, JSON.stringify({
      version: FIGURE_NUMERAL_STORE_VERSION,
      updatedAt: new Date().toISOString(),
      entries: [{ scope: 'scope-a', numerals: [{ componentId: 'shell', label: '壳体', numeral: '10' }] }],
    }), 'utf8')
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])
    expect(FIGURE_NUMERAL_STORE_VERSION).toBe(1)
  })

  it('位置字段读写后保留', async () => {
    await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [2],
      specParagraphs: ['[0012]'],
      claimNumbers: [1],
    }])
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [2],
      specParagraphs: ['[0012]'],
      claimNumbers: [1],
    }])
  })

  it('同号合并位置字段：并集、去重、排序', async () => {
    await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [2, 1],
      specParagraphs: ['[0013]'],
      claimNumbers: [2],
    }])
    const { merged } = await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [3, 2],
      specParagraphs: ['[0011]', '[0013]'],
      claimNumbers: [1, 2],
    }])
    expect(merged).toEqual([{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [1, 2, 3],
      specParagraphs: ['[0011]', '[0013]'],
      claimNumbers: [1, 2],
    }])
  })

  it('表内条目没有位置字段时补写本次字段', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const { merged } = await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [2],
      specParagraphs: ['[0010]'],
      claimNumbers: [3],
    }])
    expect(merged[0]).toMatchObject({ figureNumbers: [2], specParagraphs: ['[0010]'], claimNumbers: [3] })
  })

  it('再次写入不带位置字段时保留表内记录', async () => {
    await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [1],
      specParagraphs: ['[0008]'],
      claimNumbers: [1],
    }])
    const { merged } = await mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])
    expect(merged[0]).toMatchObject({ figureNumbers: [1], specParagraphs: ['[0008]'], claimNumbers: [1] })
  })

  it('冲突时保留旧号与旧位置记录', async () => {
    await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [1],
      specParagraphs: ['[0008]'],
      claimNumbers: [1],
    }])
    const { merged, conflicts } = await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '30',
      figureNumbers: [2],
      specParagraphs: ['[0009]'],
      claimNumbers: [2],
    }])
    expect(conflicts).toEqual([{ componentId: 'shell', kept: '10', dropped: '30' }])
    expect(merged[0]).toMatchObject({ numeral: '10', figureNumbers: [1], specParagraphs: ['[0008]'], claimNumbers: [1] })
  })

  it('位置字段形状非法时该条目被忽略', async () => {
    await writeFile(file, JSON.stringify({
      version: FIGURE_NUMERAL_STORE_VERSION,
      updatedAt: new Date().toISOString(),
      entries: [
        { scope: 'scope-a', numerals: [{ componentId: 'a', label: '甲', numeral: '1', figureNumbers: 'x' }] },
        { scope: 'scope-b', numerals: [{ componentId: 'b', label: '乙', numeral: '2', figureNumbers: [1, '2'] }] },
        { scope: 'scope-c', numerals: [{ componentId: 'c', label: '丙', numeral: '3', specParagraphs: [1] }] },
        { scope: 'scope-d', numerals: [{ componentId: 'd', label: '丁', numeral: '4', claimNumbers: [null] }] },
      ],
    }), 'utf8')
    for (const scope of ['scope-a', 'scope-b', 'scope-c', 'scope-d']) {
      await expect(loadNumerals(file, scope)).resolves.toEqual([])
    }
  })

  it('写入失败时队列仍释放，后续调用不被阻塞', async () => {
    const blocked = join(dir, 'as-directory')
    await mkdir(blocked)

    await expect(mergeNumerals(blocked, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])).rejects.toThrow()
    await expect(mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ])).resolves.toMatchObject({ merged: [{ componentId: 'shell' }] })
  })

  it('存储原语的 upsert 按作用域覆盖并按作用域排序', async () => {
    await figureNumeralStore.upsert(file, { scope: 'zeta', numerals: [] })
    await figureNumeralStore.upsert(file, { scope: 'alpha', numerals: [] })
    await figureNumeralStore.upsert(file, { scope: 'zeta', numerals: [
      { componentId: 'shell', label: '壳体', numeral: '10' },
    ] })

    const raw = JSON.parse(await readFile(file, 'utf8')) as { entries: { scope: string; numerals: unknown[] }[] }
    expect(raw.entries.map(entry => entry.scope)).toEqual(['alpha', 'zeta'])
    expect(raw.entries[1]?.numerals).toHaveLength(1)
  })
})

describe('allocateNumerals', () => {
  it('新组件从系列起点分配、提交并返回稳定摘要', async () => {
    const first = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
      { componentId: 'cover', label: '盖板' },
    ])

    expect(first.assignments).toEqual([
      { id: 'shell', numeral: '100' },
      { id: 'cover', numeral: '102' },
    ])
    expect(first.entries).toEqual([
      { componentId: 'shell', label: '壳体', numeral: '100' },
      { componentId: 'cover', label: '盖板', numeral: '102' },
    ])
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/u)
    expect(first.digest).toBe(numeralAllocationDigest('scope-a', first.entries))
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual(first.entries)

    const second = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
      { componentId: 'cover', label: '盖板' },
    ])
    expect(second.assignments).toEqual(first.assignments)
    expect(second.digest).toBe(first.digest)
    expect(numeralAllocationDigest('scope-b', first.entries)).not.toBe(first.digest)
  })

  it('沿用表内已有标号，新部件取空闲号', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
      { componentId: 'cover', label: '盖板' },
    ])

    expect(result.assignments).toEqual([
      { id: 'shell', numeral: '10' },
      { id: 'cover', numeral: '100' },
    ])
  })

  it('组件 id 不同但标签唯一时按标签沿用旧号', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'label-1', label: '壳体' },
    ])

    expect(result.assignments).toEqual([{ id: 'label-1', numeral: '10' }])
    expect(result.entries).toEqual([{ componentId: 'shell', label: '壳体', numeral: '10' }])
  })

  it('同一条旧记录只被一个组件认领', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '外壳' },
      { componentId: 'cover', label: '壳体' },
    ])

    expect(result.assignments).toEqual([
      { id: 'shell', numeral: '10' },
      { id: 'cover', numeral: '100' },
    ])
    expect(result.entries).toEqual([
      { componentId: 'shell', label: '壳体', numeral: '10' },
      { componentId: 'cover', label: '壳体', numeral: '100' },
    ])
  })

  it('同名条目不止一条时不按标签对齐', async () => {
    // 直接落盘以绕过合并的标签对齐，构造一条同名但不唯一的旧表。
    await figureNumeralStore.save(file, [{
      scope: 'scope-a',
      numerals: [
        { componentId: 'a', label: '壳体', numeral: '10' },
        { componentId: 'b', label: '壳体', numeral: '20' },
      ],
    }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'c', label: '壳体' },
    ])

    expect(result.assignments).toEqual([{ id: 'c', numeral: '100' }])
    expect(result.entries.map(item => item.componentId)).toEqual(['a', 'b', 'c'])
  })

  it('显式标号提交到表内并保留其它位置字段', async () => {
    await mergeNumerals(file, 'scope-a', [{
      componentId: 'shell',
      label: '壳体',
      numeral: '10',
      figureNumbers: [1],
    }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', explicit: '30' },
    ])

    expect(result.assignments).toEqual([{ id: 'shell', numeral: '30' }])
    expect(result.entries).toEqual([{
      componentId: 'shell',
      label: '壳体',
      numeral: '30',
      figureNumbers: [1],
    }])
  })

  it('显式标号与已有号相同时不报冲突', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '10' }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', explicit: ' 10 ' },
    ])

    expect(result.assignments).toEqual([{ id: 'shell', numeral: '10' }])
  })

  it('表内同一标号属于两个部件时失败', async () => {
    await figureNumeralStore.save(file, [{
      scope: 'scope-a',
      numerals: [
        { componentId: 'shell', label: '壳体', numeral: '10' },
        { componentId: 'cover', label: '盖板', numeral: '10' },
      ],
    }])
    await expect(allocateNumerals(file, 'scope-a', [
      { componentId: 'bolt', label: '螺栓' },
    ])).rejects.toMatchObject({ code: 'numeral_conflict' })
  })

  it('显式标号不能占用其他图的保留号', async () => {
    await expect(allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', explicit: '100' },
    ], { reserved: ['100'] })).rejects.toMatchObject({ code: 'numeral_conflict' })
  })

  it('本部件旧号出现在保留号里时仍可沿用', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'shell', label: '壳体', numeral: '100' }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', explicit: '100' },
    ], { reserved: ['100'] })

    expect(result.assignments).toEqual([{ id: 'shell', numeral: '100' }])
  })

  it('候选标号是保留号时改派空闲号', async () => {
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
    ], { reserved: ['60'], preferred: { shell: '60' } })

    expect(result.assignments).toEqual([{ id: 'shell', numeral: '100' }])
  })

  it('显式标号被其它部件占用时失败', async () => {
    await mergeNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', numeral: '10' },
      { componentId: 'cover', label: '盖板', numeral: '20' },
    ])
    await expect(allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', explicit: '20' },
    ])).rejects.toBeInstanceOf(NumeralAllocationError)
  })

  it('显式标号为空时失败', async () => {
    await expect(allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体', explicit: '  ' },
    ])).rejects.toMatchObject({ code: 'numeral_conflict' })
  })

  it('组件 id 重复时失败且不写入', async () => {
    await expect(allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
      { componentId: 'shell', label: '盖板' },
    ])).rejects.toMatchObject({ code: 'numeral_conflict' })
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([])
  })

  it('候选标号空闲时采用，被占用或为空时改派', async () => {
    await mergeNumerals(file, 'scope-a', [{ componentId: 'spring', label: '弹簧', numeral: '50' }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
      { componentId: 'cover', label: '盖板' },
      { componentId: 'bolt', label: '螺栓' },
    ], {
      preferred: { shell: '60', cover: '50', bolt: ' ' },
    })

    expect(result.assignments).toEqual([
      { id: 'shell', numeral: '60' },
      { id: 'cover', numeral: '100' },
      { id: 'bolt', numeral: '102' },
    ])
  })

  it('跳过空标签与已占用号，显式步进生效', async () => {
    await figureNumeralStore.save(file, [{
      scope: 'scope-a',
      numerals: [
        { componentId: 'a', label: '', numeral: '10' },
        { componentId: 'b', label: '乙', numeral: '11' },
      ],
    }])
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'c', label: '' },
      { componentId: 'd', label: '丁' },
    ], { numeralStep: 5 })

    expect(result.assignments).toEqual([
      { id: 'c', numeral: '100' },
      { id: 'd', numeral: '105' },
    ])
  })

  it('额外占用号不进入自动分配', async () => {
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
    ], { reserved: ['100'] })

    expect(result.assignments).toEqual([{ id: 'shell', numeral: '102' }])
  })

  it('系列起点非法时抛出 DotBuildError 且不写入', async () => {
    await expect(allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
    ], { numeralStart: 0 })).rejects.toThrow(/标号起点/u)
    await expect(loadNumerals(file, 'scope-a')).resolves.toEqual([])
  })

  it('损坏的标号表先备份再分配', async () => {
    await writeFile(file, '{ not json', 'utf8')
    const result = await allocateNumerals(file, 'scope-a', [
      { componentId: 'shell', label: '壳体' },
    ])

    expect(result.assignments).toEqual([{ id: 'shell', numeral: '100' }])
    const backups = (await readdir(dir)).filter(name => name.includes('.corrupt-'))
    expect(backups).toHaveLength(1)
  })

  it('锁被存活进程占用时分配失败', async () => {
    await writeFile(`${file}.lock`, `${process.pid}\n`, 'utf8')
    try {
      await expect(allocateNumerals(file, 'scope-a', [
        { componentId: 'shell', label: '壳体' },
      ])).rejects.toMatchObject({ code: 'FILE_LOCK_TIMEOUT' })
    } finally {
      await rm(`${file}.lock`, { force: true })
    }
  }, 15_000)
})
