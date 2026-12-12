import { describe, expect, it } from 'vitest'
import * as Pkg from '@deepseek-ai/dsh-patent-tools'
import * as Figure from '@deepseek-ai/dsh-patent-tools/figure'
import * as Checks from '@deepseek-ai/dsh-patent-tools/figure/checks'
import * as Engine from '@deepseek-ai/dsh-patent-tools/figure/engine'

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

  it('splits production and review symbols across the face subpaths', () => {
    expect(typeof Engine.resolveDrawingStyle).toBe('function')
    expect(typeof Engine.pickRenderer).toBe('function')
    expect(typeof Checks.checkFigureRendering).toBe('function')
    expect(typeof Checks.checkFigureSetConsistency).toBe('function')
    expect('checkFigureRendering' in Engine).toBe(false)
    expect('pickRenderer' in Checks).toBe(false)
  })
})
