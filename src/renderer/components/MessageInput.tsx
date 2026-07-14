import { useRef, useState, type KeyboardEvent } from 'react'
import ModelToggle from './ModelToggle'
import { useT } from '../i18n'
import type { ConversationWorkspace, Model, RunMode } from '../../shared/types'

interface Props {
  onSend: (text: string) => void
  disabled: boolean
  model: Model
  thinking: boolean
  onModelChange: (m: Model) => void
  onToggleThinking: (t: boolean) => void
  mode: RunMode
  onModeChange: (mode: RunMode) => void
  workspace: ConversationWorkspace | null
  onChooseWorkspace: () => void
}

export default function MessageInput({
  onSend,
  disabled,
  model,
  thinking,
  onModelChange,
  onToggleThinking,
  mode,
  onModeChange,
  workspace,
  onChooseWorkspace
}: Props) {
  const t = useT()
  const [text, setText] = useState('')
  const taRef = useRef<HTMLTextAreaElement>(null)

  const resize = (): void => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px'
  }

  const submit = (): void => {
    if (disabled || !text.trim()) return
    onSend(text)
    setText('')
    requestAnimationFrame(() => {
      if (taRef.current) taRef.current.style.height = 'auto'
    })
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }

  return (
    <div className="input-bar">
      <div className="input-inner">
        <textarea
          ref={taRef}
          className="input-box"
          placeholder={t('inputPlaceholder')}
          value={text}
          rows={1}
          onChange={(e) => {
            setText(e.target.value)
            resize()
          }}
          onKeyDown={onKey}
        />
        <button className="send-btn" onClick={submit} disabled={disabled || !text.trim()} title={t('send')}>
          ➤
        </button>
      </div>
      <div className="input-bottom">
        <div className="seg mode-toggle">
          <button
            className={'seg-btn' + (mode === 'chat' ? ' active' : '')}
            onClick={() => onModeChange('chat')}
          >
            {t('chatMode')}
          </button>
          <button
            className={'seg-btn' + (mode === 'agent' ? ' active' : '')}
            onClick={() => onModeChange('agent')}
          >
            {t('agentMode')}
          </button>
        </div>
        {mode === 'agent' ? (
          <button className="workspace-chip" onClick={onChooseWorkspace} title={workspace?.root_path}>
            {workspace ? `📁 ${workspace.root_path}` : t('chooseWorkspace')}
          </button>
        ) : null}
        <ModelToggle
          model={model}
          onChange={onModelChange}
          thinking={thinking}
          onToggleThinking={onToggleThinking}
        />
      </div>
    </div>
  )
}
