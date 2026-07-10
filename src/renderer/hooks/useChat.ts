import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConvRow, Model, MsgRow, StreamEvent } from '../../shared/types'
import type { Msg } from '../types'

const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

// 持久化 + 记忆驱动版聊天 hook。
// 主进程负责：从 DB 组装上下文（系统提示词含用户画像 / 涌现人设 / 摘要 + 历史 + 召回记忆）、
// 流式回复、落盘助手消息、抽取记忆。渲染进程只负责展示与发起请求。
function rowToMsg(r: MsgRow): Msg {
  return {
    id: r.id,
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: r.content,
    reasoning: r.reasoning ?? undefined,
    model: r.model ?? undefined
  }
}

export function useChat() {
  const [messages, setMessages] = useState<Msg[]>([])
  const [streaming, setStreaming] = useState(false)
  const [model, setModelState] = useState<Model>('deepseek-v4-flash')
  const [thinking, setThinkingState] = useState(true)
  const [hasApiKey, setHasApiKey] = useState(false)
  const [conversations, setConversations] = useState<ConvRow[]>([])
  const [currentConvId, setCurrentConvId] = useState<string | null>(null)
  const streamRef = useRef<string | null>(null)

  const refreshConversations = useCallback(async () => {
    const convs = await window.api.db.listConversations()
    setConversations(convs)
  }, [])

  // 启动：加载配置 + 最近对话
  useEffect(() => {
    void (async () => {
      const c = await window.api.config.get()
      setModelState(c.model)
      setThinkingState(c.thinking)
      setHasApiKey(c.hasApiKey)

      const convs = await window.api.db.listConversations()
      setConversations(convs)
      if (convs.length > 0) {
        const latest = convs[0] // 按 updated_at DESC
        setCurrentConvId(latest.id)
        const msgs = await window.api.db.getMessages(latest.id)
        setMessages(msgs.map(rowToMsg))
      } else {
        const conv = await window.api.db.createConversation()
        setConversations([conv])
        setCurrentConvId(conv.id)
        setMessages([])
      }
    })()
  }, [])

  // 订阅流式事件：仅更新展示（主进程负责落盘）
  useEffect(() => {
    const off = window.api.chat.onStream((e: StreamEvent) => {
      const id = streamRef.current
      if (!id) return

      if (e.type === 'reasoning') {
        setMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, reasoning: (m.reasoning ?? '') + e.content } : m))
        )
      } else if (e.type === 'content') {
        setMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, content: m.content + e.content } : m))
        )
      } else if (e.type === 'done') {
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, streaming: false } : m)))
        setStreaming(false)
        streamRef.current = null
        void refreshConversations()
      } else if (e.type === 'error') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === id
              ? {
                  ...m,
                  streaming: false,
                  content: m.content,
                  error: e.message
                }
              : m
          )
        )
        setStreaming(false)
        streamRef.current = null
        void refreshConversations()
      }
    })
    return off
  }, [refreshConversations])

  const setModel = useCallback((m: Model) => {
    setModelState(m)
    void window.api.config.set({ model: m })
  }, [])

  const setThinking = useCallback((t: boolean) => {
    setThinkingState(t)
    void window.api.config.set({ thinking: t })
  }, [])

  const refreshConfig = useCallback(async () => {
    const c = await window.api.config.get()
    setHasApiKey(c.hasApiKey)
    setModelState(c.model)
    setThinkingState(c.thinking)
    return c
  }, [])

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim()
      if (!trimmed || streaming || !currentConvId) return

      // 先持久化用户消息（主进程将据此组装上下文）
      const userRow = await window.api.db.addMessage(currentConvId, {
        role: 'user',
        content: trimmed
      })
      const userMsg: Msg = { id: userRow.id, role: 'user', content: trimmed }
      const aiMsg: Msg = {
        id: uid(),
        role: 'assistant',
        content: '',
        reasoning: '',
        streaming: true,
        model
      }

      setMessages((prev) => [...prev, userMsg, aiMsg])
      setStreaming(true)
      streamRef.current = aiMsg.id

      // 仅传对话 ID + 模型选项；上下文由主进程从记忆与历史组装
      await window.api.chat.send({ conversationId: currentConvId, model, thinking })
      void refreshConversations()
    },
    [streaming, currentConvId, model, thinking, refreshConversations]
  )

  const newConversation = useCallback(async () => {
    if (streaming) return
    const conv = await window.api.db.createConversation()
    setConversations((prev) => [conv, ...prev])
    setCurrentConvId(conv.id)
    setMessages([])
  }, [streaming])

  const loadConversation = useCallback(
    async (id: string) => {
      if (streaming) return
      const msgs = await window.api.db.getMessages(id)
      setCurrentConvId(id)
      setMessages(msgs.map(rowToMsg))
    },
    [streaming]
  )

  const deleteConversation = useCallback(
    async (id: string) => {
      await window.api.db.deleteConversation(id)
      const convs = await window.api.db.listConversations()
      setConversations(convs)
      if (currentConvId === id) {
        if (convs.length > 0) {
          await loadConversation(convs[0].id)
        } else {
          const conv = await window.api.db.createConversation()
          setConversations([conv])
          setCurrentConvId(conv.id)
          setMessages([])
        }
      }
    },
    [currentConvId, loadConversation]
  )

  return {
    messages,
    send,
    streaming,
    model,
    thinking,
    setModel,
    setThinking,
    hasApiKey,
    refreshConfig,
    conversations,
    currentConvId,
    newConversation,
    loadConversation,
    deleteConversation
  }
}
