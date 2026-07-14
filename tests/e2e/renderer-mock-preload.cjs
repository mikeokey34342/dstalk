/* eslint-disable @typescript-eslint/no-require-imports -- Electron preload test fixture is CommonJS. */
const { contextBridge } = require('electron')
const { randomUUID } = require('crypto')

const now = Date.now()
const conversation = {
  id: 'e2econv001',
  title: 'E2E conversation',
  created_at: now,
  updated_at: now
}
const state = {
  conversations: [conversation],
  messages: { [conversation.id]: [] },
  workspace: null,
  runs: new Map(),
  events: new Map(),
  listeners: new Set(),
  activeAgent: null
}

function row(mode, status = 'running') {
  return {
    id: randomUUID(),
    conversation_id: conversation.id,
    user_message_id: `user-${Date.now()}`,
    assistant_message_id: null,
    mode,
    status,
    model: 'deepseek-v4-flash',
    thinking: 1,
    reasoning_effort: 'high',
    turn_count: 0,
    last_event_seq: 0,
    error_code: status === 'interrupted' ? 'CORE_RESTARTED' : null,
    created_at: Date.now(),
    updated_at: Date.now()
  }
}

function addMessage(role, content) {
  const list = state.messages[conversation.id]
  list.push({
    id: `${role}-${Date.now()}-${list.length}`,
    conversation_id: conversation.id,
    role,
    content,
    reasoning: null,
    model: role === 'assistant' ? 'deepseek-v4-flash' : null,
    created_at: Date.now(),
    seq: list.length + 1
  })
}

function emit(run, event) {
  run.last_event_seq += 1
  run.updated_at = Date.now()
  if (event.type === 'run.status') {
    run.status = event.status
    run.error_code = event.errorCode ?? null
  }
  const envelope = {
    runId: run.id,
    conversationId: run.conversation_id,
    seq: run.last_event_seq,
    at: Date.now(),
    event
  }
  const records = state.events.get(run.id) ?? []
  if (event.type !== 'model.content.delta' && event.type !== 'model.reasoning.delta' && event.type !== 'tool.output.delta') {
    records.push({
      id: randomUUID(),
      run_id: run.id,
      seq: envelope.seq,
      type: event.type,
      payload_json: JSON.stringify(event),
      created_at: envelope.at
    })
    state.events.set(run.id, records)
  }
  for (const listener of state.listeners) listener(envelope)
}

if (process.env.DSTALK_E2E_PRESET === 'interrupted') {
  const interrupted = row('agent', 'interrupted')
  addMessage('user', 'Interrupted Agent task')
  state.runs.set(interrupted.id, interrupted)
  state.activeAgent = interrupted
  state.events.set(interrupted.id, [
    {
      id: randomUUID(),
      run_id: interrupted.id,
      seq: 1,
      type: 'run.started',
      payload_json: JSON.stringify({ type: 'run.started', mode: 'agent' }),
      created_at: now
    },
    {
      id: randomUUID(),
      run_id: interrupted.id,
      seq: 2,
      type: 'run.status',
      payload_json: JSON.stringify({
        type: 'run.status',
        status: 'interrupted',
        errorCode: 'CORE_RESTARTED'
      }),
      created_at: now + 1
    }
  ])
  interrupted.last_event_seq = 2
}

const config = {
  model: 'deepseek-v4-flash',
  thinking: true,
  reasoningEffort: 'high',
  theme: 'dark',
  language: 'zh-CN',
  hasApiKey: true,
  hasTavilyKey: false
}

const api = {
  ping: () => 'pong',
  app: { openExternal: async () => true },
  config: {
    get: async () => ({ ...config }),
    set: async (patch) => {
      Object.assign(config, patch)
      return true
    }
  },
  apiKeys: {
    list: async () => [],
    add: async () => null,
    setActive: async () => true,
    delete: async () => true
  },
  secrets: {
    list: async () => [],
    add: async () => null,
    delete: async () => true,
    setActive: async () => true
  },
  db: {
    createConversation: async () => conversation,
    listConversations: async () => [...state.conversations],
    getMessages: async (id) => [...(state.messages[id] ?? [])],
    renameConversation: async () => true,
    deleteConversation: async () => true
  },
  workspace: {
    choose: async () => {
      state.workspace = {
        conversation_id: conversation.id,
        root_path: 'C:\\e2e-workspace',
        canonical_path: 'C:\\e2e-workspace',
        selected_at: Date.now()
      }
      return state.workspace
    },
    get: async () => state.workspace,
    clear: async () => {
      state.workspace = null
      return true
    }
  },
  runs: {
    start: async (request) => {
      addMessage('user', request.text)
      const run = row(request.mode)
      state.runs.set(run.id, run)
      emit(run, { type: 'run.started', mode: request.mode })
      if (request.mode === 'chat') {
        emit(run, { type: 'model.content.delta', content: 'Mock chat reply' })
        addMessage('assistant', 'Mock chat reply')
        emit(run, { type: 'run.status', status: 'completed' })
        return run
      }
      state.activeAgent = run
      if (request.text.toLocaleLowerCase().includes('long')) return run
      emit(run, {
        type: 'tool.requested',
        toolCallId: 'patch-call',
        name: 'apply_patch',
        arguments: '{"path":"note.txt"}'
      })
      emit(run, { type: 'run.status', status: 'awaiting_approval' })
      emit(run, {
        type: 'approval.required',
        approvalId: randomUUID(),
        toolCallId: 'patch-call',
        name: 'apply_patch',
        risk: 'write',
        summary: '修改 note.txt',
        preview: '-before\n+after'
      })
      return run
    },
    cancel: async (runId) => {
      const run = state.runs.get(runId)
      if (!run) return false
      emit(run, { type: 'run.status', status: 'cancelling' })
      emit(run, { type: 'run.status', status: 'cancelled', errorCode: 'REQUEST_CANCELLED' })
      if (state.activeAgent?.id === runId) state.activeAgent = null
      return true
    },
    resume: async (runId) => {
      const run = state.runs.get(runId)
      if (!run) return false
      emit(run, { type: 'run.status', status: 'running' })
      addMessage('assistant', 'Recovered safely')
      emit(run, { type: 'run.status', status: 'completed' })
      state.activeAgent = null
      return true
    },
    resolveApproval: async ({ runId, decision }) => {
      const run = state.runs.get(runId)
      if (!run) return false
      emit(run, { type: 'run.status', status: 'running' })
      if (decision === 'deny') {
        emit(run, {
          type: 'tool.failed',
          toolCallId: 'patch-call',
          name: 'apply_patch',
          error: 'TOOL_DENIED'
        })
        addMessage('assistant', 'Denied safely')
      } else {
        emit(run, { type: 'tool.started', toolCallId: 'patch-call', name: 'apply_patch' })
        emit(run, {
          type: 'tool.output.delta',
          toolCallId: 'patch-call',
          content: 'writing note.txt'
        })
        emit(run, {
          type: 'tool.completed',
          toolCallId: 'patch-call',
          name: 'apply_patch',
          output: 'updated note.txt'
        })
        addMessage('assistant', 'Edited safely')
      }
      emit(run, { type: 'run.status', status: 'completed' })
      state.activeAgent = null
      return true
    },
    get: async (id) => state.runs.get(id) ?? null,
    list: async (conversationId) =>
      [...state.runs.values()].filter((run) => run.conversation_id === conversationId),
    activeAgent: async () => state.activeAgent,
    events: async (runId) => [...(state.events.get(runId) ?? [])],
    onEvent: (callback) => {
      state.listeners.add(callback)
      return () => state.listeners.delete(callback)
    }
  },
  memory: {
    get: async () => ({
      userSummary: '',
      userFacts: [],
      aiSummary: '',
      aiRules: [],
      memories: [],
      memoryCount: 0
    }),
    deleteMemory: async () => true,
    reset: async () => true
  }
}

contextBridge.exposeInMainWorld('api', api)
