import { useT, formatTime } from '../i18n'
import type { ConvRow } from '../../shared/types'

interface Props {
  open: boolean
  onClose: () => void
  conversations: ConvRow[]
  currentConvId: string | null
  onSelect: (id: string) => void
  onDelete: (id: string) => void
  onNew: () => void
}

export default function HistoryDrawer({
  open,
  onClose,
  conversations,
  currentConvId,
  onSelect,
  onDelete,
  onNew
}: Props) {
  const t = useT()
  if (!open) return null

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h2>{t('history')}</h2>
          <button className="icon-btn" onClick={onClose} title={t('history')}>
            ✕
          </button>
        </div>
        <button className="btn-primary drawer-new" onClick={onNew}>
          {t('newChat')}
        </button>
        <div className="drawer-list">
          {conversations.length === 0 ? (
            <p className="drawer-empty">{t('noConversations')}</p>
          ) : (
            conversations.map((c) => (
              <div
                key={c.id}
                className={'conv-item' + (c.id === currentConvId ? ' active' : '')}
                onClick={() => onSelect(c.id)}
              >
                <div className="conv-main">
                  <div className="conv-title">{c.title || t('newChat')}</div>
                  <div className="conv-time">{formatTime(c.updated_at, t)}</div>
                </div>
                <button
                  className="conv-del"
                  title={t('clear')}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDelete(c.id)
                  }}
                >
                  🗑
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
