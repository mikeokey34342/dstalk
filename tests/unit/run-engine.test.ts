import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreDatabase } from '../../src/core/database'
import type { ModelDelta, ModelTurnRequest, ModelTurnResult } from '../../src/core/deepseek-client'
import { RunEngine, type ModelTurnExecutor } from '../../src/core/run-engine'
import type { RunEventEnvelope } from '../../src/shared/types'

function createDb(): CoreDatabase {
  const dir = mkdtempSync(join(tmpdir(), 'dstalk-run-engine-'))
  const db = new CoreDatabase(join(dir, 'memory.db'))
  db.open()
  return db
}

describe('RunEngine chat lifecycle', () => {
  it('保存完整回复且只发出一个终态', async () => {
    const db = createDb()
    const conversation = db.createConversation()
    const events: RunEventEnvelope[] = []
    const model: ModelTurnExecutor = {
      async streamTurn(
        _request: ModelTurnRequest,
        onDelta: (delta: ModelDelta) => void
      ): Promise<ModelTurnResult> {
        onDelta({ type: 'reasoning', content: '思考' })
        onDelta({ type: 'content', content: '回答' })
        return {
          requestId: 'request-1',
          content: '回答',
          reasoning: '思考',
          toolCalls: [],
          finishReason: 'stop'
        }
      }
    }
    const engine = new RunEngine(db, () => model, (event) => events.push(event))

    const run = engine.start(
      {
        conversationId: conversation.id,
        mode: 'chat',
        text: '你好',
        model: 'deepseek-v4-flash',
        thinking: true,
        reasoningEffort: 'high'
      },
      'secret'
    )
    await engine.wait(run.id)

    expect(db.getRun(run.id)?.status).toBe('completed')
    expect(db.getConversationMessages(conversation.id)).toEqual([
      expect.objectContaining({ role: 'user', content: '你好' }),
      expect.objectContaining({ role: 'assistant', content: '回答', reasoning: '思考' })
    ])
    expect(
      events.filter(
        (event) => event.event.type === 'run.status' && event.event.status === 'completed'
      )
    ).toHaveLength(1)
    db.close()
  })

  it('取消后不保存半成品助手消息', async () => {
    const db = createDb()
    const conversation = db.createConversation()
    const model: ModelTurnExecutor = {
      streamTurn(_request, onDelta, signal): Promise<ModelTurnResult> {
        onDelta({ type: 'content', content: '半' })
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
    }
    const engine = new RunEngine(db, () => model, () => {})
    const run = engine.start(
      {
        conversationId: conversation.id,
        mode: 'chat',
        text: '取消测试',
        model: 'deepseek-v4-flash',
        thinking: true,
        reasoningEffort: 'high'
      },
      'secret'
    )

    engine.cancel(run.id)
    await engine.wait(run.id)

    expect(db.getRun(run.id)?.status).toBe('cancelled')
    expect(db.getConversationMessages(conversation.id)).toHaveLength(1)
    db.close()
  })
})
