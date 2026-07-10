import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import type { MemoryView } from '../../shared/types'

interface Props {
  open: boolean
  onClose: () => void
}

export default function MemoryPanel({ open, onClose }: Props) {
  const t = useT()
  const [view, setView] = useState<MemoryView | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)

  const load = async (): Promise<void> => {
    const v = await window.api.memory.get()
    setView(v)
  }

  useEffect(() => {
    if (open) {
      setConfirmReset(false)
      void load()
    }
  }, [open])

  if (!open) return null

  const del = async (id: string): Promise<void> => {
    await window.api.memory.deleteMemory(id)
    await load()
  }

  const reset = async (): Promise<void> => {
    await window.api.memory.reset()
    await load()
  }

  const empty =
    view &&
    !view.userSummary &&
    view.userFacts.length === 0 &&
    !view.aiSummary &&
    view.aiRules.length === 0 &&
    view.memories.length === 0

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card memory-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>🧠 {t('memory')}</h2>
          <button className="icon-btn" onClick={onClose} title={t('settings')}>
            ✕
          </button>
        </div>

        <div className="modal-body memory-body">
          {!view ? (
            <p className="field-hint">{t('loadMemory')}</p>
          ) : empty ? (
            <div className="memory-empty">
              <p>{t('memoryEmpty')}</p>
              <p className="field-hint dim">{t('memoryEmptyHint')}</p>
            </div>
          ) : (
            <>
              {view.userSummary || view.userFacts.length > 0 ? (
                <section className="mem-section">
                  <h3 className="mem-title">{t('memoryAboutYou')}</h3>
                  {view.userSummary ? <p className="mem-summary">{view.userSummary}</p> : null}
                  {view.userFacts.length > 0 ? (
                    <ul className="mem-list">
                      {view.userFacts.map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ) : null}

              {view.aiSummary || view.aiRules.length > 0 ? (
                <section className="mem-section">
                  <h3 className="mem-title">{t('memoryRules')}</h3>
                  {view.aiSummary ? <p className="mem-summary">{view.aiSummary}</p> : null}
                  {view.aiRules.length > 0 ? (
                    <ul className="mem-list">
                      {view.aiRules.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ) : null}

              {view.memories.length > 0 ? (
                <section className="mem-section">
                  <h3 className="mem-title">{t('memoryLongTerm', { n: view.memories.length })}</h3>
                  <ul className="mem-list mem-items">
                    {view.memories.map((m) => (
                      <li key={m.id} className="mem-item">
                        <span className="mem-item-text">{m.content}</span>
                        <button className="conv-del" title={t('clear')} onClick={() => void del(m.id)}>
                          🗑
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <div className="mem-reset">
                {confirmReset ? (
                  <>
                    <span className="field-hint">{t('confirmResetText')}</span>
                    <button className="btn-ghost" onClick={() => setConfirmReset(false)}>
                      {t('cancel')}
                    </button>
                    <button className="btn-primary danger" onClick={() => void reset()}>
                      {t('confirmClear')}
                    </button>
                  </>
                ) : (
                  <button className="btn-ghost" onClick={() => setConfirmReset(true)}>
                    {t('resetMemory')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
