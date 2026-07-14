import { copyFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { testUserData } from '../stubs/electron'
import { getSecret, listSecrets, loadConfig } from '../../src/main/store'

const configPath = join(testUserData, 'config.json')

function installFixture(name: string): void {
  copyFileSync(join(process.cwd(), 'tests', 'fixtures', name), configPath)
}

describe('configuration migration fixtures', () => {
  beforeEach(() => installFixture('config-v0.1-single-key.json'))

  it('migrates the legacy single encrypted DeepSeek key and persists the new shape', () => {
    const config = loadConfig()

    expect(config.apiKeys).toHaveLength(1)
    expect(getSecret('deepseek')).toBe('legacy-deepseek-key')
    const persisted = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    expect(persisted.apiKeyEnc).toBeUndefined()
    expect(persisted.apiKeys).toEqual(expect.any(Array))
  })

  it('preserves existing multi-provider key selection', () => {
    installFixture('config-v0.1-multi-key.json')

    expect(getSecret('deepseek')).toBe('deepseek-two')
    expect(getSecret('tavily')).toBe('tavily-one')
    expect(listSecrets('deepseek')).toEqual([
      expect.objectContaining({ id: 'deepseek-key-one', active: false }),
      expect.objectContaining({ id: 'deepseek-key-two', active: true })
    ])
    expect(listSecrets('tavily')).toEqual([
      expect.objectContaining({ id: 'tavily-key-one', active: true })
    ])
  })
})
