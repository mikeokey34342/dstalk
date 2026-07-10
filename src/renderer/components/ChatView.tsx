import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import type { Msg } from '../types'
import MessageBubble from './MessageBubble'

interface Props {
  messages: Msg[]
  streaming: boolean
  hasApiKey: boolean
  onOpenSettings: () => void
}

export default function ChatView({ messages, streaming, hasApiKey, onOpenSettings }: Props) {
  const t = useT()
  const scrollRef = useRef<HTMLElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(true)

  // 仅在用户处于底部时自动滚动；用户上滑后不被牵引下拉
  useEffect(() => {
    if (pinned) endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streaming, pinned])

  const onScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    setPinned(distFromBottom < 80)
  }

  const toBottom = (): void => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
    setPinned(true)
  }

  if (messages.length === 0) {
    return (
      <main className="chat-empty">
        <h1>Dstalk</h1>
        {hasApiKey ? (
          <p className="status">{t('emptyHint')}</p>
        ) : (
          <button className="btn-primary" onClick={onOpenSettings}>
            {t('setApiKeyToStart')}
          </button>
        )}
      </main>
    )
  }

  return (
    <main className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
      <div className="msg-list">
        {messages.map((m) => (
          <MessageBubble key={m.id} msg={m} />
        ))}
        <div ref={endRef} />
      </div>
      {!pinned ? (
        <button className="scroll-bottom-btn" onClick={toBottom} title={t('backToLatest')}>
          ↓ {t('backToLatest')}
        </button>
      ) : null}
    </main>
  )
}
