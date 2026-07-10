import type { MouseEvent, ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { useT } from '../i18n'
import type { Msg } from '../types'

// 受控外链：点击阻止默认导航，经 preload→主进程二次校验协议后交系统浏览器
function ExternalLink({ href, children }: { href?: string; children?: ReactNode }): JSX.Element {
  const onClick = (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault()
    if (href) void window.api.app.openExternal(href)
  }
  return (
    <a href={href} onClick={onClick} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  )
}

export default function MessageBubble({ msg }: { msg: Msg }) {
  const t = useT()

  if (msg.role === 'user') {
    return (
      <div className="msg-row user">
        <div className="bubble user-bubble">{msg.content}</div>
      </div>
    )
  }

  const errorText = msg.error ? (msg.error === 'NO_API_KEY' ? t('noApiKeyError') : msg.error) : null

  return (
    <div className="msg-row assistant">
      <div className="avatar">✦</div>
      <div className="assistant-body">
        {msg.reasoning ? (
          <details className="reasoning" open={msg.streaming}>
            <summary>{t('thinkingProcess')}</summary>
            <div className="reasoning-text">{msg.reasoning}</div>
          </details>
        ) : null}
        {msg.content ? (
          <div className="markdown">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeHighlight]}
              components={{ a: ExternalLink as never }}
            >
              {msg.content}
            </ReactMarkdown>
          </div>
        ) : null}
        {msg.streaming && !msg.content ? <span className="cursor-block" /> : null}
        {errorText ? <div className="error-note">⚠ {errorText}</div> : null}
        {msg.model && !msg.streaming && !errorText ? <div className="meta">{msg.model}</div> : null}
      </div>
    </div>
  )
}
