import { contextBridge, ipcRenderer } from 'electron'
import type {
  AddMessageInput,
  ChatSendRequest,
  ConfigPublic,
  ConvRow,
  Language,
  MaskedApiKey,
  MemoryView,
  Model,
  MsgRow,
  ReasoningEffort,
  StreamEvent,
  Theme
} from '../shared/types'

// 通过 contextBridge 向渲染进程暴露受控 API（contextIsolation 下唯一桥梁）。
const api = {
  ping: () => 'pong',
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
    list: (): Promise<MaskedApiKey[]> => ipcRenderer.invoke('apiKeys:list'),
    add: (plain: string): Promise<MaskedApiKey | null> => ipcRenderer.invoke('apiKeys:add', plain),
    setActive: (id: string): Promise<boolean> => ipcRenderer.invoke('apiKeys:setActive', id),
    delete: (id: string): Promise<boolean> => ipcRenderer.invoke('apiKeys:delete', id)
  },
  chat: {
    send: (req: ChatSendRequest): Promise<boolean> => ipcRenderer.invoke('chat:send', req),
    onStream: (cb: (e: StreamEvent) => void): (() => void) => {
      const listener = (_e: unknown, data: StreamEvent): void => cb(data)
      ipcRenderer.on('chat:stream', listener)
      return () => ipcRenderer.removeListener('chat:stream', listener)
    }
  },
  db: {
    createConversation: (title?: string): Promise<ConvRow> =>
      ipcRenderer.invoke('db:createConversation', title),
    listConversations: (): Promise<ConvRow[]> => ipcRenderer.invoke('db:listConversations'),
    getMessages: (convId: string): Promise<MsgRow[]> =>
      ipcRenderer.invoke('db:getMessages', convId),
    addMessage: (convId: string, input: AddMessageInput): Promise<MsgRow> =>
      ipcRenderer.invoke('db:addMessage', convId, input),
    renameConversation: (id: string, title: string): Promise<boolean> =>
      ipcRenderer.invoke('db:renameConversation', id, title),
    deleteConversation: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('db:deleteConversation', id)
  },
  memory: {
    get: (): Promise<MemoryView> => ipcRenderer.invoke('memory:get'),
    deleteMemory: (id: string): Promise<boolean> => ipcRenderer.invoke('memory:deleteMemory', id),
    reset: (): Promise<boolean> => ipcRenderer.invoke('memory:reset')
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
