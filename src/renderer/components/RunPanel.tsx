import type { ApprovalDecision } from '../../shared/types'
import type { RunView } from '../types'
import { formatError, useT } from '../i18n'

interface Props {
  run: RunView | null
  onCancel: (runId: string) => void
  onResume: (runId: string) => void
  onApproval: (runId: string, decision: ApprovalDecision) => void
}

export default function RunPanel({ run, onCancel, onResume, onApproval }: Props) {
  const t = useT()
  if (!run || (run.status === 'completed' && run.mode === 'chat')) return null
  const canStop = ['running', 'awaiting_approval', 'awaiting_user', 'interrupted'].includes(
    run.status
  )
  const canResume =
    ['awaiting_user', 'interrupted'].includes(run.status) ||
    (run.status === 'awaiting_approval' && !run.approval)

  return (
    <section className="run-panel" aria-live="polite">
      <div className="run-head">
        <strong>{run.mode === 'agent' ? t('agentRun') : t('chatRun')}</strong>
        <span className={`run-status ${run.status}`}>{t(`runStatus.${run.status}`)}</span>
        <span className="spacer" />
        {canStop ? (
          <button className="btn-ghost compact danger-text" onClick={() => onCancel(run.id)}>
            {t('stopRun')}
          </button>
        ) : null}
        {canResume ? (
          <button className="btn-primary compact" onClick={() => onResume(run.id)}>
            {t('continueRun')}
          </button>
        ) : null}
      </div>

      {run.plan.length ? (
        <div className="plan-card">
          <h3>{t('currentPlan')}</h3>
          <ol>
            {run.plan.map((step, index) => (
              <li key={`${index}-${step.text}`} data-status={step.status}>
                <span className="plan-mark" />
                <span>{step.text}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {run.tools.map((tool) => (
        <details className={`tool-card ${tool.status}`} key={tool.id} open={tool.status !== 'completed'}>
          <summary>
            <span className="tool-name">{tool.name}</span>
            <span className="tool-status">{t(`toolStatus.${tool.status}`)}</span>
          </summary>
          {tool.arguments ? <pre>{tool.arguments}</pre> : null}
          {tool.output ? <pre className="tool-output">{tool.output}</pre> : null}
          {tool.error ? <p className="error-note">{formatError(tool.error, t)}</p> : null}
        </details>
      ))}

      {run.approval ? (
        <div className="approval-card">
          <div>
            <strong>{t('approvalRequired')}</strong>
            <p>{run.approval.summary}</p>
            {run.approval.risk ? <small>{t(`risk.${run.approval.risk}`)}</small> : null}
          </div>
          {run.approval.preview ? <pre className="diff-preview">{run.approval.preview}</pre> : null}
          <div className="approval-actions">
            <button className="btn-primary" onClick={() => onApproval(run.id, 'allow_once')}>
              {t('allowOnce')}
            </button>
            {run.approval.risk !== 'shell' ? (
              <button className="btn-ghost" onClick={() => onApproval(run.id, 'allow_run')}>
                {run.approval.risk === 'write' ? t('allowFileForRun') : t('allowRun')}
              </button>
            ) : null}
            <button className="btn-ghost danger-text" onClick={() => onApproval(run.id, 'deny')}>
              {t('deny')}
            </button>
          </div>
        </div>
      ) : null}

      {run.reasoning ? (
        <details className="reasoning">
          <summary>{t('thinkingProcess')}</summary>
          <div className="reasoning-text">{run.reasoning}</div>
        </details>
      ) : null}
      {run.status !== 'completed' && run.content ? <div className="run-content">{run.content}</div> : null}
      {run.errorCode ? <p className="error-note">{formatError(run.errorCode, t)}</p> : null}
    </section>
  )
}
