import { useT } from '../i18n'
import type { Model } from '../../shared/types'

interface Props {
  model: Model
  onChange: (m: Model) => void
  thinking: boolean
  onToggleThinking: (t: boolean) => void
}

const OPTIONS: { id: Model; label: string; hintKey: string }[] = [
  { id: 'deepseek-v4-pro', label: 'V4-Pro', hintKey: 'modelProHint' },
  { id: 'deepseek-v4-flash', label: 'V4-Flash', hintKey: 'modelFlashHint' }
]

export default function ModelToggle({ model, onChange, thinking, onToggleThinking }: Props) {
  const t = useT()
  return (
    <div className="model-toggle">
      <div className="seg">
        {OPTIONS.map((o) => (
          <button
            key={o.id}
            className={'seg-btn' + (model === o.id ? ' active' : '')}
            onClick={() => onChange(o.id)}
            title={t(o.hintKey)}
          >
            {o.label}
          </button>
        ))}
      </div>
      <button
        className={'think-btn' + (thinking ? ' on' : '')}
        onClick={() => onToggleThinking(!thinking)}
        title={t('think')}
      >
        🧠 {t('think')} {thinking ? t('on') : t('off')}
      </button>
    </div>
  )
}
