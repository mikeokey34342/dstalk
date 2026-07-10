import { useEffect, useState } from 'react'
import { useLang, useT, formatTime } from '../i18n'
import type { Language, MaskedApiKey, Theme } from '../../shared/types'

interface Props {
  theme: Theme
  onThemeChange: (t: Theme) => void
  onOpenMemory: () => void
  onClose: () => void
  onSaved: () => Promise<void>
}

const THEMES: { id: Theme; key: string }[] = [
  { id: 'auto', key: 'themeAuto' },
  { id: 'light', key: 'themeLight' },
  { id: 'dark', key: 'themeDark' }
]

const LANGS: { id: Language; key: string }[] = [
  { id: 'zh-CN', key: 'langZh' },
  { id: 'en-US', key: 'langEn' }
]

export default function SettingsModal({
  theme,
  onThemeChange,
  onOpenMemory,
  onClose,
  onSaved
}: Props) {
  const { lang, setLang } = useLang()
  const t = useT()
  const [keys, setKeys] = useState<MaskedApiKey[]>([])
  const [newKey, setNewKey] = useState('')
  const [adding, setAdding] = useState(false)

  const loadKeys = async (): Promise<void> => {
    setKeys(await window.api.apiKeys.list())
  }

  useEffect(() => {
    void loadKeys()
  }, [])

  const addKey = async (): Promise<void> => {
    if (!newKey.trim()) return
    setAdding(true)
    await window.api.apiKeys.add(newKey.trim())
    await loadKeys()
    await onSaved()
    setNewKey('')
    setAdding(false)
  }

  const setActive = async (id: string): Promise<void> => {
    await window.api.apiKeys.setActive(id)
    await loadKeys()
    await onSaved()
  }

  const del = async (id: string): Promise<void> => {
    await window.api.apiKeys.delete(id)
    await loadKeys()
    await onSaved()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card settings-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{t('settings')}</h2>
          <button className="icon-btn" onClick={onClose} title={t('settings')}>
            ✕
          </button>
        </div>

        <div className="modal-body settings-body">
          {/* 语言 */}
          <div className="setting-row">
            <label className="field-label">{t('languageLabel')}</label>
            <div className="seg">
              {LANGS.map((l) => (
                <button
                  key={l.id}
                  className={'seg-btn' + (lang === l.id ? ' active' : '')}
                  onClick={() => setLang(l.id)}
                >
                  {t(l.key)}
                </button>
              ))}
            </div>
          </div>

          {/* 主题 */}
          <div className="setting-row">
            <label className="field-label">{t('themeLabel')}</label>
            <div className="seg">
              {THEMES.map((th) => (
                <button
                  key={th.id}
                  className={'seg-btn' + (theme === th.id ? ' active' : '')}
                  onClick={() => onThemeChange(th.id)}
                >
                  {t(th.key)}
                </button>
              ))}
            </div>
          </div>

          {/* API Key 历史 */}
          <div className="setting-row">
            <label className="field-label">{t('apiKeyLabel')}</label>
            <div className="key-list">
              {keys.length === 0 ? (
                <p className="field-hint dim">{t('addKeyPlaceholder')}</p>
              ) : (
                keys.map((k) => (
                  <div key={k.id} className={'key-item' + (k.active ? ' active' : '')}>
                    <button
                      className={'radio' + (k.active ? ' on' : '')}
                      title={t('active')}
                      onClick={() => void setActive(k.id)}
                    />
                    <span className="key-masked">{k.masked}</span>
                    <span className="key-time">{formatTime(k.addedAt, t)}</span>
                    <button
                      className="conv-del"
                      title={t('clear')}
                      onClick={() => void del(k.id)}
                    >
                      🗑
                    </button>
                  </div>
                ))
              )}
            </div>
            <div className="key-add">
              <input
                type="password"
                className="text-input key-input"
                placeholder={t('addKeyPlaceholder')}
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void addKey()
                }}
              />
              <button
                className="btn-primary"
                onClick={() => void addKey()}
                disabled={adding || !newKey.trim()}
              >
                {adding ? t('saving') : t('addKey')}
              </button>
            </div>
            <p className="field-hint">{t('apiKeyHint')}</p>
          </div>

          {/* 记忆库入口 */}
          <div className="setting-row">
            <button className="btn-ghost memory-entry" onClick={onOpenMemory}>
              🧠 {t('openMemory')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
