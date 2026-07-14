import { randomUUID } from 'crypto'
import type {
  FunctionToolCall,
  ModelDelta,
  ModelMessage,
  ModelTurnRequest,
  ModelTurnResult
} from './deepseek-client'
import type {
  AgentRunRow,
  ApprovalDecision,
  RunEvent,
  RunEventEnvelope,
  StartRunRequest
} from '../shared/types'
import { CoreDatabase } from './database'
import { createAgentTools, type AgentToolRegistry } from './tools/agent-tools'
import type { PreparedTool, ToolExecutionResult } from './tools/workspace-tools'

export interface ModelTurnExecutor {
  streamTurn(
    request: ModelTurnRequest,
    onDelta: (delta: ModelDelta) => void,
    signal?: AbortSignal
  ): Promise<ModelTurnResult>
}

export interface RunEngineOptions {
  batchTurnLimit?: number
  hardTurnLimit?: number
  maxToolsPerTurn?: number
  createTools?: (workspaceRoot: string, tavilyKey?: string) => AgentToolRegistry
  afterChatCompleted?: (conversationId: string, apiKey: string) => Promise<void>
}

interface RunContext {
  run: AgentRunRow
  request: StartRunRequest
  apiKey: string
  tavilyKey?: string
  messages: ModelMessage[]
  totalTurns: number
  batchTurns: number
  allowedScopes: Set<string>
  hasExecutedSideEffect: boolean
}

interface ActiveRun {
  controller: AbortController
  promise: Promise<void>
  seq: number
  conversationId: string
  context: RunContext
}

interface PendingApproval {
  approvalId: string
  resolve: (decision: ApprovalDecision) => void
}

interface PreparedCall {
  call: FunctionToolCall
  prepared?: PreparedTool
  prepareError?: string
}

function buildSystemPrompt(db: CoreDatabase, conversationId: string, mode: 'chat' | 'agent'): string {
  const sections: string[] = []
  const user = db.getKv('user_profile', 'document')
  const persona = db.getKv('ai_persona', 'document')
  const summary = db.getLatestSummary(conversationId)
  const memories = db.listMemories(30)
  if (user) sections.push(`[User profile]\n${user}`)
  if (persona) sections.push(`[Assistant behavior]\n${persona}`)
  if (summary?.summary) sections.push(`[Earlier conversation summary]\n${summary.summary}`)
  if (memories.length) {
    sections.push(`[Long-term memory]\n${memories.map((item) => `- ${item.content}`).join('\n')}`)
  }
  if (mode === 'agent') {
    sections.push(
      'You are performing a local Agent task. Use only the supplied tools, remain inside the selected workspace, respect every approval boundary, keep the plan current, and never claim an action succeeded unless its tool result confirms it.'
    )
  }
  return sections.join('\n\n')
}

function buildMessages(db: CoreDatabase, conversationId: string, mode: 'chat' | 'agent'): ModelMessage[] {
  const system = buildSystemPrompt(db, conversationId, mode)
  const history: ModelMessage[] = db.getConversationMessages(conversationId).map((message) => ({
    role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
    content: message.content
  }))
  return system ? [{ role: 'system', content: system }, ...history] : history
}

function errorCode(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'RUN_FAILED'
}

function parseArguments(call: FunctionToolCall): unknown {
  try {
    return JSON.parse(call.function.arguments || '{}')
  } catch {
    throw new Error('INVALID_TOOL_ARGUMENTS_JSON')
  }
}

export class RunEngine {
  private readonly active = new Map<string, ActiveRun>()
  private readonly paused = new Map<string, RunContext>()
  private readonly approvals = new Map<string, PendingApproval>()
  private readonly batchTurnLimit: number
  private readonly hardTurnLimit: number
  private readonly maxToolsPerTurn: number
  private readonly createTools: (workspaceRoot: string, tavilyKey?: string) => AgentToolRegistry
  private readonly afterChatCompleted?: (conversationId: string, apiKey: string) => Promise<void>

  constructor(
    private readonly database: CoreDatabase,
    private readonly createModel: (apiKey: string) => ModelTurnExecutor,
    private readonly emitEvent: (event: RunEventEnvelope) => void,
    options: RunEngineOptions = {}
  ) {
    this.batchTurnLimit = options.batchTurnLimit ?? 20
    this.hardTurnLimit = options.hardTurnLimit ?? 100
    this.maxToolsPerTurn = options.maxToolsPerTurn ?? 8
    this.createTools = options.createTools ?? createAgentTools
    this.afterChatCompleted = options.afterChatCompleted
  }

  start(request: StartRunRequest, apiKey: string, tavilyKey?: string): AgentRunRow {
    if (!apiKey) throw new Error('NO_API_KEY')
    if (request.mode === 'agent') {
      if (this.database.getOpenAgentRun()) throw new Error('AGENT_RUN_ALREADY_ACTIVE')
      if (!this.database.getWorkspace(request.conversationId)) throw new Error('WORKSPACE_REQUIRED')
    }
    const run = this.database.startRun(request)
    const context: RunContext = {
      run,
      request,
      apiKey,
      tavilyKey,
      messages: buildMessages(this.database, run.conversation_id, run.mode),
      totalTurns: run.turn_count,
      batchTurns: 0,
      allowedScopes: new Set(),
      hasExecutedSideEffect: false
    }
    const active = this.launch(context)
    this.emit(run.id, active, { type: 'run.started', mode: run.mode }, run.last_event_seq)
    return run
  }

  cancel(runId: string): boolean {
    const active = this.active.get(runId)
    if (active) {
      this.persistStatus(runId, active, 'cancelling')
      active.controller.abort()
      this.approvals.get(runId)?.resolve('deny')
      return true
    }
    const run = this.database.getRun(runId)
    if (!run || !['awaiting_user', 'awaiting_approval', 'interrupted'].includes(run.status)) {
      return false
    }
    const seq = run.last_event_seq + 1
    this.database.setRunStatusAt(runId, 'cancelled', seq, 'REQUEST_CANCELLED')
    this.paused.delete(runId)
    this.approvals.delete(runId)
    this.emitEvent({
      runId,
      conversationId: run.conversation_id,
      seq,
      at: Date.now(),
      event: { type: 'run.status', status: 'cancelled', errorCode: 'REQUEST_CANCELLED' }
    })
    return true
  }

  resolveApproval(
    runId: string,
    resolution: { approvalId: string; decision: ApprovalDecision }
  ): boolean {
    const pending = this.approvals.get(runId)
    if (!pending || pending.approvalId !== resolution.approvalId) return false
    this.approvals.delete(runId)
    pending.resolve(resolution.decision)
    return true
  }

  resume(runId: string, apiKey: string, tavilyKey?: string): boolean {
    if (!apiKey || this.active.has(runId)) return false
    let context = this.paused.get(runId)
    const persistedRun = context?.run ?? this.database.getRun(runId)
    if (!persistedRun) return false
    if (persistedRun.mode === 'agent') {
      const openAgent = this.database.getOpenAgentRun()
      if (openAgent && openAgent.id !== runId) return false
    }
    if (!context) {
      const run = persistedRun
      if (!run || !['awaiting_user', 'awaiting_approval', 'interrupted'].includes(run.status)) {
        return false
      }
      const messages = buildMessages(this.database, run.conversation_id, run.mode)
      const recoveryNotice =
        'The Core process restarted. Do not assume any previously started side-effect succeeded and do not replay it automatically. Reinspect current state, update the plan, and request fresh approval before any new side effect.'
      if (messages[0]?.role === 'system') {
        messages[0] = { role: 'system', content: `${messages[0].content}\n\n${recoveryNotice}` }
      } else {
        messages.unshift({ role: 'system', content: recoveryNotice })
      }
      context = {
        run,
        request: {
          conversationId: run.conversation_id,
          mode: run.mode,
          text: '',
          model: run.model,
          thinking: Boolean(run.thinking),
          reasoningEffort: run.reasoning_effort
        },
        apiKey,
        tavilyKey,
        messages,
        totalTurns: run.turn_count,
        batchTurns: 0,
        allowedScopes: new Set(),
        hasExecutedSideEffect: true
      }
    }
    this.paused.delete(runId)
    context.apiKey = apiKey
    context.tavilyKey = tavilyKey
    context.batchTurns = 0
    const active = this.launch(context)
    this.persistStatus(runId, active, 'running')
    return true
  }

  async wait(runId: string): Promise<void> {
    await this.active.get(runId)?.promise
  }

  private launch(context: RunContext): ActiveRun {
    const controller = new AbortController()
    const current = this.database.getRun(context.run.id)
    const active: ActiveRun = {
      controller,
      seq: current?.last_event_seq ?? context.run.last_event_seq,
      conversationId: context.run.conversation_id,
      context,
      promise: Promise.resolve()
    }
    this.active.set(context.run.id, active)
    active.promise = this.execute(context, active).finally(() => {
      if (this.active.get(context.run.id) === active) this.active.delete(context.run.id)
      this.approvals.delete(context.run.id)
    })
    return active
  }

  private async execute(context: RunContext, active: ActiveRun): Promise<void> {
    try {
      if (context.run.mode === 'chat') {
        await this.executeChat(context, active)
        return
      }
      await this.executeAgent(context, active)
    } catch (error) {
      const cancelled = active.controller.signal.aborted
      const status = cancelled ? 'cancelled' : 'failed'
      this.persistStatus(
        context.run.id,
        active,
        status,
        cancelled ? 'REQUEST_CANCELLED' : errorCode(error)
      )
    }
  }

  private async executeChat(context: RunContext, active: ActiveRun): Promise<void> {
    const result = await this.modelTurn(context, active)
    if (active.controller.signal.aborted) throw new Error('REQUEST_CANCELLED')
    if (result.toolCalls.length) throw new Error('TOOLS_NOT_ALLOWED_IN_CHAT')
    this.complete(context, active, result)
    if (this.afterChatCompleted) {
      void this.afterChatCompleted(context.run.conversation_id, context.apiKey).catch(() => {})
    }
  }

  private async executeAgent(context: RunContext, active: ActiveRun): Promise<void> {
    const workspace = this.database.getWorkspace(context.run.conversation_id)
    if (!workspace) throw new Error('WORKSPACE_REQUIRED')
    const tools = this.createTools(workspace.canonical_path, context.tavilyKey)

    while (!active.controller.signal.aborted) {
      if (context.totalTurns >= this.hardTurnLimit) throw new Error('AGENT_HARD_TURN_LIMIT')
      if (context.batchTurns >= this.batchTurnLimit) {
        this.paused.set(context.run.id, context)
        this.persistStatus(context.run.id, active, 'awaiting_user', 'TURN_BATCH_LIMIT')
        return
      }

      const result = await this.modelTurn(context, active, tools)
      context.totalTurns += 1
      context.batchTurns += 1
      this.database.setRunTurnCount(context.run.id, context.totalTurns)
      if (active.controller.signal.aborted) throw new Error('REQUEST_CANCELLED')

      if (!result.toolCalls.length) {
        this.complete(context, active, result)
        return
      }
      if (result.toolCalls.length > this.maxToolsPerTurn) {
        throw new Error('TOO_MANY_TOOL_CALLS')
      }

      context.messages.push({
        role: 'assistant',
        content: result.content || null,
        reasoning_content: result.reasoning || undefined,
        tool_calls: result.toolCalls
      })
      const toolOutputs = await this.executeToolCalls(context, active, tools, result.toolCalls)
      context.messages.push(
        ...toolOutputs.map((output) => ({
          role: 'tool' as const,
          tool_call_id: output.toolCallId,
          content: output.content
        }))
      )
    }
    throw new Error('REQUEST_CANCELLED')
  }

  private async modelTurn(
    context: RunContext,
    active: ActiveRun,
    tools?: AgentToolRegistry
  ): Promise<ModelTurnResult> {
    return this.createModel(context.apiKey).streamTurn(
      {
        messages: context.messages,
        model: context.run.model,
        thinking: Boolean(context.run.thinking),
        reasoningEffort: context.run.reasoning_effort,
        mode: context.run.mode,
        tools: tools?.definitions,
        allowRetry: !context.hasExecutedSideEffect
      },
      (delta) => {
        this.emit(
          context.run.id,
          active,
          delta.type === 'content'
            ? { type: 'model.content.delta', content: delta.content }
            : { type: 'model.reasoning.delta', content: delta.content }
        )
      },
      active.controller.signal
    )
  }

  private async executeToolCalls(
    context: RunContext,
    active: ActiveRun,
    tools: AgentToolRegistry,
    calls: FunctionToolCall[]
  ): Promise<Array<{ toolCallId: string; content: string }>> {
    const preparedCalls: PreparedCall[] = []
    for (const call of calls) {
      this.persistEvent(context.run.id, active, {
        type: 'tool.requested',
        toolCallId: call.id,
        name: call.function.name,
        arguments: call.function.arguments
      })
      try {
        preparedCalls.push({
          call,
          prepared: await tools.prepare(call.function.name, parseArguments(call))
        })
      } catch (error) {
        preparedCalls.push({ call, prepareError: errorCode(error) })
      }
    }

    const allReadOnly = preparedCalls.every(
      (item) => item.prepareError || item.prepared?.risk === 'read'
    )
    if (allReadOnly) {
      return Promise.all(preparedCalls.map((item) => this.executePrepared(context, active, item)))
    }
    const outputs: Array<{ toolCallId: string; content: string }> = []
    for (const item of preparedCalls) {
      outputs.push(await this.executePrepared(context, active, item))
    }
    return outputs
  }

  private async executePrepared(
    context: RunContext,
    active: ActiveRun,
    item: PreparedCall
  ): Promise<{ toolCallId: string; content: string }> {
    const { call, prepared, prepareError } = item
    if (!prepared || prepareError) {
      const failure = prepareError ?? 'TOOL_PREPARATION_FAILED'
      this.persistEvent(context.run.id, active, {
        type: 'tool.failed',
        toolCallId: call.id,
        name: call.function.name,
        error: failure
      })
      return { toolCallId: call.id, content: JSON.stringify({ error: failure }) }
    }

    if (prepared.risk !== 'read' && !context.allowedScopes.has(prepared.approvalScope)) {
      const decision = await this.requestApproval(context.run.id, active, call, prepared)
      if (active.controller.signal.aborted) throw new Error('REQUEST_CANCELLED')
      this.persistStatus(context.run.id, active, 'running')
      if (decision === 'deny') {
        this.persistEvent(context.run.id, active, {
          type: 'tool.failed',
          toolCallId: call.id,
          name: prepared.name,
          error: 'TOOL_DENIED'
        })
        return { toolCallId: call.id, content: JSON.stringify({ error: 'TOOL_DENIED' }) }
      }
      if (decision === 'allow_run' && prepared.risk !== 'shell') {
        context.allowedScopes.add(prepared.approvalScope)
      }
    }

    this.persistEvent(context.run.id, active, {
      type: 'tool.started',
      toolCallId: call.id,
      name: prepared.name
    })
    try {
      if (prepared.risk !== 'read') context.hasExecutedSideEffect = true
      const result = await prepared.execute(active.controller.signal, {
        allowRetry: !context.hasExecutedSideEffect,
        onOutput: (content) => {
          this.emit(context.run.id, active, {
            type: 'tool.output.delta',
            toolCallId: call.id,
            content
          })
        }
      })
      if (prepared.planSteps) {
        this.persistEvent(context.run.id, active, {
          type: 'plan.updated',
          steps: prepared.planSteps
        })
      }
      if (result.errorCode) {
        this.persistEvent(context.run.id, active, {
          type: 'tool.failed',
          toolCallId: call.id,
          name: prepared.name,
          error: result.errorCode
        })
        return { toolCallId: call.id, content: this.toolResultContent(result) }
      }
      this.persistEvent(context.run.id, active, {
        type: 'tool.completed',
        toolCallId: call.id,
        name: prepared.name,
        output: result.output
      })
      return { toolCallId: call.id, content: this.toolResultContent(result) }
    } catch (error) {
      const failure = errorCode(error)
      this.persistEvent(context.run.id, active, {
        type: 'tool.failed',
        toolCallId: call.id,
        name: prepared.name,
        error: failure
      })
      return { toolCallId: call.id, content: JSON.stringify({ error: failure }) }
    }
  }

  private requestApproval(
    runId: string,
    active: ActiveRun,
    call: FunctionToolCall,
    prepared: PreparedTool
  ): Promise<ApprovalDecision> {
    const approvalId = randomUUID()
    this.persistStatus(runId, active, 'awaiting_approval')
    this.persistEvent(runId, active, {
      type: 'approval.required',
      approvalId,
      toolCallId: call.id,
      name: prepared.name,
      risk: prepared.risk === 'read' ? undefined : prepared.risk,
      summary: prepared.summary,
      details: call.function.arguments,
      preview: prepared.preview
    })
    return new Promise((resolve) => {
      this.approvals.set(runId, { approvalId, resolve })
    })
  }

  private complete(context: RunContext, active: ActiveRun, result: ModelTurnResult): void {
    if (!result.content) throw new Error('EMPTY_MODEL_RESPONSE')
    const terminalSeq = ++active.seq
    this.database.completeRunAt(
      context.run.id,
      result.content,
      result.reasoning || null,
      context.run.model,
      terminalSeq
    )
    this.emit(
      context.run.id,
      active,
      { type: 'run.status', status: 'completed' },
      terminalSeq,
      result.requestId
    )
    this.paused.delete(context.run.id)
  }

  private toolResultContent(result: ToolExecutionResult): string {
    return JSON.stringify({
      output: result.output,
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      ...(result.timedOut !== undefined ? { timedOut: result.timedOut } : {}),
      ...(result.truncated !== undefined ? { truncated: result.truncated } : {})
    })
  }

  private persistEvent(runId: string, active: ActiveRun, event: RunEvent): void {
    const seq = ++active.seq
    this.database.appendRunEventAt(runId, seq, event.type, event)
    this.emit(runId, active, event, seq)
  }

  private persistStatus(
    runId: string,
    active: ActiveRun,
    status: AgentRunRow['status'],
    code: string | null = null
  ): void {
    const seq = ++active.seq
    this.database.setRunStatusAt(runId, status, seq, code)
    this.emit(runId, active, { type: 'run.status', status, errorCode: code }, seq)
  }

  private emit(
    runId: string,
    active: ActiveRun,
    event: RunEvent,
    explicitSeq?: number,
    requestId?: string
  ): void {
    const seq = explicitSeq ?? ++active.seq
    this.emitEvent({
      runId,
      conversationId: active.conversationId,
      requestId,
      seq,
      at: Date.now(),
      event
    })
  }
}
