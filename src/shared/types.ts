// 主进程与渲染进程共享的类型定义。

export type Model = 'deepseek-v4-pro' | 'deepseek-v4-flash'
export type ReasoningEffort = 'high' | 'max'
export type Theme = 'auto' | 'light' | 'dark'
export type Language = 'zh-CN' | 'en-US'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** 流式聊天请求（streamChat 内部用，含完整 messages）。 */
export interface ChatRequest {
  messages: ChatMessage[]
  model?: Model
  thinking?: boolean
  reasoningEffort?: ReasoningEffort
}

/**
 * 渲染进程发起聊天时传给主进程的请求：只带对话 ID 与模型选项，
 * 主进程负责从 DB 组装上下文（系统提示词 + 记忆 + 历史）并落盘助手回复。
 */
export interface ChatSendRequest {
  conversationId: string
  model?: Model
  thinking?: boolean
  reasoningEffort?: ReasoningEffort
}

/** 流式响应事件。reasoning 为思考链，content 为最终回答，done/error 结束流。 */
export type StreamEvent =
  | { type: 'reasoning'; content: string }
  | { type: 'content'; content: string }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** 暴露给渲染进程的配置（不含明文 API Key，仅 hasApiKey 标志）。 */
export interface ConfigPublic {
  model: Model
  thinking: boolean
  reasoningEffort: ReasoningEffort
  theme: Theme
  language: Language
  hasApiKey: boolean
}

/** 对话行。 */
export interface ConvRow {
  id: string
  title: string
  created_at: number
  updated_at: number
}

/** 消息行（持久化形态，含 seq / reasoning / model）。 */
export interface MsgRow {
  id: string
  conversation_id: string
  role: 'system' | 'user' | 'assistant'
  content: string
  reasoning: string | null
  model: string | null
  created_at: number
  seq: number
}

/** 新增消息的入参（不含 id/seq/created_at，由主进程生成）。 */
export interface AddMessageInput {
  role: 'user' | 'assistant'
  content: string
  reasoning?: string | null
  model?: string | null
}

/** 单条记忆条目。 */
export interface MemoryItem {
  id: string
  kind: string
  content: string
  created_at: number
}

/** 记忆库只读视图：用户画像 + AI 人设 + 记忆条目（供面板展示）。 */
export interface MemoryView {
  userSummary: string
  userFacts: string[]
  aiSummary: string
  aiRules: string[]
  memories: MemoryItem[]
  memoryCount: number
}

/** API Key 掩码视图（永不返回明文）。 */
export interface MaskedApiKey {
  id: string
  masked: string
  addedAt: number
  active: boolean
}
