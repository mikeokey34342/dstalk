import { getApiKey, loadConfig } from './store'
import type { ChatMessage, ChatRequest, ReasoningEffort, StreamEvent } from '../shared/types'

// DeepSeek v4 流式聊天客户端。OpenAI 兼容接口，thinking/reasoning_effort 为顶层字段。
// 文档确认：thinking={type:"enabled"|"disabled"}（默认 enabled）；reasoning_effort: high|max。
// 流式增量：choices[].delta.reasoning_content（思考链）与 choices[].delta.content（回答）。

const BASE_URL = 'https://api.deepseek.com'

// 模型上下文 1M、单次最大输出 384K。max_tokens 自适应：
// 小输入时直接用满 384K 上限（长文不被默认 ~4K 截断）；大输入时缩小，保证 输入+输出 ≤ 1M 不报错。
const CONTEXT_LIMIT = 1_000_000
const MAX_OUTPUT = 384_000

function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0
  for (const m of messages) chars += (m.content?.length ?? 0) + 8
  return Math.ceil(chars * 1.5) // 中英混合粗估
}

function computeMaxTokens(messages: ChatMessage[]): number {
  const available = CONTEXT_LIMIT - estimateTokens(messages) - 2000 // 留 2K 安全余量
  return Math.max(2048, Math.min(MAX_OUTPUT, available))
}

export async function streamChat(
  req: ChatRequest,
  onEvent: (e: StreamEvent) => void
): Promise<void> {
  const config = loadConfig()
  const apiKey = getApiKey()
  if (!apiKey) {
    onEvent({ type: 'error', message: 'NO_API_KEY' })
    return
  }

  const model = req.model ?? config.model
  const thinking = req.thinking ?? config.thinking
  const effort: ReasoningEffort = req.reasoningEffort ?? config.reasoningEffort

  const body: Record<string, unknown> = {
    model,
    messages: req.messages,
    stream: true,
    max_tokens: computeMaxTokens(req.messages)
  }
  if (thinking) {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = effort
  } else {
    body.thinking = { type: 'disabled' }
  }

  let res: Response
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    })
  } catch (e) {
    onEvent({ type: 'error', message: `网络请求失败：${(e as Error).message}` })
    return
  }

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    onEvent({ type: 'error', message: `API 错误 ${res.status}：${text.slice(0, 400)}` })
    return
  }

  // 逐行解析 SSE。
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        line = line.trim()
        if (!line) continue
        if (line.startsWith('data:')) line = line.slice(5).trim()
        if (line === '[DONE]') {
          onEvent({ type: 'done' })
          return
        }
        if (!line) continue
        try {
          const json = JSON.parse(line)
          const choice = json.choices?.[0]
          const delta = choice?.delta
          if (delta?.reasoning_content) {
            onEvent({ type: 'reasoning', content: delta.reasoning_content })
          }
          if (delta?.content) {
            onEvent({ type: 'content', content: delta.content })
          }
          if (choice?.finish_reason) {
            onEvent({ type: 'done' })
            return
          }
        } catch {
          /* 非 JSON 行忽略 */
        }
      }
    }
    onEvent({ type: 'done' })
  } catch (e) {
    onEvent({ type: 'error', message: `读取流失败：${(e as Error).message}` })
  }
}

/** 非流式一次性补全（用于记忆抽取 / 摘要等后台任务）。 */
export async function complete(
  req: ChatRequest
): Promise<{ content: string; reasoning?: string }> {
  const config = loadConfig()
  const apiKey = getApiKey()
  if (!apiKey) return { content: '' }

  const model = req.model ?? config.model
  const thinking = req.thinking ?? config.thinking
  const effort: ReasoningEffort = req.reasoningEffort ?? config.reasoningEffort

  const body: Record<string, unknown> = {
    model,
    messages: req.messages,
    stream: false,
    max_tokens: computeMaxTokens(req.messages)
  }
  if (thinking) {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = effort
  } else {
    body.thinking = { type: 'disabled' }
  }

  let res: Response
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    })
  } catch {
    return { content: '' }
  }
  if (!res.ok) return { content: '' }

  const json = (await res.json()) as {
    choices?: { message?: { content?: string; reasoning_content?: string } }[]
  }
  const msg = json.choices?.[0]?.message
  return {
    content: msg?.content ?? '',
    reasoning: msg?.reasoning_content
  }
}
