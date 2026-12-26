import { expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { statSync } from 'node:fs'
import { JsonFileStore, assertSafeId, atomicWriteJson, writeImmutableText } from '../src/persist-utils.ts'
import { caseWorkflowRunsDir } from '../src/paths.ts'

it('caseWorkflowRunsDir：拼接工作流运行目录', () => {
  expect(caseWorkflowRunsDir('case-1')).toBe('data/cases/case-1/workflow-runs')
})

it('atomicWriteJson：写入失败时清理临时文件并重抛', async () => {
  // 目标路径为目录 → rename 失败 → 清理 + 重抛
  const base = mkdtempSync(join(tmpdir(), 'atomic-fail-'))
  const dir = join(base, 'target')
  mkdirSync(dir)
  try {
    await expect(atomicWriteJson(dir, 'x')).rejects.toThrow()
    expect(readdirSync(base)).toEqual(['target'])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it('JsonFileStore：非法 id 在创建目录前被拒绝', async () => {
  const base = mkdtempSync(join(tmpdir(), 'jfs-guard-'))
  const dir = join(base, 'store')
  try {
    const store = new JsonFileStore<string>(dir, raw => raw)
    await expect(store.save('../escape', 'x')).rejects.toThrow()
    expect(existsSync(dir)).toBe(false)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it('JsonFileStore：Unicode 记录 id 可写入、读取与列出', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jfs-unicode-'))
  try {
    const id = '2026-UM-006_有机肥发酵尾气冷凝回收装置__patent_disclosure_v1'
    const store = new JsonFileStore<string>(dir, raw => JSON.parse(raw) as string)
    await store.save(id, 'value')
    expect(await store.load(id)).toBe('value')
    expect(await store.listIds()).toEqual([id])
    for (const bad of ['../escape', 'a/b', 'a\\b', '.hidden', '']) {
      expect(() => { assertSafeId(bad, 'runId') }).toThrow(RangeError)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('JsonFileStore：load 缺失返回 undefined / 目录文件抛错 / listIds 边界', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jfs-'))
  try {
    const store = new JsonFileStore<string>(dir, raw => JSON.parse(raw) as string)
    expect(await store.load('missing')).toBeUndefined()
    await store.save('a1', 'value')
    expect(await store.load('a1')).toBe('value')
    expect(await store.listIds()).toEqual(['a1'])
    // 目录内放置非 JSON 文件与危险文件名 → 过滤
    writeFileSync(join(dir, 'readme.txt'), 'x')
    writeFileSync(join(dir, '..hidden.json'), 'x')
    expect(await store.listIds()).toEqual(['a1'])
    // 非 ENOENT 错误重抛：load 指向目录 → EISDIR
    const dirEntry = join(dir, 'dir-as-file.json')
    mkdirSync(dirEntry)
    await expect(store.load('dir-as-file')).rejects.toThrow()
    // listIds 指向文件 → ENOTDIR
    const fileAsDir = join(dir, 'a1.json')
    const badStore = new JsonFileStore<string>(fileAsDir, raw => JSON.parse(raw) as string)
    await expect(badStore.listIds()).rejects.toThrow()
    // listIds 目录不存在 → ENOENT → []
    const missingDir = join(dir, 'not-created')
    const missingStore = new JsonFileStore<string>(missingDir, raw => raw)
    expect(await missingStore.listIds()).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('writeImmutableText：首次写入只读，已存在时交给回调且不覆盖，非 ENOENT 读错误重抛', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'immutable-text-'))
  try {
    const path = join(dir, 'nested', 'artifact.txt')
    expect(await writeImmutableText(path, 'v1', () => { throw new Error('unexpected existing') })).toBe(true)
    expect(statSync(path).mode & 0o222).toBe(0)
    let seen = ''
    expect(await writeImmutableText(path, 'v2', (existing) => { seen = existing })).toBe(false)
    expect(seen).toBe('v1')
    const asDir = join(dir, 'dir-as-file')
    mkdirSync(asDir)
    await expect(writeImmutableText(asDir, 'x', () => {})).rejects.toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
