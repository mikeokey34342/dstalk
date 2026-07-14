import { randomUUID } from 'crypto'
import type { Model, ReasoningEffort } from '../shared/types'

export interface FunctionToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type ModelMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; reasoning_content?: string; tool_calls?: FunctionToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string }

export interface FunctionToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface ModelTurnRequest {
  messages: ModelMessage[]
  model: Model
  thinking: boolean
  reasoningEffort: ReasoningEffort
  mode: 'chat' | 'agent'
  tools?: FunctionToolDefinition[]
  allowRetry?: boolean
}

export interface ModelTurnResult {
  requestId: string
  content: string
  reasoning: string
  toolCalls: FunctionToolCall[]
  finishReason: string
}

export type ModelDelta =
  | { type: 'reasoning'; content: string }
  | { type: 'content'; content: string }

interface PendingToolCall {
  id: string
  type: 'function'
  name: string
  arguments: string
}

function readWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutCode: 'FIRST_BYTE_TIMEOUT' | 'STREAM_IDLE_TIMEOUT',
  signal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutCode)), timeoutMs)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('REQUEST_CANCELLED'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export async function consumeDeepSeekStream(
  stream: ReadableStream<Uint8Array>,
  onDelta: (delta: ModelDelta) => void,
  options: { signal?: AbortSignal; firstByteTimeoutMs?: number; idleTimeoutMs?: number } = {}
): Promise<Omit<ModelTurnResult, 'requestId'>> {
  const reader = stream.getReader()
  const cancelOnAbort = (): void => {
    void reader.cancel().catch(() => {})
  }
  options.signal?.addEventListener('abort', cancelOnAbort, { once: true })
  const decoder = new TextDecoder()
  const toolCalls = new Map<number, PendingToolCall>()
  let buffer = ''
  let content = ''
  let reasoning = ''
  let finishReason = 'stop'
  let firstRead = true
  let terminal = false

  const consumeLine = (rawLine: string): void => {
    let line = rawLine.trim()
    if (!line) return
    if (line.startsWith('data:')) line = line.slice(5).trim()
    if (!line || line === '[DONE]' || terminal) {
      if (line === '[DONE]') terminal = true
      return
    }
    try {
      const json = JSON.parse(line) as {
        choices?: Array<{
          delta?: {
            content?: string
            reasoning_content?: string
            tool_calls?: Array<{
              index: number
              id?: string
              type?: 'function'
              function?: { name?: string; arguments?: string }
            }>
          }
          finish_reason?: string | null
        }>
      }
      const choice = json.choices?.[0]
      const delta = choice?.delta
      if (delta?.reasoning_content) {
        reasoning += delta.reasoning_content
        onDelta({ type: 'reasoning', content: delta.reasoning_content })
      }
      if (delta?.content) {
        content += delta.content
        onDelta({ type: 'content', content: delta.content })
      }
      for (const fragment of delta?.tool_calls ?? []) {
        const pending = toolCalls.get(fragment.index) ?? {
          id: '',
          type: 'function' as const,
          name: '',
          arguments: ''
        }
        if (fragment.id) pending.id += fragment.id
        if (fragment.function?.name) pending.name += fragment.function.name
        if (fragment.function?.arguments) pending.arguments += fragment.function.arguments
        toolCalls.set(fragment.index, pending)
      }
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason
        terminal = true
      }
    } catch {
      // DeepSeek 偶尔会发送非 JSON keepalive；安全忽略。
    }
  }

  try {
    while (!terminal) {
      if (options.signal?.aborted) throw new Error('REQUEST_CANCELLED')
      const timeout = firstRead
        ? (options.firstByteTimeoutMs ?? 30_000)
        : (options.idleTimeoutMs ?? 90_000)
      let read: ReadableStreamReadResult<Uint8Array>
      try {
        read = await readWithTimeout(
          reader.read(),
          timeout,
          firstRead ? 'FIRST_BYTE_TIMEOUT' : 'STREAM_IDLE_TIMEOUT',
          options.signal
        )
      } catch (error) {
        if (
          error instanceof Error &&
          (error.message === 'FIRST_BYTE_TIMEOUT' || error.message === 'STREAM_IDLE_TIMEOUT')
        ) {
          await reader.cancel(error.message).catch(() => {})
        }
        throw error
      }
      const { done, value } = read
      firstRead = false
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0 && !terminal) {
        consumeLine(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
    }
    if (!terminal && buffer.trim()) consumeLine(buffer)
    if (!terminal) throw new Error('STREAM_ENDED_WITHOUT_FINISH_REASON')
  } finally {
    options.signal?.removeEventListener('abort', cancelOnAbort)
    if (terminal) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }

  return {
    content,
    reasoning,
    finishReason,
    toolCalls: [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments }
      }))
  }
}

function estimateTokens(messages: ModelMessage[]): number {
  return Math.ceil(
    messages.reduce((sum, message) => sum + (message.content?.length ?? 0) + 8, 0) * 1.5
  )
}

export class DeepSeekClient {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl = 'https://api.deepseek.com',
    private readonly options: {
      sleep?: (milliseconds: number) => Promise<void>
      modelTurnTimeoutMs?: number
      firstByteTimeoutMs?: number
      idleTimeoutMs?: number
    } = {}
  ) {}

  async streamTurn(
    request: ModelTurnRequest,
    onDelta: (delta: ModelDelta) => void,
    signal?: AbortSignal
  ): Promise<ModelTurnResult> {
    const contextLimit = 1_000_000
    const outputLimit = request.mode === 'agent' ? 64_000 : 384_000
    const maxTokens = Math.max(
      2048,
      Math.min(outputLimit, contextLimit - estimateTokens(request.messages) - 2000)
    )
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      stream: true,
      max_tokens: maxTokens,
      thinking: { type: request.thinking ? 'enabled' : 'disabled' }
    }
    if (request.thinking) body.reasoning_effort = request.reasoningEffort
    if (request.tools?.length) {
      body.tools = request.tools
      body.tool_choice = 'auto'
    }

    const controller = new AbortController()
    let timedOut = false
    const parentAbort = (): void => controller.abort()
    signal?.addEventListener('abort', parentAbort, { once: true })
    const totalTimeout =
      this.options.modelTurnTimeoutMs ?? (request.mode === 'agent' ? 10 * 60_000 : 30 * 60_000)
    const totalTimer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, totalTimeout)
    const sleep = this.options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
    const retryAllowed = request.allowRetry !== false

    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const requestId = randomUUID()
        let sawDelta = false
        let headerTimedOut = false
        const firstByteTimeoutMs = this.options.firstByteTimeoutMs ?? 30_000
        const firstByteDeadline = Date.now() + firstByteTimeoutMs
        const attemptController = new AbortController()
        const abortAttempt = (): void => attemptController.abort()
        controller.signal.addEventListener('abort', abortAttempt, { once: true })
        if (controller.signal.aborted) abortAttempt()
        const headerTimer = setTimeout(() => {
          headerTimedOut = true
          attemptController.abort()
        }, firstByteTimeoutMs)
        try {
          const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.apiKey}`
            },
            body: JSON.stringify(body),
            signal: attemptController.signal
          })
          clearTimeout(headerTimer)
          if (!response.ok || !response.body) {
            const text = await response.text().catch(() => '')
            const retryable = response.status === 429 || response.status >= 500
            if (retryAllowed && retryable && attempt < 2) {
              await sleep(this.retryDelay(response.headers.get('retry-after'), attempt))
              if (controller.signal.aborted) throw new Error('REQUEST_CANCELLED')
              continue
            }
            throw new Error(`DEEPSEEK_HTTP_${response.status}:${text.slice(0, 400)}`)
          }
          const result = await consumeDeepSeekStream(
            response.body,
            (delta) => {
              sawDelta = true
              onDelta(delta)
            },
            {
              signal: attemptController.signal,
              firstByteTimeoutMs: Math.max(1, firstByteDeadline - Date.now()),
              idleTimeoutMs: this.options.idleTimeoutMs
            }
          )
          if (controller.signal.aborted) throw new Error('REQUEST_CANCELLED')
          return { requestId, ...result }
        } catch (error) {
          if (controller.signal.aborted) {
            throw new Error(timedOut && !signal?.aborted ? 'MODEL_TURN_TIMEOUT' : 'REQUEST_CANCELLED')
          }
          const classified = headerTimedOut ? new Error('FIRST_BYTE_TIMEOUT') : error
          const stable = classified instanceof Error ? classified.message : ''
          const alreadyClassified = stable.startsWith('DEEPSEEK_HTTP_')
          if (retryAllowed && !alreadyClassified && !sawDelta && attempt < 2) {
            await sleep(this.retryDelay(null, attempt))
            if (controller.signal.aborted) {
              throw new Error(
                timedOut && !signal?.aborted ? 'MODEL_TURN_TIMEOUT' : 'REQUEST_CANCELLED'
              )
            }
            continue
          }
          throw classified
        } finally {
          clearTimeout(headerTimer)
          controller.signal.removeEventListener('abort', abortAttempt)
        }
      }
      throw new Error('DEEPSEEK_RETRY_EXHAUSTED')
    } finally {
      clearTimeout(totalTimer)
      signal?.removeEventListener('abort', parentAbort)
    }
  }

  private retryDelay(retryAfter: string | null, attempt: number): number {
    if (retryAfter) {
      const seconds = Number(retryAfter)
      if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, 60_000)
      const date = Date.parse(retryAfter)
      if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 60_000))
    }
    return Math.min(1_000 * 2 ** attempt, 10_000)
  }
}
