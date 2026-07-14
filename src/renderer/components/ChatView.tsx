import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import type { Msg } from '../types'
import MessageBubble from './MessageBubble'
import RunPanel from './RunPanel'
import type { ApprovalDecision } from '../../shared/types'
import type { RunView } from '../types'

interface Props {
  messages: Msg[]
  streaming: boolean
  hasApiKey: boolean
  onOpenSettings: () => void
  run: RunView | null
  globalAgent: RunView | null
  onCancelRun: (runId: string) => void
  onResumeRun: (runId: string) => void
  onApproval: (runId: string, decision: ApprovalDecision) => void
}

export default function ChatView({
  messages,
  streaming,
  hasApiKey,
  onOpenSettings,
  run,
  globalAgent,
  onCancelRun,
  onResumeRun,
  onApproval
}: Props) {
  const t = useT()
  const scrollRef = useRef<HTMLElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(true)

  // 仅在用户处于底部时自动滚动；用户上滑后不被牵引下拉
  useEffect(() => {
    if (pinned) endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streaming, run?.lastSeq, globalAgent?.lastSeq, pinned])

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

  if (messages.length === 0 && !run && !globalAgent) {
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
        {[globalAgent, run]
          .filter((item, index, all): item is RunView =>
            Boolean(item && all.findIndex((candidate) => candidate?.id === item.id) === index)
          )
          .map((item) => (
            <RunPanel
              key={item.id}
              run={item}
              onCancel={onCancelRun}
              onResume={onResumeRun}
              onApproval={onApproval}
            />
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
