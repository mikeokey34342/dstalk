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
