import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { realpathSync } from 'fs'
import type { CoreRpc } from './core-client'
import {
  addSecret,
  deleteSecret,
  getSecret,
  listSecrets,
  loadConfig,
  saveConfig,
  setActiveSecret
} from './store'
import { isTrustedRenderer, parseExternalUrl } from './security'
import {
  apiKeySchema,
  approvalResolutionSchema,
  configPatchSchema,
  idSchema,
  keyIdSchema,
  openExternalSchema,
  runIdSchema,
  secretProviderSchema,
  startRunRequestSchema,
  titleSchema
} from './schemas'
import type { ConfigPublic, SecretProvider } from '../shared/types'

type Trusted = true | { error: string }
const BAD = { error: 'BAD_REQUEST' }

function assertTrusted(event: IpcMainInvokeEvent): Trusted {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    return { error: 'UNTRUSTED_SENDER' }
  }
  if (!isTrustedRenderer(event.senderFrame?.url)) return { error: 'UNTRUSTED_SENDER' }
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window.isDestroyed()) return { error: 'INVALID_WINDOW' }
  return true
}

function publicConfig(): ConfigPublic {
  const config = loadConfig()
  return {
    model: config.model,
    thinking: config.thinking,
    reasoningEffort: config.reasoningEffort,
    theme: config.theme,
    language: config.language,
    hasApiKey: Boolean(getSecret('deepseek')),
    hasTavilyKey: Boolean(getSecret('tavily'))
  }
}

function provider(raw: unknown): SecretProvider | null {
  const parsed = secretProviderSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function registerIpc(core: CoreRpc): void {
  core.onEvent((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('runs:event', event)
    }
  })

  ipcMain.handle('config:get', (event): ConfigPublic | Trusted => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    return publicConfig()
  })
  ipcMain.handle('config:set', (event, raw: unknown): boolean | Trusted => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const patch = configPatchSchema.safeParse(raw)
    if (!patch.success) return BAD
    saveConfig(patch.data)
    return true
  })

  ipcMain.handle('secrets:list', (event, rawProvider: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const value = provider(rawProvider)
    return value ? listSecrets(value) : BAD
  })
  ipcMain.handle('secrets:add', (event, rawProvider: unknown, rawSecret: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const value = provider(rawProvider)
    const secret = apiKeySchema.safeParse(rawSecret)
    return value && secret.success ? addSecret(value, secret.data) : BAD
  })
  ipcMain.handle('secrets:delete', (event, rawProvider: unknown, rawId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const value = provider(rawProvider)
    const id = keyIdSchema.safeParse(rawId)
    if (!value || !id.success) return BAD
    deleteSecret(value, id.data)
    return true
  })
  ipcMain.handle('secrets:setActive', (event, rawProvider: unknown, rawId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const value = provider(rawProvider)
    const id = keyIdSchema.safeParse(rawId)
    if (!value || !id.success) return BAD
    setActiveSecret(value, id.data)
    return true
  })

  ipcMain.handle('app:openExternal', async (event, rawUrl: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const url = openExternalSchema.safeParse(rawUrl)
    if (!url.success) return BAD
    const safe = parseExternalUrl(url.data)
    if (!safe) return { error: 'DISALLOWED_URL' }
    await shell.openExternal(safe)
    return true
  })

  ipcMain.handle('db:createConversation', async (event, rawTitle?: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const title = rawTitle === undefined ? undefined : titleSchema.safeParse(rawTitle)
    if (title && !title.success) return BAD
    return core.request('conversations.create', {
      title: title && title.success ? title.data : undefined
    })
  })
  ipcMain.handle('db:listConversations', (event) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    return core.request('conversations.list')
  })
  ipcMain.handle('db:getMessages', (event, rawId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    return id.success ? core.request('conversations.messages', { conversationId: id.data }) : BAD
  })
  ipcMain.handle('db:renameConversation', (event, rawId: unknown, rawTitle: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    const title = titleSchema.safeParse(rawTitle)
    return id.success && title.success
      ? core.request('conversations.rename', { id: id.data, title: title.data })
      : BAD
  })
  ipcMain.handle('db:deleteConversation', (event, rawId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    return id.success ? core.request('conversations.delete', { id: id.data }) : BAD
  })

  ipcMain.handle('workspace:choose', async (event, rawConversationId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const conversationId = idSchema.safeParse(rawConversationId)
    if (!conversationId.success) return BAD
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return { error: 'INVALID_WINDOW' }
    const selection = await dialog.showOpenDialog(window, {
      title: 'Choose Agent workspace',
      properties: ['openDirectory', 'createDirectory']
    })
    if (selection.canceled || !selection.filePaths[0]) return null
    const rootPath = selection.filePaths[0]
    const canonicalPath = realpathSync.native(rootPath)
    await core.request('workspace.set', {
      conversationId: conversationId.data,
      rootPath,
      canonicalPath
    })
    return core.request('workspace.get', { conversationId: conversationId.data })
  })
  ipcMain.handle('workspace:get', (event, rawConversationId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawConversationId)
    return id.success ? core.request('workspace.get', { conversationId: id.data }) : BAD
  })
  ipcMain.handle('workspace:clear', (event, rawConversationId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawConversationId)
    return id.success ? core.request('workspace.clear', { conversationId: id.data }) : BAD
  })

  ipcMain.handle('runs:start', (event, raw: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const request = startRunRequestSchema.safeParse(raw)
    if (!request.success) return BAD
    const config = loadConfig()
    return core.request('runs.start', {
      request: {
        ...request.data,
        model: request.data.model ?? config.model,
        thinking: request.data.thinking ?? config.thinking,
        reasoningEffort: request.data.reasoningEffort ?? config.reasoningEffort
      },
      secrets: { deepseek: getSecret('deepseek'), tavily: getSecret('tavily') }
    })
  })
  ipcMain.handle('runs:cancel', (event, rawRunId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const runId = runIdSchema.safeParse(rawRunId)
    return runId.success ? core.request('runs.cancel', { runId: runId.data }) : BAD
  })
  ipcMain.handle('runs:resume', (event, rawRunId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const runId = runIdSchema.safeParse(rawRunId)
    return runId.success
      ? core.request('runs.resume', {
          runId: runId.data,
          secrets: { deepseek: getSecret('deepseek'), tavily: getSecret('tavily') }
        })
      : BAD
  })
  ipcMain.handle('runs:resolveApproval', (event, raw: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const resolution = approvalResolutionSchema.safeParse(raw)
    return resolution.success ? core.request('runs.resolveApproval', resolution.data) : BAD
  })
  ipcMain.handle('runs:get', (event, rawRunId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const runId = runIdSchema.safeParse(rawRunId)
    return runId.success ? core.request('runs.get', { runId: runId.data }) : BAD
  })
  ipcMain.handle('runs:list', (event, rawConversationId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawConversationId)
    return id.success ? core.request('runs.list', { conversationId: id.data }) : BAD
  })
  ipcMain.handle('runs:activeAgent', (event) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    return core.request('runs.activeAgent')
  })
  ipcMain.handle('runs:events', (event, rawRunId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const runId = runIdSchema.safeParse(rawRunId)
    return runId.success ? core.request('runs.events', { runId: runId.data }) : BAD
  })

  ipcMain.handle('memory:get', (event) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    return core.request('memory.get')
  })
  ipcMain.handle('memory:deleteMemory', (event, rawId: unknown) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    const id = idSchema.safeParse(rawId)
    return id.success ? core.request('memory.delete', { id: id.data }) : BAD
  })
  ipcMain.handle('memory:reset', (event) => {
    if (assertTrusted(event) !== true) return { error: 'UNTRUSTED_SENDER' }
    return core.request('memory.reset')
  })
}
