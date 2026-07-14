import { useEffect, useState } from 'react'
import { useChat } from './hooks/useChat'
import { formatError, useT } from './i18n'
import type { Theme } from '../shared/types'
import ChatView from './components/ChatView'
import MessageInput from './components/MessageInput'
import SettingsModal from './components/SettingsModal'
import HistoryDrawer from './components/HistoryDrawer'
import MemoryPanel from './components/MemoryPanel'

function applyTheme(theme: Theme): void {
  const effective =
    theme === 'auto'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme
  document.documentElement.setAttribute('data-theme', effective)
}

function App() {
  const chat = useChat()
  const t = useT()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [theme, setThemeState] = useState<Theme>('auto')

  // 主题：加载配置并应用；auto 时监听系统切换
  useEffect(() => {
    void window.api.config.get().then((c) => setThemeState(c.theme))
  }, [])

  useEffect(() => {
    applyTheme(theme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => applyTheme(theme)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])

  const setTheme = (th: Theme): void => {
    setThemeState(th)
    void window.api.config.set({ theme: th })
  }

  const handleSend = (text: string): void => {
    if (!chat.hasApiKey) {
      setSettingsOpen(true)
      return
    }
    void chat.send(text)
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Dstalk</span>
        <div className="spacer" />
        <button
          className="topbar-btn"
          title={t('newChat')}
          onClick={() => {
            void chat.newConversation()
            setHistoryOpen(false)
          }}
          disabled={false}
        >
          {t('newChat')}
        </button>
        <button className="icon-btn" title={t('history')} onClick={() => setHistoryOpen(true)}>
          ☰
        </button>
        <button className="icon-btn" title={t('settings')} onClick={() => setSettingsOpen(true)}>
          ⚙
        </button>
      </header>

      <ChatView
        messages={chat.messages}
        streaming={chat.streaming}
        hasApiKey={chat.hasApiKey}
        onOpenSettings={() => setSettingsOpen(true)}
        run={chat.currentRun}
        globalAgent={chat.globallyActive ?? null}
        onCancelRun={(runId) => void chat.cancel(runId)}
        onResumeRun={(runId) => void chat.resume(runId)}
        onApproval={(runId, decision) => void chat.resolveApproval(runId, decision)}
      />

      <MessageInput
        onSend={handleSend}
        disabled={
          chat.starting ||
          chat.streaming ||
          Boolean(chat.mode === 'agent' && chat.globallyActive)
        }
        model={chat.model}
        thinking={chat.thinking}
        onModelChange={chat.setModel}
        onToggleThinking={chat.setThinking}
        mode={chat.mode}
        onModeChange={chat.setMode}
        workspace={chat.workspace}
        onChooseWorkspace={() => void chat.chooseWorkspace()}
      />
      {chat.startError ? (
        <div className="run-start-error" role="alert">
          {formatError(chat.startError, t)}
        </div>
      ) : null}

      {settingsOpen ? (
        <SettingsModal
          theme={theme}
          onThemeChange={setTheme}
          onOpenMemory={() => {
            setSettingsOpen(false)
            setMemoryOpen(true)
          }}
          onClose={() => setSettingsOpen(false)}
          onSaved={async () => {
            await chat.refreshConfig()
          }}
        />
      ) : null}

      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        conversations={chat.conversations}
        currentConvId={chat.currentConvId}
        onSelect={(id) => {
          void chat.loadConversation(id)
          setHistoryOpen(false)
        }}
        onDelete={(id) => void chat.deleteConversation(id)}
        onNew={() => {
          void chat.newConversation()
        }}
      />

      <MemoryPanel open={memoryOpen} onClose={() => setMemoryOpen(false)} />
    </div>
  )
}

export default App
