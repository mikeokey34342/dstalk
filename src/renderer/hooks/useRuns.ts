import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentRunRow,
  ApprovalDecision,
  ConversationWorkspace,
  Model,
  RunEvent,
  RunEventEnvelope,
  RunMode
} from '../../shared/types'
import type { RunView, ToolView } from '../types'

const terminal = new Set(['completed', 'failed', 'cancelled'])

function fromRow(row: AgentRunRow): RunView {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    mode: row.mode,
    status: row.status,
    content: '',
    reasoning: '',
    plan: [],
    tools: [],
    errorCode: row.error_code,
    lastSeq: 0
  }
}

function updateTool(tools: ToolView[], id: string, patch: Partial<ToolView>): ToolView[] {
  const index = tools.findIndex((tool) => tool.id === id)
  if (index < 0) {
    return [...tools, { id, name: patch.name ?? 'tool', arguments: '', status: 'requested', ...patch }]
  }
  return tools.map((tool, position) => (position === index ? { ...tool, ...patch } : tool))
}

export function useRuns(options: {
  currentConversationId: string | null
  model: Model
  thinking: boolean
  onMessagesChanged: (conversationId: string) => Promise<void>
  onConversationsChanged: () => Promise<unknown>
}) {
  const { currentConversationId, model, thinking } = options
  const callbacks = useRef(options)
  callbacks.current = options
  const [mode, setMode] = useState<RunMode>('chat')
  const [runs, setRuns] = useState<Record<string, RunView>>({})
  const [conversationRuns, setConversationRuns] = useState<Record<string, string>>({})
  const [workspace, setWorkspace] = useState<ConversationWorkspace | null>(null)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)

  const applyEvent = useCallback((envelope: RunEventEnvelope): void => {
    setConversationRuns((previous) => ({
      ...previous,
      [envelope.conversationId]: envelope.runId
    }))
    setRuns((previous) => {
      const current = previous[envelope.runId] ?? {
        id: envelope.runId,
        conversationId: envelope.conversationId,
        mode: envelope.event.type === 'run.started' ? envelope.event.mode : 'agent',
        status: 'running',
        content: '',
        reasoning: '',
        plan: [],
        tools: [],
        lastSeq: 0
      }
      if (envelope.seq <= current.lastSeq) return previous
      let next: RunView = { ...current, lastSeq: envelope.seq }
      const event = envelope.event
      if (event.type === 'run.started') next = { ...next, mode: event.mode, status: 'running' }
      else if (event.type === 'model.content.delta') {
        next = { ...next, content: next.content + event.content }
      } else if (event.type === 'model.reasoning.delta') {
        next = { ...next, reasoning: next.reasoning + event.content }
      } else if (event.type === 'plan.updated') next = { ...next, plan: event.steps }
      else if (event.type === 'tool.requested') {
        next = {
          ...next,
          tools: updateTool(next.tools, event.toolCallId, {
            name: event.name,
            arguments: event.arguments,
            status: 'requested'
          })
        }
      } else if (event.type === 'approval.required') {
        next = {
          ...next,
          approval: event,
          tools: event.toolCallId
            ? updateTool(next.tools, event.toolCallId, { status: 'awaiting_approval' })
            : next.tools
        }
      } else if (event.type === 'tool.started') {
        next = {
          ...next,
          approval: undefined,
          tools: updateTool(next.tools, event.toolCallId, {
            name: event.name,
            status: 'running'
          })
        }
      } else if (event.type === 'tool.output.delta') {
        const existing = next.tools.find((tool) => tool.id === event.toolCallId)?.output ?? ''
        next = {
          ...next,
          tools: updateTool(next.tools, event.toolCallId, {
            status: 'running',
            output: existing + event.content
          })
        }
      } else if (event.type === 'tool.completed') {
        next = {
          ...next,
          tools: updateTool(next.tools, event.toolCallId, {
            name: event.name,
            status: 'completed',
            output: event.output
          })
        }
      } else if (event.type === 'tool.failed') {
        next = {
          ...next,
          approval: undefined,
          tools: updateTool(next.tools, event.toolCallId, {
            name: event.name,
            status: 'failed',
            error: event.error
          })
        }
      } else if (event.type === 'run.status') {
        next = {
          ...next,
          status: event.status,
          errorCode: event.errorCode,
          approval:
            event.status === 'awaiting_approval' &&
            event.errorCode !== 'APPROVAL_REQUIRES_RESUME'
              ? next.approval
              : undefined
        }
      }
      return { ...previous, [envelope.runId]: next }
    })

    if (envelope.event.type === 'run.status' && terminal.has(envelope.event.status)) {
      void callbacks.current.onMessagesChanged(envelope.conversationId)
      void callbacks.current.onConversationsChanged()
    }
  }, [])

  useEffect(() => window.api.runs.onEvent(applyEvent), [applyEvent])

  const hydrateRun = useCallback(
    async (row: AgentRunRow): Promise<void> => {
      setRuns((previous) => ({ ...previous, [row.id]: previous[row.id] ?? fromRow(row) }))
      setConversationRuns((previous) => ({ ...previous, [row.conversation_id]: row.id }))
      const records = await window.api.runs.events(row.id)
      for (const record of records) {
        try {
          const payload = JSON.parse(record.payload_json) as unknown
          const event =
            payload && typeof payload === 'object' && 'type' in payload
              ? (payload as RunEvent)
              : ({
                  type: record.type,
                  ...(payload && typeof payload === 'object' ? payload : {})
                } as RunEvent)
          applyEvent({
            runId: row.id,
            conversationId: row.conversation_id,
            seq: record.seq,
            at: record.created_at,
            event
          })
        } catch {
          // A malformed historical event must not prevent the rest of the run from loading.
        }
      }
    },
    [applyEvent]
  )

  useEffect(() => {
    void window.api.runs.activeAgent().then((row) => {
      if (row) void hydrateRun(row)
    })
  }, [hydrateRun])

  useEffect(() => {
    if (!currentConversationId) {
      setWorkspace(null)
      return
    }
    void Promise.all([
      window.api.workspace.get(currentConversationId).then(setWorkspace),
      window.api.runs.list(currentConversationId).then((rows) => {
        const latest = rows[0]
        if (!latest) return
        void hydrateRun(latest)
      })
    ])
  }, [currentConversationId, hydrateRun])

  const currentRun = currentConversationId ? runs[conversationRuns[currentConversationId]] ?? null : null
  const globallyActive = useMemo(
    () => Object.values(runs).find((run) => run.mode === 'agent' && !terminal.has(run.status)),
    [runs]
  )

  const chooseWorkspace = useCallback(async (): Promise<ConversationWorkspace | null> => {
    if (!currentConversationId) return null
    const selected = await window.api.workspace.choose(currentConversationId)
    setWorkspace(selected)
    return selected
  }, [currentConversationId])

  const start = useCallback(
    async (text: string): Promise<void> => {
      if (!currentConversationId || starting) return
      setStarting(true)
      setStartError(null)
      try {
        if (mode === 'agent' && !workspace) {
          const selected = await chooseWorkspace()
          if (!selected) return
        }
        const row = await window.api.runs.start({
          conversationId: currentConversationId,
          mode,
          text,
          model,
          thinking
        })
        setRuns((previous) => ({ ...previous, [row.id]: previous[row.id] ?? fromRow(row) }))
        setConversationRuns((previous) => ({ ...previous, [currentConversationId]: row.id }))
        await callbacks.current.onMessagesChanged(currentConversationId)
        await callbacks.current.onConversationsChanged()
      } catch (error) {
        setStartError(error instanceof Error ? error.message : 'RUN_START_FAILED')
      } finally {
        setStarting(false)
      }
    }, [chooseWorkspace, currentConversationId, mode, model, starting, thinking, workspace]
  )

  const cancel = useCallback(async (runId?: string): Promise<void> => {
    const target = runId ?? currentRun?.id
    if (target) await window.api.runs.cancel(target)
  }, [currentRun])

  const resume = useCallback(async (runId?: string): Promise<void> => {
    const target = runId ?? currentRun?.id
    if (target) await window.api.runs.resume(target)
  }, [currentRun])

  const resolveApproval = useCallback(
    async (runId: string, decision: ApprovalDecision): Promise<void> => {
      const run = runs[runId]
      if (!run?.approval) return
      await window.api.runs.resolveApproval({
        runId,
        approvalId: run.approval.approvalId,
        decision
      })
    },
    [runs]
  )

  return {
    mode,
    setMode,
    currentRun,
    globallyActive,
    workspace,
    chooseWorkspace,
    start,
    cancel,
    resume,
    resolveApproval,
    starting,
    startError
  }
}
