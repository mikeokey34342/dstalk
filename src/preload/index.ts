import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentEventRecord,
  AgentRunRow,
  ApprovalDecision,
  ConfigPublic,
  ConversationWorkspace,
  ConvRow,
  Language,
  MaskedApiKey,
  MemoryView,
  Model,
  MsgRow,
  ReasoningEffort,
  RunEventEnvelope,
  SecretProvider,
  StartRunRequest,
  Theme
} from '../shared/types'

const api = {
  ping: (): string => 'pong',
  app: {
    openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('app:openExternal', url)
  },
  config: {
    get: (): Promise<ConfigPublic> => ipcRenderer.invoke('config:get'),
    set: (patch: {
      model?: Model
      thinking?: boolean
      reasoningEffort?: ReasoningEffort
      theme?: Theme
      language?: Language
    }): Promise<boolean> => ipcRenderer.invoke('config:set', patch)
  },
  apiKeys: {
    list: (): Promise<MaskedApiKey[]> => ipcRenderer.invoke('secrets:list', 'deepseek'),
    add: (plain: string): Promise<MaskedApiKey | null> =>
      ipcRenderer.invoke('secrets:add', 'deepseek', plain),
    setActive: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('secrets:setActive', 'deepseek', id),
    delete: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('secrets:delete', 'deepseek', id)
  },
  secrets: {
    list: (provider: SecretProvider): Promise<MaskedApiKey[]> =>
      ipcRenderer.invoke('secrets:list', provider),
    add: (provider: SecretProvider, secret: string): Promise<MaskedApiKey | null> =>
      ipcRenderer.invoke('secrets:add', provider, secret),
    delete: (provider: SecretProvider, id: string): Promise<boolean> =>
      ipcRenderer.invoke('secrets:delete', provider, id),
    setActive: (provider: SecretProvider, id: string): Promise<boolean> =>
      ipcRenderer.invoke('secrets:setActive', provider, id)
  },
  db: {
    createConversation: (title?: string): Promise<ConvRow> =>
      ipcRenderer.invoke('db:createConversation', title),
    listConversations: (): Promise<ConvRow[]> => ipcRenderer.invoke('db:listConversations'),
    getMessages: (conversationId: string): Promise<MsgRow[]> =>
      ipcRenderer.invoke('db:getMessages', conversationId),
    renameConversation: (id: string, title: string): Promise<boolean> =>
      ipcRenderer.invoke('db:renameConversation', id, title),
    deleteConversation: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('db:deleteConversation', id)
  },
  workspace: {
    choose: (conversationId: string): Promise<ConversationWorkspace | null> =>
      ipcRenderer.invoke('workspace:choose', conversationId),
    get: (conversationId: string): Promise<ConversationWorkspace | null> =>
      ipcRenderer.invoke('workspace:get', conversationId),
    clear: (conversationId: string): Promise<boolean> =>
      ipcRenderer.invoke('workspace:clear', conversationId)
  },
  runs: {
    start: (request: StartRunRequest): Promise<AgentRunRow> =>
      ipcRenderer.invoke('runs:start', request),
    cancel: (runId: string): Promise<boolean> => ipcRenderer.invoke('runs:cancel', runId),
    resume: (runId: string): Promise<boolean> => ipcRenderer.invoke('runs:resume', runId),
    resolveApproval: (resolution: {
      runId: string
      approvalId: string
      decision: ApprovalDecision
    }): Promise<boolean> => ipcRenderer.invoke('runs:resolveApproval', resolution),
    get: (runId: string): Promise<AgentRunRow | null> => ipcRenderer.invoke('runs:get', runId),
    list: (conversationId: string): Promise<AgentRunRow[]> =>
      ipcRenderer.invoke('runs:list', conversationId),
    activeAgent: (): Promise<AgentRunRow | null> => ipcRenderer.invoke('runs:activeAgent'),
    events: (runId: string): Promise<AgentEventRecord[]> =>
      ipcRenderer.invoke('runs:events', runId),
    onEvent: (callback: (event: RunEventEnvelope) => void): (() => void) => {
      const listener = (_event: unknown, data: RunEventEnvelope): void => callback(data)
      ipcRenderer.on('runs:event', listener)
      return () => ipcRenderer.removeListener('runs:event', listener)
    }
  },
  memory: {
    get: (): Promise<MemoryView> => ipcRenderer.invoke('memory:get'),
    deleteMemory: (id: string): Promise<boolean> => ipcRenderer.invoke('memory:deleteMemory', id),
    reset: (): Promise<boolean> => ipcRenderer.invoke('memory:reset')
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
