import { useCallback, useEffect, useState } from 'react'
import type { Model } from '../../shared/types'
import { useConversations } from './useConversations'
import { useRuns } from './useRuns'

export function useChat() {
  const conversations = useConversations()
  const [model, setModelState] = useState<Model>('deepseek-v4-flash')
  const [thinking, setThinkingState] = useState(true)
  const [hasApiKey, setHasApiKey] = useState(false)

  const runs = useRuns({
    currentConversationId: conversations.currentConvId,
    model,
    thinking,
    onMessagesChanged: conversations.reloadConversation,
    onConversationsChanged: conversations.refreshConversations
  })

  const refreshConfig = useCallback(async () => {
    const config = await window.api.config.get()
    setHasApiKey(config.hasApiKey)
    setModelState(config.model)
    setThinkingState(config.thinking)
    return config
  }, [])

  useEffect(() => {
    void refreshConfig()
  }, [refreshConfig])

  const setModel = useCallback((value: Model): void => {
    setModelState(value)
    void window.api.config.set({ model: value })
  }, [])

  const setThinking = useCallback((value: boolean): void => {
    setThinkingState(value)
    void window.api.config.set({ thinking: value })
  }, [])

  return {
    ...conversations,
    ...runs,
    send: runs.start,
    streaming: Boolean(runs.currentRun && !terminalStatus(runs.currentRun.status)),
    model,
    thinking,
    setModel,
    setThinking,
    hasApiKey,
    refreshConfig
  }
}

function terminalStatus(status: string): boolean {
  return ['completed', 'failed', 'cancelled', 'interrupted', 'awaiting_user'].includes(status)
}
