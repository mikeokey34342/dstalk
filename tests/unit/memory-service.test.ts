import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreDatabase } from '../../src/core/database'
import { MemoryService } from '../../src/core/memory-service'
import type { ModelTurnExecutor } from '../../src/core/run-engine'

describe('MemoryService', () => {
  it('extracts bounded long-term memory after a successful chat', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-memory-service-'))
    const db = new CoreDatabase(join(dir, 'memory.db'))
    db.open()
    const conversation = db.createConversation()
    db.addMessage(conversation.id, 'user', 'My name is Lin and keep answers concise.')
    db.addMessage(conversation.id, 'assistant', 'Understood.')
    const model: ModelTurnExecutor = {
      async streamTurn() {
        return {
          requestId: 'memory-request',
          content: JSON.stringify({
            user_facts: ['The user is named Lin.'],
            user_summary: 'Lin prefers concise answers.',
            ai_rules: ['Keep answers concise.'],
            ai_style: 'Concise and direct.',
            memories: ['The user asked to keep answers concise.']
          }),
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop'
        }
      }
    }
    const service = new MemoryService(db, () => model)

    await service.afterSuccessfulChat(conversation.id, 'secret')

    expect(JSON.parse(db.getKv('user_profile', 'document') ?? '{}')).toEqual(
      expect.objectContaining({ facts: ['The user is named Lin.'] })
    )
    expect(JSON.parse(db.getKv('ai_persona', 'document') ?? '{}')).toEqual(
      expect.objectContaining({ rules: ['Keep answers concise.'] })
    )
    expect(db.listMemories()).toEqual([
      expect.objectContaining({ content: 'The user asked to keep answers concise.' })
    ])
    db.close()
  })

  it('never sends Agent user or assistant messages to memory extraction', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-memory-service-'))
    const db = new CoreDatabase(join(dir, 'memory.db'))
    db.open()
    const conversation = db.createConversation()
    const agent = db.startRun({
      conversationId: conversation.id,
      mode: 'agent',
      text: 'Read C:\\private\\secret.txt and change the project.'
    })
    db.completeRunAt(agent.id, 'Agent used private file contents.', null, agent.model, 2)
    db.addMessage(conversation.id, 'user', 'For ordinary chats, keep replies short.')
    db.addMessage(conversation.id, 'assistant', 'Understood.')
    let extractionPrompt = ''
    const model: ModelTurnExecutor = {
      async streamTurn(request) {
        extractionPrompt = request.messages.map((message) => message.content ?? '').join('\n')
        return {
          requestId: 'memory-isolation',
          content: '{"user_facts":[],"memories":[]}',
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop'
        }
      }
    }

    await new MemoryService(db, () => model).afterSuccessfulChat(conversation.id, 'secret')

    expect(extractionPrompt).toContain('keep replies short')
    expect(extractionPrompt).not.toContain('private\\secret.txt')
    expect(extractionPrompt).not.toContain('Agent used private file contents')
    db.close()
  })
})
