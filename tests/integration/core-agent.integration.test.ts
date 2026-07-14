import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreService } from '../../src/core/service'
import type { ModelTurnExecutor } from '../../src/core/run-engine'

describe('Core Agent integration', () => {
  it('runs model -> automatic tool -> model -> persisted completion through RPC', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-core-integration-'))
    let turn = 0
    const model: ModelTurnExecutor = {
      async streamTurn() {
        turn += 1
        return turn === 1
          ? {
              requestId: 'turn-1',
              content: '',
              reasoning: '',
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: 'datetime-1',
                  type: 'function',
                  function: { name: 'get_datetime', arguments: '{}' }
                }
              ]
            }
          : {
              requestId: 'turn-2',
              content: 'Integration complete.',
              reasoning: '',
              finishReason: 'stop',
              toolCalls: []
            }
      }
    }
    const service = new CoreService(join(root, 'memory.db'), { createModel: () => model })
    service.open()
    const conversation = (await service.dispatch('conversations.create', {
      title: 'Integration'
    })) as { id: string }
    await service.dispatch('workspace.set', {
      conversationId: conversation.id,
      rootPath: root,
      canonicalPath: root
    })

    const run = (await service.dispatch('runs.start', {
      request: { conversationId: conversation.id, mode: 'agent', text: 'Tell me the time.' },
      secrets: { deepseek: 'test-key' }
    })) as { id: string }
    await service.runs.wait(run.id)

    expect(await service.dispatch('runs.get', { runId: run.id })).toEqual(
      expect.objectContaining({ status: 'completed', turn_count: 2 })
    )
    expect(service.database.listRunEvents(run.id).map((event) => event.type)).toEqual(
      expect.arrayContaining(['tool.requested', 'tool.started', 'tool.completed', 'run.status'])
    )
    expect(service.database.getConversationMessages(conversation.id).at(-1)).toEqual(
      expect.objectContaining({ role: 'assistant', content: 'Integration complete.' })
    )
    service.close()
  })
})
