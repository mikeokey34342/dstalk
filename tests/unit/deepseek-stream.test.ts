import { describe, expect, it, vi } from 'vitest'
import { consumeDeepSeekStream } from '../../src/core/deepseek-client'

function streamFrom(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    }
  })
}

describe('consumeDeepSeekStream', () => {
  it('跨块组装文本、思考与分片工具调用', async () => {
    const onDelta = vi.fn()
    const stream = streamFrom([
      'data: {"choices":[{"delta":{"reasoning_content":"分析"},"finish_reason":null}]}\n',
      '\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_","arguments":"{\\"path\\":"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"\\"a.txt\\"}"}},{"index":1,"id":"call_2","type":"function","function":{"name":"get_datetime","arguments":"{}"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"tool_calls"}]}\n\n',
      'data: [DONE]\n\n'
    ])

    const result = await consumeDeepSeekStream(stream, onDelta)

    expect(onDelta).toHaveBeenCalledWith({ type: 'reasoning', content: '分析' })
    expect(onDelta).toHaveBeenCalledWith({ type: 'content', content: '完成' })
    expect(result.finishReason).toBe('tool_calls')
    expect(result.content).toBe('完成')
    expect(result.reasoning).toBe('分析')
    expect(result.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'read_file', arguments: '{"path":"a.txt"}' }
      },
      {
        id: 'call_2',
        type: 'function',
        function: { name: 'get_datetime', arguments: '{}' }
      }
    ])
  })

  it('忽略损坏行且只采用第一个终态', async () => {
    const stream = streamFrom([
      'data: not-json\n\n',
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[{"delta":{"content":"late"},"finish_reason":"length"}]}\n\n',
      'data: [DONE]\n\n'
    ])

    const result = await consumeDeepSeekStream(stream, () => {})
    expect(result.content).toBe('ok')
    expect(result.finishReason).toBe('stop')
  })

  it('rejects a disconnected stream without a terminal marker', async () => {
    const stream = streamFrom([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
    ])

    await expect(consumeDeepSeekStream(stream, () => {})).rejects.toThrow(
      'STREAM_ENDED_WITHOUT_FINISH_REASON'
    )
  })

  it('uses a distinct first-byte timeout error', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull: () => new Promise<void>(() => {})
    })

    await expect(
      consumeDeepSeekStream(stream, () => {}, { firstByteTimeoutMs: 10 })
    ).rejects.toThrow('FIRST_BYTE_TIMEOUT')
  })
})
