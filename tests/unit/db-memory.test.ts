import { describe, it, expect, beforeEach } from 'vitest'
import { addMemory, clearMemories, deleteMemory, initDb, listMemories } from '../../src/main/db'

// 验证“删除单条记忆成功”这一原崩溃路径（deleteMemory 之前未导入、运行时报错）。
// 使用 tests/stubs/electron 桩，让依赖 app.getPath 的真实 db.ts 运行。
describe('记忆单条删除', () => {
  beforeEach(async () => {
    await initDb()
    clearMemories()
  })

  it('deleteMemory 是已定义函数', () => {
    expect(typeof deleteMemory).toBe('function')
  })

  it('增删记忆成功', () => {
    addMemory(null, 'notable', '用户养了一只猫')
    const list1 = listMemories()
    expect(list1.length).toBe(1)
    expect(list1[0].content).toBe('用户养了一只猫')

    deleteMemory(list1[0].id)
    expect(listMemories().length).toBe(0)
  })

  it('删除不存在的 id 不抛错', () => {
    expect(() => deleteMemory('nonexistent0000')).not.toThrow()
  })
})
