import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreDatabase } from '../../src/core/database'

function createDatabase(): CoreDatabase {
  const db = new CoreDatabase(join(mkdtempSync(join(tmpdir(), 'dstalk-conversation-')), 'memory.db'))
  db.open()
  return db
}

describe('conversation lifecycle', () => {
  it('creates, reads, and deletes a conversation and its messages', () => {
    const db = createDatabase()
    const conversation = db.createConversation('测试对话')
    db.addMessage(conversation.id, 'user', '你好')
    db.addMessage(conversation.id, 'assistant', '在的')

    expect(db.listConversations()).toEqual([
      expect.objectContaining({ id: conversation.id, title: '测试对话' })
    ])
    expect(db.getConversationMessages(conversation.id)).toEqual([
      expect.objectContaining({ role: 'user', content: '你好' }),
      expect.objectContaining({ role: 'assistant', content: '在的' })
    ])

    db.deleteConversation(conversation.id)
    expect(db.getConversationMessages(conversation.id)).toEqual([])
    db.close()
  })

  it('rejects deletion while the conversation owns a nonterminal run', () => {
    const db = createDatabase()
    const conversation = db.createConversation('运行中')
    const run = db.startRun({ conversationId: conversation.id, mode: 'agent', text: 'work' })

    expect(() => db.deleteConversation(conversation.id)).toThrow('CONVERSATION_HAS_ACTIVE_RUN')
    expect(db.getRun(run.id)).not.toBeNull()

    db.updateRunStatus(run.id, 'cancelled')
    expect(() => db.deleteConversation(conversation.id)).not.toThrow()
    db.close()
  })
})
