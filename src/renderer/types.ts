// 渲染进程内的消息模型（比 API 的 ChatMessage 多带 UI 状态：流式、思考链、错误）。
export interface Msg {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  streaming?: boolean
  error?: string
  model?: string
}

export interface ToolView {
  id: string
  name: string
  arguments: string
  status: 'requested' | 'awaiting_approval' | 'running' | 'completed' | 'failed'
  output?: string
  error?: string
}

export interface ApprovalView {
  approvalId: string
  toolCallId?: string
  name?: string
  risk?: 'write' | 'process' | 'shell'
  summary: string
  details?: string
  preview?: string
}

export interface RunView {
  id: string
  conversationId: string
  mode: 'chat' | 'agent'
  status:
    | 'queued'
    | 'running'
    | 'awaiting_approval'
    | 'awaiting_user'
    | 'cancelling'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'interrupted'
  content: string
  reasoning: string
  plan: Array<{ text: string; status: string }>
  tools: ToolView[]
  approval?: ApprovalView
  errorCode?: string | null
  lastSeq: number
}
