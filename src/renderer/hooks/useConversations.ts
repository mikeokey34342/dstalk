import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConvRow, MsgRow } from '../../shared/types'
import type { Msg } from '../types'

function rowToMsg(row: MsgRow): Msg {
  return {
    id: row.id,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    reasoning: row.reasoning ?? undefined,
    model: row.model ?? undefined
  }
}

export function useConversations() {
  const [messages, setMessages] = useState<Msg[]>([])
  const [conversations, setConversations] = useState<ConvRow[]>([])
  const [currentConvId, setCurrentConvId] = useState<string | null>(null)
  const currentRef = useRef<string | null>(null)

  useEffect(() => {
    currentRef.current = currentConvId
  }, [currentConvId])

  const refreshConversations = useCallback(async (): Promise<ConvRow[]> => {
    const rows = await window.api.db.listConversations()
    setConversations(rows)
    return rows
  }, [])

  const reloadConversation = useCallback(async (id: string): Promise<void> => {
    const rows = await window.api.db.getMessages(id)
    if (currentRef.current === id) setMessages(rows.map(rowToMsg))
  }, [])

  const loadConversation = useCallback(async (id: string): Promise<void> => {
    currentRef.current = id
    setCurrentConvId(id)
    const rows = await window.api.db.getMessages(id)
    setMessages(rows.map(rowToMsg))
  }, [])

  const newConversation = useCallback(async (): Promise<void> => {
    const conversation = await window.api.db.createConversation()
    setConversations((previous) => [conversation, ...previous])
    currentRef.current = conversation.id
    setCurrentConvId(conversation.id)
    setMessages([])
  }, [])

  const deleteConversation = useCallback(
    async (id: string): Promise<void> => {
      await window.api.db.deleteConversation(id)
      const rows = await refreshConversations()
      if (currentRef.current !== id) return
      if (rows.length) await loadConversation(rows[0].id)
      else await newConversation()
    },
    [loadConversation, newConversation, refreshConversations]
  )

  useEffect(() => {
    void (async () => {
      const rows = await refreshConversations()
      if (rows.length) await loadConversation(rows[0].id)
      else await newConversation()
    })()
  }, [loadConversation, newConversation, refreshConversations])

  return {
    messages,
    conversations,
    currentConvId,
    refreshConversations,
    reloadConversation,
    loadConversation,
    newConversation,
    deleteConversation
  }
}
