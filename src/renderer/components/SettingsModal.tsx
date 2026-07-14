import { useCallback, useEffect, useState } from 'react'
import { formatTime, useLang, useT } from '../i18n'
import type { Language, MaskedApiKey, SecretProvider, Theme } from '../../shared/types'

interface Props {
  theme: Theme
  onThemeChange: (theme: Theme) => void
  onOpenMemory: () => void
  onClose: () => void
  onSaved: () => Promise<void>
}

const THEMES: Array<{ id: Theme; key: string }> = [
  { id: 'auto', key: 'themeAuto' },
  { id: 'light', key: 'themeLight' },
  { id: 'dark', key: 'themeDark' }
]

const LANGUAGES: Array<{ id: Language; key: string }> = [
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
  const [keys, setKeys] = useState<Record<SecretProvider, MaskedApiKey[]>>({
    deepseek: [],
    tavily: []
  })
  const [newKeys, setNewKeys] = useState<Record<SecretProvider, string>>({
    deepseek: '',
    tavily: ''
  })
  const [adding, setAdding] = useState<SecretProvider | null>(null)

  const loadKeys = useCallback(async (): Promise<void> => {
    const [deepseek, tavily] = await Promise.all([
      window.api.secrets.list('deepseek'),
      window.api.secrets.list('tavily')
    ])
    setKeys({ deepseek, tavily })
  }, [])

  useEffect(() => {
    void loadKeys()
  }, [loadKeys])

  const addKey = async (provider: SecretProvider): Promise<void> => {
    const value = newKeys[provider].trim()
    if (!value) return
    setAdding(provider)
    await window.api.secrets.add(provider, value)
    setNewKeys((previous) => ({ ...previous, [provider]: '' }))
    await loadKeys()
    await onSaved()
    setAdding(null)
  }

  const setActive = async (provider: SecretProvider, id: string): Promise<void> => {
    await window.api.secrets.setActive(provider, id)
    await loadKeys()
    await onSaved()
  }

  const remove = async (provider: SecretProvider, id: string): Promise<void> => {
    await window.api.secrets.delete(provider, id)
    await loadKeys()
    await onSaved()
  }

  const keySection = (provider: SecretProvider, label: string, hint: string): JSX.Element => (
    <div className="setting-row">
      <label className="field-label">{label}</label>
      <div className="key-list">
        {keys[provider].map((key) => (
          <div key={key.id} className={'key-item' + (key.active ? ' active' : '')}>
            <button
              className={'radio' + (key.active ? ' on' : '')}
              title={t('active')}
              onClick={() => void setActive(provider, key.id)}
            />
            <span className="key-masked">{key.masked}</span>
            <span className="key-time">{formatTime(key.addedAt, t)}</span>
            <button
              className="conv-del"
              title={t('clear')}
              onClick={() => void remove(provider, key.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="key-add">
        <input
          type="password"
          className="text-input key-input"
          placeholder={
            provider === 'deepseek' ? t('addKeyPlaceholder') : t('tavilyKeyPlaceholder')
          }
          value={newKeys[provider]}
          onChange={(event) =>
            setNewKeys((previous) => ({ ...previous, [provider]: event.target.value }))
          }
          onKeyDown={(event) => {
            if (event.key === 'Enter') void addKey(provider)
          }}
        />
        <button
          className="btn-primary"
          onClick={() => void addKey(provider)}
          disabled={adding !== null || !newKeys[provider].trim()}
        >
          {adding === provider ? t('saving') : t('addKey')}
        </button>
      </div>
      <p className="field-hint">{hint}</p>
    </div>
  )

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card settings-card" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <h2>{t('settings')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('settings')}>
            ×
          </button>
        </div>
        <div className="modal-body settings-body">
          <div className="setting-row">
            <label className="field-label">{t('languageLabel')}</label>
            <div className="seg">
              {LANGUAGES.map((language) => (
                <button
                  key={language.id}
                  className={'seg-btn' + (lang === language.id ? ' active' : '')}
                  onClick={() => setLang(language.id)}
                >
                  {t(language.key)}
                </button>
              ))}
            </div>
          </div>
          <div className="setting-row">
            <label className="field-label">{t('themeLabel')}</label>
            <div className="seg">
              {THEMES.map((themeOption) => (
                <button
                  key={themeOption.id}
                  className={'seg-btn' + (theme === themeOption.id ? ' active' : '')}
                  onClick={() => onThemeChange(themeOption.id)}
                >
                  {t(themeOption.key)}
                </button>
              ))}
            </div>
          </div>
          {keySection('deepseek', t('apiKeyLabel'), t('apiKeyHint'))}
          {keySection('tavily', t('tavilyKeyLabel'), t('tavilyKeyHint'))}
          <div className="setting-row">
            <button className="btn-ghost memory-entry" onClick={onOpenMemory}>
              {t('openMemory')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
