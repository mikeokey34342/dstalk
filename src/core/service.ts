import { CoreDatabase } from './database'
import { DeepSeekClient } from './deepseek-client'
import { RunEngine, type ModelTurnExecutor } from './run-engine'
import { MemoryService } from './memory-service'
import type { MemoryView, RunEventEnvelope, StartRunRequest } from '../shared/types'

interface ProfileDocument {
  summary?: string
  facts?: string[]
}

interface PersonaDocument {
  summary?: string
  rules?: string[]
}

function parseDocument<T extends object>(value: string | null): T {
  if (!value) return {} as T
  try {
    return JSON.parse(value) as T
  } catch {
    return {} as T
  }
}

export class CoreService {
  readonly database: CoreDatabase
  readonly runs: RunEngine

  constructor(
    databasePath: string,
    options: {
      emitEvent?: (event: RunEventEnvelope) => void
      createModel?: (apiKey: string) => ModelTurnExecutor
    } = {}
  ) {
    this.database = new CoreDatabase(databasePath)
    const createModel = options.createModel ?? ((apiKey: string) => new DeepSeekClient(apiKey))
    const memory = new MemoryService(this.database, createModel)
    this.runs = new RunEngine(
      this.database,
      createModel,
      options.emitEvent ?? (() => {}),
      {
        afterChatCompleted: (conversationId, apiKey) =>
          memory.afterSuccessfulChat(conversationId, apiKey)
      }
    )
  }

  open(): void {
    this.database.open()
    this.database.recoverInterruptedRuns()
  }

  close(): void {
    this.database.close()
  }

  async dispatch(method: string, raw: unknown): Promise<unknown> {
    const payload = (raw ?? {}) as Record<string, unknown>
    switch (method) {
      case 'conversations.create':
        return this.database.createConversation(
          typeof payload.title === 'string' ? payload.title : '新对话'
        )
      case 'conversations.list':
        return this.database.listConversations()
      case 'conversations.messages':
        return this.database.getConversationMessages(String(payload.conversationId))
      case 'conversations.rename':
        this.database.renameConversation(String(payload.id), String(payload.title))
        return true
      case 'conversations.delete':
        this.database.deleteConversation(String(payload.id))
        return true
      case 'workspace.set':
        this.database.setWorkspace(
          String(payload.conversationId),
          String(payload.rootPath),
          String(payload.canonicalPath)
        )
        return true
      case 'workspace.get':
        return this.database.getWorkspace(String(payload.conversationId))
      case 'workspace.clear':
        this.database.clearWorkspace(String(payload.conversationId))
        return true
      case 'runs.start':
        return this.runs.start(
          (payload.request ?? payload) as StartRunRequest,
          String((payload.secrets as Record<string, unknown> | undefined)?.deepseek ?? ''),
          typeof (payload.secrets as Record<string, unknown> | undefined)?.tavily === 'string'
            ? String((payload.secrets as Record<string, unknown>).tavily)
            : undefined
        )
      case 'runs.cancel':
        return this.runs.cancel(String(payload.runId))
      case 'runs.resume':
        return this.runs.resume(
          String(payload.runId),
          String((payload.secrets as Record<string, unknown> | undefined)?.deepseek ?? ''),
          typeof (payload.secrets as Record<string, unknown> | undefined)?.tavily === 'string'
            ? String((payload.secrets as Record<string, unknown>).tavily)
            : undefined
        )
      case 'runs.resolveApproval':
        return this.runs.resolveApproval(String(payload.runId), {
          approvalId: String(payload.approvalId),
          decision: payload.decision as 'allow_once' | 'allow_run' | 'deny'
        })
      case 'runs.get':
        return this.database.getRun(String(payload.runId))
      case 'runs.list':
        return this.database.listRuns(String(payload.conversationId))
      case 'runs.activeAgent':
        return this.database.getOpenAgentRun()
      case 'runs.events':
        return this.database.listRunEvents(String(payload.runId))
      case 'runs.status':
        this.database.updateRunStatus(
          String(payload.runId),
          payload.status as never,
          typeof payload.errorCode === 'string' ? payload.errorCode : null
        )
        return true
      case 'memory.get':
        return this.getMemoryView()
      case 'memory.delete':
        this.database.deleteMemory(String(payload.id))
        return true
      case 'memory.reset':
        this.database.clearAllMemory()
        return true
      default:
        throw new Error('UNKNOWN_CORE_METHOD')
    }
  }

  private getMemoryView(): MemoryView {
    const user = parseDocument<ProfileDocument>(this.database.getKv('user_profile', 'document'))
    const persona = parseDocument<PersonaDocument>(this.database.getKv('ai_persona', 'document'))
    const memories = this.database.listMemories()
    return {
      userSummary: user.summary ?? '',
      userFacts: Array.isArray(user.facts) ? user.facts : [],
      aiSummary: persona.summary ?? '',
      aiRules: Array.isArray(persona.rules) ? persona.rules : [],
      memories,
      memoryCount: memories.length
    }
  }
}
