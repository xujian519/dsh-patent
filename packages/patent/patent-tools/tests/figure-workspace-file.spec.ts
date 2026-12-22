import { describe, expect, it } from 'vitest'
import { MAX_FIGURE_WORKSPACE_FILE_BYTES, readWorkspaceFigureFile, type FigureWorkspaceFileOperations } from '../src/application/figure-workspace-file.ts'

const absolute = '/workspace/04-撰写/figure.json'

function operations(options: {
  readonly openedInode: number
  readonly reads: string[]
  readonly size?: number
  readonly content?: Uint8Array
}): FigureWorkspaceFileOperations {
  const pathStats = { dev: 1, ino: 2, isFile: () => true, isSymbolicLink: () => false }
  return {
    realpath: async path => path === '/workspace' ? path : absolute,
    lstat: async () => pathStats,
    open: async () => ({
      stat: async () => ({
        dev: 1, ino: options.openedInode, ...options.size === undefined ? {} : { size: options.size },
        isFile: () => true, isSymbolicLink: () => false,
      }),
      readFile: async () => {
        options.reads.push('read')
        return options.content ?? new TextEncoder().encode('outside bytes')
      },
      close: async () => undefined,
    }),
  }
}

describe('readWorkspaceFigureFile', () => {
  it('rejects bytes when the opened descriptor differs from the path after a directory swap', async () => {
    const reads: string[] = []
    await expect(readWorkspaceFigureFile(
      '/workspace',
      '04-撰写/figure.json',
      '附图当前指针',
      operations({ openedInode: 3, reads }),
    )).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    expect(reads).toEqual([])
  })

  it('returns bytes only after the descriptor and path identity agree', async () => {
    const reads: string[] = []
    await expect(readWorkspaceFigureFile(
      '/workspace',
      '04-撰写/figure.json',
      '附图当前指针',
      operations({ openedInode: 2, reads }),
    )).resolves.toMatchObject({ absolute, text: 'outside bytes' })
    expect(reads).toEqual(['read'])
  })

  it('rejects colon-bearing and oversized workspace paths before reading', async () => {
    const reads: string[] = []
    await expect(readWorkspaceFigureFile(
      '/workspace',
      'x/C:../figure.json',
      '附图当前指针',
      operations({ openedInode: 2, reads }),
    )).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await expect(readWorkspaceFigureFile(
      '/workspace',
      '04-撰写/figure.json',
      '附图当前指针',
      operations({ openedInode: 2, reads, size: MAX_FIGURE_WORKSPACE_FILE_BYTES + 1 }),
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(reads).toEqual([])
    await expect(readWorkspaceFigureFile(
      '/workspace',
      '04-撰写/figure.json',
      '附图当前指针',
      operations({ openedInode: 2, reads, size: 0, content: new Uint8Array(MAX_FIGURE_WORKSPACE_FILE_BYTES + 1) }),
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(reads).toEqual(['read'])
  })

  it('rejects when the path can no longer be inspected after opening', async () => {
    const reads: string[] = []
    const base = operations({ openedInode: 2, reads })
    let inspections = 0
    await expect(readWorkspaceFigureFile('/workspace', '04-撰写/figure.json', '附图当前指针', {
      ...base,
      realpath: async (path) => {
        if (path === '/workspace') return path
        inspections += 1
        if (inspections > 1) throw new Error('path moved')
        return absolute
      },
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    expect(reads).toEqual([])
  })
})
