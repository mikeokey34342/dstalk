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

export {}

declare global {
  interface Window {
    api: {
      ping: () => string
      app: {
        openExternal: (url: string) => Promise<boolean>
      }
      config: {
        get: () => Promise<ConfigPublic>
        set: (patch: {
          model?: Model
          thinking?: boolean
          reasoningEffort?: ReasoningEffort
          theme?: Theme
          language?: Language
        }) => Promise<boolean>
      }
      apiKeys: {
        list: () => Promise<MaskedApiKey[]>
        add: (plain: string) => Promise<MaskedApiKey | null>
        setActive: (id: string) => Promise<boolean>
        delete: (id: string) => Promise<boolean>
      }
      chat: {
        send: (req: ChatSendRequest) => Promise<boolean>
        onStream: (cb: (e: StreamEvent) => void) => () => void
      }
      db: {
        createConversation: (title?: string) => Promise<ConvRow>
        listConversations: () => Promise<ConvRow[]>
        getMessages: (convId: string) => Promise<MsgRow[]>
        addMessage: (convId: string, input: AddMessageInput) => Promise<MsgRow>
        renameConversation: (id: string, title: string) => Promise<boolean>
        deleteConversation: (id: string) => Promise<boolean>
      }
      memory: {
        get: () => Promise<MemoryView>
        deleteMemory: (id: string) => Promise<boolean>
        reset: () => Promise<boolean>
      }
    }
  }
}
