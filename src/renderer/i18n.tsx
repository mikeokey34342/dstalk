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

Object.assign(zhCN, {
  chatMode: '聊天',
  agentMode: 'Agent',
  chooseWorkspace: '选择工作区',
  agentRun: 'Agent 运行',
  chatRun: '聊天请求',
  currentPlan: '当前计划',
  approvalRequired: '需要你的授权',
  allowOnce: '允许一次',
  allowRun: '本次任务允许相同操作',
  allowFileForRun: '本次任务允许修改此文件',
  deny: '拒绝',
  stopRun: '停止',
  continueRun: '继续',
  tavilyKeyLabel: 'Tavily API 密钥（网页搜索）',
  tavilyKeyPlaceholder: '粘贴 Tavily API Key',
  tavilyKeyHint: '密钥使用系统密钥环加密，只传给 Core；未配置时仅 web_search 不可用。',
  'runStatus.queued': '排队中',
  'runStatus.running': '运行中',
  'runStatus.awaiting_approval': '等待授权',
  'runStatus.awaiting_user': '等待继续',
  'runStatus.cancelling': '正在停止',
  'runStatus.completed': '已完成',
  'runStatus.failed': '失败',
  'runStatus.cancelled': '已取消',
  'runStatus.interrupted': '已中断',
  'toolStatus.requested': '已请求',
  'toolStatus.awaiting_approval': '等待授权',
  'toolStatus.running': '执行中',
  'toolStatus.completed': '已完成',
  'toolStatus.failed': '失败',
  'risk.write': '文件修改',
  'risk.process': '进程执行',
  'risk.shell': 'PowerShell（每次授权）',
  'error.AGENT_RUN_ALREADY_ACTIVE': '已有一个未结束的 Agent，请先继续或结束该任务。',
  'error.WORKSPACE_REQUIRED': '请先为当前对话选择工作区。',
  'error.NO_API_KEY': '未配置 DeepSeek API Key。',
  'error.APPROVAL_REQUIRES_RESUME': 'Core 已重启，旧授权已失效；请点击继续以重新检查并申请授权。',
  'error.CORE_RESTARTED': 'Core 已重启，此运行已安全中断。',
  'error.REQUEST_CANCELLED': '运行已由用户取消。',
  'error.FIRST_BYTE_TIMEOUT': '模型首字节等待超时。',
  'error.STREAM_IDLE_TIMEOUT': '模型流长时间无数据，已超时。',
  'error.MODEL_REQUEST_TIMEOUT': '模型请求超过总时限。',
  'error.MODEL_TURN_TIMEOUT': '模型回合超过总时限。',
  'error.WEB_SEARCH_TIMEOUT': '网页搜索请求超时。',
  'error.MISSING_PROVIDER_KEY': '未配置 Tavily API Key，网页搜索暂不可用。',
  'error.TOOL_DENIED': '工具调用已被拒绝。',
  'error.HASH_MISMATCH': '文件已被其他操作修改，请重新读取后再修改。',
  'error.FILE_CHANGED_SINCE_READ': '文件已被其他操作修改，请重新读取后再修改。',
  'error.AGENT_HARD_TURN_LIMIT': 'Agent 已达到 100 回合硬上限。',
  'error.TOO_MANY_TOOL_CALLS': '模型单回合请求的工具数量超过上限。',
  'error.PROCESS_TIMEOUT': '进程执行超时。',
  'error.FETCH_TIMEOUT': '网页请求超时。'
})

Object.assign(enUS, {
  chatMode: 'Chat',
  agentMode: 'Agent',
  chooseWorkspace: 'Choose workspace',
  agentRun: 'Agent run',
  chatRun: 'Chat request',
  currentPlan: 'Current plan',
  approvalRequired: 'Your approval is required',
  allowOnce: 'Allow once',
  allowRun: 'Allow identical call for this run',
  allowFileForRun: 'Allow this file for this run',
  deny: 'Deny',
  stopRun: 'Stop',
  continueRun: 'Continue',
  tavilyKeyLabel: 'Tavily API key (web search)',
  tavilyKeyPlaceholder: 'Paste Tavily API Key',
  tavilyKeyHint:
    'Encrypted by the system keyring and sent only to Core. Without it, only web_search is unavailable.',
  'runStatus.queued': 'Queued',
  'runStatus.running': 'Running',
  'runStatus.awaiting_approval': 'Awaiting approval',
  'runStatus.awaiting_user': 'Awaiting continuation',
  'runStatus.cancelling': 'Stopping',
  'runStatus.completed': 'Completed',
  'runStatus.failed': 'Failed',
  'runStatus.cancelled': 'Cancelled',
  'runStatus.interrupted': 'Interrupted',
  'toolStatus.requested': 'Requested',
  'toolStatus.awaiting_approval': 'Awaiting approval',
  'toolStatus.running': 'Running',
  'toolStatus.completed': 'Completed',
  'toolStatus.failed': 'Failed',
  'risk.write': 'File change',
  'risk.process': 'Process execution',
  'risk.shell': 'PowerShell (approval every time)',
  'error.AGENT_RUN_ALREADY_ACTIVE': 'Another Agent is unfinished. Continue or finish it first.',
  'error.WORKSPACE_REQUIRED': 'Choose a workspace for this conversation first.',
  'error.NO_API_KEY': 'No DeepSeek API key is configured.',
  'error.APPROVAL_REQUIRES_RESUME': 'Core restarted and the old approval expired. Continue to re-check and request approval again.',
  'error.CORE_RESTARTED': 'Core restarted and this run was safely interrupted.',
  'error.REQUEST_CANCELLED': 'The run was cancelled by the user.',
  'error.FIRST_BYTE_TIMEOUT': 'Timed out waiting for the model\'s first byte.',
  'error.STREAM_IDLE_TIMEOUT': 'The model stream was idle for too long.',
  'error.MODEL_REQUEST_TIMEOUT': 'The model request exceeded its total time limit.',
  'error.MODEL_TURN_TIMEOUT': 'The model turn exceeded its total time limit.',
  'error.WEB_SEARCH_TIMEOUT': 'The web search request timed out.',
  'error.MISSING_PROVIDER_KEY': 'No Tavily API key is configured; web search is unavailable.',
  'error.TOOL_DENIED': 'The tool call was denied.',
  'error.HASH_MISMATCH': 'The file changed since it was read. Read it again before editing.',
  'error.FILE_CHANGED_SINCE_READ': 'The file changed since it was read. Read it again before editing.',
  'error.AGENT_HARD_TURN_LIMIT': 'The Agent reached the 100-turn hard limit.',
  'error.TOO_MANY_TOOL_CALLS': 'The model requested too many tools in one turn.',
  'error.PROCESS_TIMEOUT': 'The process timed out.',
  'error.FETCH_TIMEOUT': 'The web request timed out.'
})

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

export function formatError(code: string, t: LangCtx['t']): string {
  const stableCode = code.split(':', 1)[0]
  const key = `error.${stableCode}`
  const translated = t(key)
  return translated === key ? code : translated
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
