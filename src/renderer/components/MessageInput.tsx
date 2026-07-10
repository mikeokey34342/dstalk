import { useRef, useState, type KeyboardEvent } from 'react'
import ModelToggle from './ModelToggle'
import { useT } from '../i18n'
import type { Model } from '../../shared/types'

interface Props {
  onSend: (text: string) => void
  disabled: boolean
  model: Model
  thinking: boolean
  onModelChange: (m: Model) => void
  onToggleThinking: (t: boolean) => void
}

export default function MessageInput({
  onSend,
  disabled,
  model,
  thinking,
  onModelChange,
  onToggleThinking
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
    if (!text.trim()) return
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
