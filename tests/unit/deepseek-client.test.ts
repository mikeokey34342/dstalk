import { describe, expect, it, vi } from 'vitest'
import { DeepSeekClient } from '../../src/core/deepseek-client'

function streamResponse(content = 'ok'): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\n`
          )
        )
        controller.close()
      }
    }),
    { status: 200 }
  )
}

const request = {
  messages: [{ role: 'user' as const, content: 'hello' }],
  model: 'deepseek-v4-flash' as const,
  thinking: false,
  reasoningEffort: 'high' as const,
  mode: 'chat' as const
}

describe('DeepSeekClient reliability', () => {
  it('retries a retryable response and respects Retry-After', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response('busy', { status: 429, headers: { 'retry-after': '2' } })
      )
      .mockResolvedValueOnce(streamResponse())
    const sleep = vi.fn(async () => {})
    const client = new DeepSeekClient('secret', fetch, 'https://example.test', { sleep })

    await expect(client.streamTurn(request, () => {})).resolves.toMatchObject({ content: 'ok' })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(2_000)
  })

  it('does not retry a validation error', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response('bad input', { status: 400 }))
    const client = new DeepSeekClient('secret', fetch, 'https://example.test', {
      sleep: async () => {}
    })

    await expect(client.streamTurn(request, () => {})).rejects.toThrow('DEEPSEEK_HTTP_400')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('aborts a model turn at its total deadline', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true }
        )
      })
    })
    const client = new DeepSeekClient('secret', fetch, 'https://example.test', {
      modelTurnTimeoutMs: 10,
      sleep: async () => {}
    })

    await expect(client.streamTurn(request, () => {})).rejects.toThrow('MODEL_TURN_TIMEOUT')
  })

  it('applies the first-byte deadline while waiting for response headers', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true }
        )
      })
    })
    const client = new DeepSeekClient('secret', fetch, 'https://example.test', {
      firstByteTimeoutMs: 5,
      modelTurnTimeoutMs: 1_000,
      sleep: async () => {}
    })

    await expect(client.streamTurn(request, () => {})).rejects.toThrow('FIRST_BYTE_TIMEOUT')
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
