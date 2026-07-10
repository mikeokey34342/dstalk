import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Language } from '../shared/types'

// 简易 i18n：zh-CN / en-US 字典 + Provider + useT()/useLang()。
// t(key, vars) 支持 {n} 占位替换。新增文案只需在两份字典各加一行。

type Dict = Record<string, string>

const zhCN: Dict = {
  newChat: '＋ 新对话',
  history: '历史对话',
  settings: '设置',
  memory: '记忆库',
  think: '思考',
  on: '开',
  off: '关',
  modelProHint: '更强能力',
  modelFlashHint: '更快更省',
  inputPlaceholder: '给 DeepSeek 发条消息…（Enter 发送，Shift+Enter 换行）',
  send: '发送',
  emptyHint: '输入消息开始与你的 AI 伙伴聊天',
  setApiKeyToStart: '设置 API Key 开始对话',
  noConversations: '还没有对话',
  justNow: '刚刚',
  minutesAgo: '{n} 分钟前',
  hoursAgo: '{n} 小时前',
  apiKeyLabel: 'DeepSeek API 密钥',
  apiKeyHint: '密钥用系统密钥环加密后仅存于本地，不会上传。可在 platform.deepseek.com 获取。',
  addKey: '添加密钥',
  addKeyPlaceholder: '粘贴新的 API Key',
  active: '当前',
  clear: '清除',
  save: '保存',
  saving: '保存中…',
  saved: '已保存 ✓',
  themeLabel: '主题',
  themeAuto: '跟随系统',
  themeLight: '浅色',
  themeDark: '深色',
  languageLabel: '语言',
  langZh: '简体中文',
  langEn: 'English',
  openMemory: '查看记忆库',
  memoryAboutYou: '关于你',
  memoryRules: 'AI 行为准则（由对话调教得出）',
  memoryLongTerm: '长期记忆（{n} 条）',
  memoryEmpty:
    '还没有记忆。和 AI 多聊几句，它会逐渐记住关于你的事、你定的规矩、值得留住的细节。',
  memoryEmptyHint: '记忆完全来自对话，不需要手动填写。',
  resetMemory: '清除所有记忆',
  confirmResetText: '确认清除所有记忆？对话记录保留，仅清空画像/准则/记忆。',
  cancel: '取消',
  confirmClear: '确认清除',
  thinkingProcess: '思考过程',
  genFailed: '（回复生成失败，请重试）',
  backToLatest: '回到最新',
  noApiKeyError: '未设置 API Key，请在设置中添加。',
  loadMemory: '加载中…'
}

const enUS: Dict = {
  newChat: '＋ New Chat',
  history: 'History',
  settings: 'Settings',
  memory: 'Memory',
  think: 'Think',
  on: 'On',
  off: 'Off',
  modelProHint: 'More capable',
  modelFlashHint: 'Faster & cheaper',
  inputPlaceholder: 'Send a message to DeepSeek… (Enter to send, Shift+Enter for newline)',
  send: 'Send',
  emptyHint: 'Type a message to start chatting with your AI companion',
  setApiKeyToStart: 'Set API Key to start',
  noConversations: 'No conversations yet',
  justNow: 'just now',
  minutesAgo: '{n} min ago',
  hoursAgo: '{n} h ago',
  apiKeyLabel: 'DeepSeek API Key',
  apiKeyHint: 'Encrypted with the system keyring and stored locally only; never uploaded. Get one at platform.deepseek.com.',
  addKey: 'Add key',
  addKeyPlaceholder: 'Paste a new API Key',
  active: 'Active',
  clear: 'Clear',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved ✓',
  themeLabel: 'Theme',
  themeAuto: 'Follow system',
  themeLight: 'Light',
  themeDark: 'Dark',
  languageLabel: 'Language',
  langZh: '简体中文',
  langEn: 'English',
  openMemory: 'View memory',
  memoryAboutYou: 'About you',
  memoryRules: 'AI behavior rules (learned from chat)',
  memoryLongTerm: 'Long-term memories ({n})',
  memoryEmpty:
    'No memories yet. Chat more and the AI will remember things about you, rules you set, and details worth keeping.',
  memoryEmptyHint: 'Memories come entirely from conversation—no manual entry.',
  resetMemory: 'Clear all memories',
  confirmResetText: 'Clear all memories? Conversations are kept; only profile/rules/memories are cleared.',
  cancel: 'Cancel',
  confirmClear: 'Confirm clear',
  thinkingProcess: 'Thinking process',
  genFailed: '(Generation failed, please retry)',
  backToLatest: 'Back to latest',
  noApiKeyError: 'No API Key set—add one in Settings.',
  loadMemory: 'Loading…'
}

const DICTS: Record<Language, Dict> = { 'zh-CN': zhCN, 'en-US': enUS }

interface LangCtx {
  lang: Language
  setLang: (l: Language) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}

const Ctx = createContext<LangCtx | null>(null)

export function LanguageProvider({ children }: { children: ReactNode }): JSX.Element {
  const [lang, setLangState] = useState<Language>('zh-CN')

  useEffect(() => {
    void window.api.config.get().then((c) => setLangState(c.language))
  }, [])

  const setLang = (l: Language): void => {
    setLangState(l)
    void window.api.config.set({ language: l })
  }

  const t = (key: string, vars?: Record<string, string | number>): string => {
    let s = DICTS[lang]?.[key] ?? DICTS['zh-CN'][key] ?? key
    if (vars) {
      for (const k of Object.keys(vars)) {
        s = s.replace(new RegExp(`\\{${k}\\}`, 'g'), String(vars[k]))
      }
    }
    return s
  }

  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>
}

export function useLang(): LangCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useLang must be used within LanguageProvider')
  return c
}

export function useT(): (key: string, vars?: Record<string, string | number>) => string {
  return useLang().t
}

/** 相对时间格式化。 */
export function formatTime(ts: number, t: LangCtx['t']): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return t('justNow')
  if (diff < 3_600_000) return t('minutesAgo', { n: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t('hoursAgo', { n: Math.floor(diff / 3_600_000) })
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
