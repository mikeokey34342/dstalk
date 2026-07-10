import { describe, it, expect, beforeEach } from 'vitest'
import {
  addMessage,
  createConversation,
  deleteConversation,
  getConversationMessages,
  initDb,
  listConversations
} from '../../src/main/db'

describe('对话生命周期', () => {
  beforeEach(async () => {
    await initDb()
  })

  it('创建对话成功', () => {
    const c = createConversation('测试对话')
    expect(c.id).toBeTruthy()
    expect(c.title).toBe('测试对话')
    const list = listConversations()
    expect(list.some((x) => x.id === c.id)).toBe(true)
  })

  it('消息写入与读取', () => {
    const c = createConversation()
    addMessage(c.id, 'user', '你好')
    addMessage(c.id, 'assistant', '在的')
    const msgs = getConversationMessages(c.id)
    expect(msgs.length).toBe(2)
    expect(msgs[0].role).toBe('user')
    expect(msgs[1].role).toBe('assistant')
  })

  it('删除对话及其消息', () => {
    const c = createConversation()
    addMessage(c.id, 'user', 'x')
    deleteConversation(c.id)
    expect(getConversationMessages(c.id).length).toBe(0)
    expect(listConversations().some((x) => x.id === c.id)).toBe(false)
  })
})
