import { BrowserWindow, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { streamChat } from './deepseek'
import {
  addApiKey,
  deleteApiKey,
  listApiKeys,
  loadConfig,
  saveConfig,
  setActiveApiKey
} from './store'
import {
  addMessage,
  clearAllMemory,
  createConversation,
  deleteConversation,
  deleteMemory,
  getConversationMessages,
  listConversations,
  renameConversation
} from './db'
import { buildContextMessages, getMemoryView, maybeExtract, maybeSummarize } from './memory'
import { isTrustedRenderer, parseExternalUrl } from './security'
import {
  addMessageInputSchema,
  apiKeySchema,
  chatSendRequestSchema,
  configPatchSchema,
  idSchema,
  keyIdSchema,
  openExternalSchema,
  titleSchema
} from './schemas'
import type { ConfigPublic, MaskedApiKey, MemoryView } from '../shared/types'

type Trusted = true | { error: string }

/** 统一信任校验：来源 origin + 主窗口 + 销毁状态。失败返回稳定错误码（不泄漏内部信息）。 */
function assertTrusted(e: IpcMainInvokeEvent): Trusted {
  if (!isTrustedRenderer(e.senderFrame?.url)) return { error: 'UNTRUSTED_SENDER' }
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win || win.isDestroyed()) return { error: 'INVALID_WINDOW' }
  return true
}

const BAD = { error: 'BAD_REQUEST' }

export function registerIpc(): void {
  // ---- 配置 ----
  ipcMain.handle('config:get', (e): ConfigPublic | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const c = loadConfig()
    return {
      model: c.model,
      thinking: c.thinking,
      reasoningEffort: c.reasoningEffort,
      theme: c.theme,
      language: c.language,
      hasApiKey: c.apiKeys.some((k) => k.id === c.activeKeyId)
    }
  })

  ipcMain.handle('config:set', (e, raw: unknown): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const patch = configPatchSchema.safeParse(raw)
    if (!patch.success) return BAD
    saveConfig(patch.data)
    return true
  })

  // ---- API Key 历史 ----
  ipcMain.handle('apiKeys:list', (e): MaskedApiKey[] | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    return listApiKeys()
  })

  ipcMain.handle('apiKeys:add', (e, raw: unknown): MaskedApiKey | null | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const key = apiKeySchema.safeParse(raw)
    if (!key.success) return BAD
    return addApiKey(key.data)
  })

  ipcMain.handle('apiKeys:setActive', (e, rawId: unknown): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = keyIdSchema.safeParse(rawId)
    if (!id.success) return BAD
    setActiveApiKey(id.data)
    return true
  })

  ipcMain.handle('apiKeys:delete', (e, rawId: unknown): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = keyIdSchema.safeParse(rawId)
    if (!id.success) return BAD
    deleteApiKey(id.data)
    return true
  })

  // ---- 外链受控打开（主进程二次校验协议，防被攻陷 renderer 绕过）----
  ipcMain.handle('app:openExternal', async (e, rawUrl: unknown): Promise<boolean | Trusted> => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const url = openExternalSchema.safeParse(rawUrl)
    if (!url.success) return BAD
    const safe = parseExternalUrl(url.data)
    if (!safe) return { error: 'DISALLOWED_URL' }
    await shell.openExternal(safe)
    return true
  })

  // ---- 聊天：渲染进程只传对话 ID + 模型选项；主进程组装上下文并并行抽取记忆 ----
  ipcMain.handle('chat:send', async (e, raw: unknown): Promise<boolean | Trusted> => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const req = chatSendRequestSchema.safeParse(raw)
    if (!req.success) return BAD
    const { conversationId, model: reqModel, thinking: reqThinking, reasoningEffort } = req.data

    const messages = buildContextMessages(conversationId)
    const cfg = loadConfig()
    const model = reqModel ?? cfg.model
    const thinking = reqThinking ?? cfg.thinking

    // 并行：回复流式生成的同时抽取记忆（基于含新用户消息的近几轮）
    void maybeExtract(conversationId)

    let accContent = ''
    let accReasoning = ''
    let failed = false

    await streamChat(
      { messages, model, thinking, reasoningEffort },
      (evt) => {
        if (evt.type === 'content') accContent += evt.content
        else if (evt.type === 'reasoning') accReasoning += evt.content
        else if (evt.type === 'error') failed = true
        e.sender.send('chat:stream', evt)
      }
    )

    // 落盘助手回复
    void addMessage(conversationId, 'assistant', accContent, accReasoning || null, model)

    if (!failed) {
      void maybeSummarize(conversationId)
    }
    return true
  })

  // ---- 对话与消息持久化 ----
  ipcMain.handle('db:createConversation', (e, rawTitle?: unknown) => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    if (rawTitle !== undefined) {
      const t = titleSchema.safeParse(rawTitle)
      if (!t.success) return BAD
      return createConversation(t.data)
    }
    return createConversation()
  })

  ipcMain.handle('db:listConversations', (e) => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    return listConversations()
  })

  ipcMain.handle('db:getMessages', (e, rawId: unknown) => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    if (!id.success) return BAD
    return getConversationMessages(id.data)
  })

  ipcMain.handle('db:addMessage', (e, rawConvId: unknown, rawInput: unknown) => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const convId = idSchema.safeParse(rawConvId)
    const input = addMessageInputSchema.safeParse(rawInput)
    if (!convId.success || !input.success) return BAD
    return addMessage(
      convId.data,
      input.data.role,
      input.data.content,
      input.data.reasoning ?? null,
      input.data.model ?? null
    )
  })

  ipcMain.handle('db:renameConversation', (e, rawId: unknown, rawTitle: unknown): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    const title = titleSchema.safeParse(rawTitle)
    if (!id.success || !title.success) return BAD
    renameConversation(id.data, title.data)
    return true
  })

  ipcMain.handle('db:deleteConversation', (e, rawId: unknown): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    if (!id.success) return BAD
    deleteConversation(id.data)
    return true
  })

  // ---- 记忆库（只读视图 + 删除 + 重置）----
  ipcMain.handle('memory:get', (e): MemoryView | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    return getMemoryView()
  })

  ipcMain.handle('memory:deleteMemory', (e, rawId: unknown): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    if (!id.success) return BAD
    deleteMemory(id.data)
    return true
  })

  ipcMain.handle('memory:reset', (e): boolean | Trusted => {
    if (assertTrusted(e) !== true) return { error: 'UNTRUSTED_SENDER' }
    clearAllMemory()
    return true
  })
}
