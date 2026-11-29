import { describe, expect, it } from 'vitest'
import * as Pkg from '@deepseek-ai/dsh-patent-tools'
import * as Figure from '@deepseek-ai/dsh-patent-tools/figure'

describe('@deepseek-ai/dsh-patent-tools scaffold', () => {
  it('exports the function-plugin surface', () => {
    expect(Pkg.name).toBe('patent-tools')
    expect(typeof Pkg.apply).toBe('function')
  })

  it('publishes the figure engine on its own subpath', () => {
    expect(typeof Figure.checkFigureRendering).toBe('function')
    expect(typeof Figure.pickRenderer).toBe('function')
    expect('compareFigureAnalysis' in Pkg).toBe(false)
  })
})
