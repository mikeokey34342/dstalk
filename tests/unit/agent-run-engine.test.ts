import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreDatabase } from '../../src/core/database'
import type { ModelTurnExecutor } from '../../src/core/run-engine'
import { RunEngine } from '../../src/core/run-engine'
import type { ModelTurnResult } from '../../src/core/deepseek-client'
import type { RunEventEnvelope } from '../../src/shared/types'
import { sha256Text } from '../../src/core/tools/workspace-tools'

function setup(): { db: CoreDatabase; root: string; conversationId: string } {
  const root = mkdtempSync(join(tmpdir(), 'dstalk-agent-'))
  const db = new CoreDatabase(join(root, 'memory.db'))
  db.open()
  const conversation = db.createConversation()
  db.setWorkspace(conversation.id, root, root)
  return { db, root, conversationId: conversation.id }
}

async function waitFor(
  events: RunEventEnvelope[],
  predicate: (event: RunEventEnvelope) => boolean
): Promise<RunEventEnvelope> {
  const deadline = Date.now() + 2_000
  while (Date.now() < deadline) {
    const found = events.find(predicate)
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('event timeout')
}

function result(overrides: Partial<ModelTurnResult>): ModelTurnResult {
  return {
    requestId: crypto.randomUUID(),
    content: '',
    reasoning: '',
    toolCalls: [],
    finishReason: 'stop',
    ...overrides
  }
}

describe('RunEngine agent lifecycle', () => {
  it('pauses for a file-write approval, applies the patch once, then completes', async () => {
    const { db, root, conversationId } = setup()
    const target = join(root, 'note.txt')
    writeFileSync(target, 'before', 'utf8')
    let turn = 0
    const model: ModelTurnExecutor = {
      async streamTurn(request) {
        expect(request.tools?.length).toBeGreaterThan(5)
        turn += 1
        return turn === 1
          ? result({
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: 'call-patch',
                  type: 'function',
                  function: {
                    name: 'apply_patch',
                    arguments: JSON.stringify({
                      path: 'note.txt',
                      oldText: 'before',
                      newText: 'after',
                      expectedSha256: sha256Text('before')
                    })
                  }
                }
              ]
            })
          : result({ content: 'done' })
      }
    }
    const events: RunEventEnvelope[] = []
    const engine = new RunEngine(db, () => model, (event) => events.push(event))
    const run = engine.start({ conversationId, mode: 'agent', text: 'edit note' }, 'secret')
    const approval = await waitFor(events, (event) => event.event.type === 'approval.required')

    expect(db.getRun(run.id)?.status).toBe('awaiting_approval')
    expect(readFileSync(target, 'utf8')).toBe('before')
    expect(
      engine.resolveApproval(run.id, {
        approvalId:
          approval.event.type === 'approval.required' ? approval.event.approvalId : 'invalid',
        decision: 'allow_once'
      })
    ).toBe(true)
    await engine.wait(run.id)

    expect(readFileSync(target, 'utf8')).toBe('after')
    expect(db.getRun(run.id)?.status).toBe('completed')
    expect(db.listRunEvents(run.id).map((event) => event.type)).toEqual(
      expect.arrayContaining(['tool.requested', 'approval.required', 'tool.started', 'tool.completed'])
    )
    db.close()
  })

  it('returns a denial to the model without executing the side effect', async () => {
    const { db, conversationId } = setup()
    let turn = 0
    const model: ModelTurnExecutor = {
      async streamTurn() {
        turn += 1
        return turn === 1
          ? result({
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: 'call-shell',
                  type: 'function',
                  function: { name: 'run_shell', arguments: '{"command":"exit 99"}' }
                }
              ]
            })
          : result({ content: 'denied safely' })
      }
    }
    const events: RunEventEnvelope[] = []
    const engine = new RunEngine(db, () => model, (event) => events.push(event))
    const run = engine.start({ conversationId, mode: 'agent', text: 'do not run it' }, 'secret')
    const approval = await waitFor(events, (event) => event.event.type === 'approval.required')

    engine.resolveApproval(run.id, {
      approvalId: approval.event.type === 'approval.required' ? approval.event.approvalId : '',
      decision: 'deny'
    })
    await engine.wait(run.id)

    expect(db.getRun(run.id)?.status).toBe('completed')
    expect(
      events.some(
        (event) => event.event.type === 'tool.failed' && event.event.error === 'TOOL_DENIED'
      )
    ).toBe(true)
    db.close()
  })

  it('pauses at a turn batch limit and resumes without replaying prior tools', async () => {
    const { db, conversationId } = setup()
    let calls = 0
    const model: ModelTurnExecutor = {
      async streamTurn() {
        calls += 1
        return calls <= 2
          ? result({
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: `clock-${calls}`,
                  type: 'function',
                  function: { name: 'get_datetime', arguments: '{}' }
                }
              ]
            })
          : result({ content: 'finished after continue' })
      }
    }
    const engine = new RunEngine(db, () => model, () => {}, { batchTurnLimit: 2, hardTurnLimit: 5 })
    const run = engine.start({ conversationId, mode: 'agent', text: 'keep going' }, 'secret')
    await engine.wait(run.id)

    expect(db.getRun(run.id)?.status).toBe('awaiting_user')
    expect(calls).toBe(2)
    expect(engine.resume(run.id, 'secret')).toBe(true)
    await engine.wait(run.id)

    expect(calls).toBe(3)
    expect(db.getRun(run.id)?.status).toBe('completed')
    db.close()
  })

  it('can cancel a paused Agent without resuming it', async () => {
    const { db, conversationId } = setup()
    const model: ModelTurnExecutor = {
      async streamTurn() {
        return result({
          finishReason: 'tool_calls',
          toolCalls: [
            {
              id: 'clock-cancel-paused',
              type: 'function',
              function: { name: 'get_datetime', arguments: '{}' }
            }
          ]
        })
      }
    }
    const engine = new RunEngine(db, () => model, () => {}, { batchTurnLimit: 1 })
    const run = engine.start({ conversationId, mode: 'agent', text: 'pause then stop' }, 'secret')
    await engine.wait(run.id)

    expect(db.getRun(run.id)?.status).toBe('awaiting_user')
    expect(engine.cancel(run.id)).toBe(true)
    expect(db.getRun(run.id)?.status).toBe('cancelled')
    expect(db.getOpenAgentRun()).toBeNull()
    db.close()
  })

  it('emits live tool output without persisting every output chunk', async () => {
    const { db, conversationId } = setup()
    let turn = 0
    const model: ModelTurnExecutor = {
      async streamTurn() {
        turn += 1
        return turn === 1
          ? result({
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: 'live-output-call',
                  type: 'function',
                  function: { name: 'live_output', arguments: '{}' }
                }
              ]
            })
          : result({ content: 'output observed' })
      }
    }
    const events: RunEventEnvelope[] = []
    const engine = new RunEngine(db, () => model, (event) => events.push(event), {
      createTools: () => ({
        definitions: [],
        async prepare() {
          return {
            name: 'live_output',
            risk: 'read',
            summary: 'live output',
            approvalScope: 'live-output',
            async execute(_signal, options) {
              options?.onOutput?.('streamed chunk')
              return { output: 'streamed chunk' }
            }
          }
        }
      })
    })
    const run = engine.start({ conversationId, mode: 'agent', text: 'show output' }, 'secret')
    await engine.wait(run.id)

    expect(
      events.some(
        (event) =>
          event.event.type === 'tool.output.delta' && event.event.content === 'streamed chunk'
      )
    ).toBe(true)
    expect(db.listRunEvents(run.id).some((event) => event.type === 'tool.output.delta')).toBe(false)
    db.close()
  })

  it('keeps a paused Agent as the single global Agent while allowing ordinary chat', async () => {
    const { db, root, conversationId } = setup()
    const secondConversation = db.createConversation()
    db.setWorkspace(secondConversation.id, root, root)
    let calls = 0
    const model: ModelTurnExecutor = {
      async streamTurn() {
        calls += 1
        return calls === 1
          ? result({
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: 'clock-paused',
                  type: 'function',
                  function: { name: 'get_datetime', arguments: '{}' }
                }
              ]
            })
          : result({ content: 'chat remains available' })
      }
    }
    const engine = new RunEngine(db, () => model, () => {}, { batchTurnLimit: 1 })
    const paused = engine.start({ conversationId, mode: 'agent', text: 'pause me' }, 'secret')
    await engine.wait(paused.id)

    expect(db.getRun(paused.id)?.status).toBe('awaiting_user')
    expect(() =>
      engine.start(
        { conversationId: secondConversation.id, mode: 'agent', text: 'second agent' },
        'secret'
      )
    ).toThrow('AGENT_RUN_ALREADY_ACTIVE')

    const chat = engine.start(
      { conversationId: secondConversation.id, mode: 'chat', text: 'ordinary chat' },
      'secret'
    )
    await engine.wait(chat.id)
    expect(db.getRun(chat.id)?.status).toBe('completed')
    db.close()
  })

  it('fails once at the hard turn limit without emitting duplicate terminal states', async () => {
    const { db, conversationId } = setup()
    let calls = 0
    const model: ModelTurnExecutor = {
      async streamTurn() {
        calls += 1
        return result({
          finishReason: 'tool_calls',
          toolCalls: [
            {
              id: `hard-limit-${calls}`,
              type: 'function',
              function: { name: 'get_datetime', arguments: '{}' }
            }
          ]
        })
      }
    }
    const events: RunEventEnvelope[] = []
    const engine = new RunEngine(db, () => model, (event) => events.push(event), {
      batchTurnLimit: 10,
      hardTurnLimit: 2
    })
    const run = engine.start({ conversationId, mode: 'agent', text: 'run forever' }, 'secret')
    await engine.wait(run.id)

    expect(calls).toBe(2)
    expect(db.getRun(run.id)).toEqual(
      expect.objectContaining({ status: 'failed', error_code: 'AGENT_HARD_TURN_LIMIT' })
    )
    expect(
      events.filter(
        (event) => event.event.type === 'run.status' && event.event.status === 'failed'
      )
    ).toHaveLength(1)
    db.close()
  })
})
