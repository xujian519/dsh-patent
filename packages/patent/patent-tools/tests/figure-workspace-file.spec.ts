import { describe, expect, it } from 'vitest'
import { readWorkspaceFigureFile, type FigureWorkspaceFileOperations } from '../src/application/figure-workspace-file.ts'

const absolute = '/workspace/04-撰写/figure.json'

function operations(options: { readonly openedInode: number; readonly reads: string[] }): FigureWorkspaceFileOperations {
  const pathStats = { dev: 1, ino: 2, isFile: () => true, isSymbolicLink: () => false }
  return {
    realpath: async path => path === '/workspace' ? path : absolute,
    lstat: async () => pathStats,
    open: async () => ({
      stat: async () => ({ dev: 1, ino: options.openedInode, isFile: () => true, isSymbolicLink: () => false }),
      readFile: async () => {
        options.reads.push('read')
        return new TextEncoder().encode('outside bytes')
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
