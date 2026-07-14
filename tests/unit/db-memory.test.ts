import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreDatabase } from '../../src/core/database'

describe('memory persistence', () => {
  it('adds, deletes, and clears memory records', () => {
    const db = new CoreDatabase(join(mkdtempSync(join(tmpdir(), 'dstalk-memory-db-')), 'memory.db'))
    db.open()
    db.addMemory(null, 'notable', '用户养了一只猫')
    const [memory] = db.listMemories()
    expect(memory.content).toBe('用户养了一只猫')

    db.deleteMemory(memory.id)
    expect(db.listMemories()).toEqual([])
    expect(() => db.deleteMemory('nonexistent0000')).not.toThrow()

    db.addMemory(null, 'notable', 'temporary')
    db.clearMemories()
    expect(db.listMemories()).toEqual([])
    db.close()
  })
})
