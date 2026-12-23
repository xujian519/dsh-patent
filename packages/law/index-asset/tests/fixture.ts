import { IndexAssetError, type AssetFail } from '../src/index.ts'

/** The error a fixture index raises, the way an index package binds its own. */
export class FixtureIndexError extends IndexAssetError {
  constructor(message: string) {
    super(message, 'fixture.yaml')
    this.name = 'FixtureIndexError'
  }
}

export const fail: AssetFail = (message: string) => new FixtureIndexError(message)
