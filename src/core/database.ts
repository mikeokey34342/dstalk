import Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'fs'
import { dirname, join, basename } from 'path'
import type {
  AgentEventRecord,
  AgentRunRow,
  ConversationWorkspace,
  ConvRow,
  MsgRow,
  RunStatus,
  StartRunRequest
} from '../shared/types'

const SCHEMA_VERSION = 2

const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '新对话',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT,
  model TEXT,
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, seq);
CREATE TABLE IF NOT EXISTS user_profile (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS ai_persona (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  kind TEXT,
  content TEXT NOT NULL,
  embedding BLOB,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS summaries (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  start_seq INTEGER,
  end_seq INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_workspaces (
  conversation_id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL,
  canonical_path TEXT NOT NULL,
  selected_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  user_message_id TEXT NOT NULL,
  assistant_message_id TEXT,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  model TEXT NOT NULL,
  thinking INTEGER NOT NULL,
  reasoning_effort TEXT NOT NULL,
  turn_count INTEGER NOT NULL DEFAULT 0,
  last_event_seq INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_message_id) REFERENCES messages(id),
  FOREIGN KEY (assistant_message_id) REFERENCES messages(id)
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_conversation ON agent_runs(conversation_id, created_at DESC);
CREATE TABLE IF NOT EXISTS agent_events (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(run_id, seq),
  FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
`

const MIGRATION_2 = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_runs_single_open_agent
ON agent_runs(mode)
WHERE mode='agent' AND status IN (
  'queued','running','awaiting_approval','awaiting_user','cancelling','interrupted'
);
`

function assertIntegrity(db: Database.Database): void {
  const result = db.pragma('integrity_check', { simple: true })
  if (result !== 'ok') throw new Error(`DATABASE_INTEGRITY_FAILED:${String(result)}`)
}

function existingSchemaVersion(path: string): number {
  if (!existsSync(path)) return 0
  const probe = new Database(path, { readonly: true, fileMustExist: true })
  try {
    const row = probe
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
      .get() as { ok: number } | undefined
    if (!row) return 0
    return (
      (probe.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get() as {
        version: number
      }).version ?? 0
    )
  } finally {
    probe.close()
  }
}

function backupDatabase(path: string, version: number | 'unknown'): string {
  const backup = join(
    dirname(path),
    `${basename(path)}.v${version}-${Date.now()}.bak`
  )
  copyFileSync(path, backup)
  try {
    chmodSync(backup, 0o444)
  } catch {
    // The backup is still valid on filesystems that do not expose POSIX-style modes.
  }
  return backup
}

const shortId = (): string =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

export class CoreDatabase {
  private db: Database.Database | null = null

  constructor(private readonly path: string) {}

  open(): void {
    if (this.db) return
    mkdirSync(dirname(this.path), { recursive: true })
    let version: number
    try {
      version = existingSchemaVersion(this.path)
    } catch (error) {
      if (existsSync(this.path)) backupDatabase(this.path, 'unknown')
      throw error
    }
    if (existsSync(this.path) && version < SCHEMA_VERSION) {
      backupDatabase(this.path, version)
    }

    const db = new Database(this.path)
    try {
      db.pragma('foreign_keys = ON')
      db.pragma('busy_timeout = 5000')
      assertIntegrity(db)
      const migrate = db.transaction(() => {
        db.exec(BASE_SCHEMA)
        const recordMigration = db.prepare(
          'INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)'
        )
        if (version < 1) recordMigration.run(1, Date.now())
        if (version < 2) {
          db.exec(MIGRATION_2)
          recordMigration.run(2, Date.now())
        }
      })
      migrate()
      assertIntegrity(db)
      db.pragma('journal_mode = WAL')
      db.pragma('synchronous = NORMAL')
      this.db = db
    } catch (error) {
      db.close()
      throw error
    }
  }

  close(): void {
    if (!this.db) return
    this.db.close()
    this.db = null
  }

  getSchemaVersion(): number {
    return (
      (this.requireDb()
        .prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations')
        .get() as { version: number }).version ?? 0
    )
  }

  listConversations(): ConvRow[] {
    return this.requireDb()
      .prepare('SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC')
      .all() as ConvRow[]
  }

  getConversationMessages(conversationId: string): MsgRow[] {
    return this.requireDb()
      .prepare(
        'SELECT id, conversation_id, role, content, reasoning, model, created_at, seq FROM messages WHERE conversation_id=? ORDER BY seq ASC'
      )
      .all(conversationId) as MsgRow[]
  }

  getOrdinaryConversationMessages(conversationId: string): MsgRow[] {
    return this.requireDb()
      .prepare(
        `SELECT m.id,m.conversation_id,m.role,m.content,m.reasoning,m.model,m.created_at,m.seq
         FROM messages m
         WHERE m.conversation_id=?
           AND NOT EXISTS (
             SELECT 1 FROM agent_runs r
             WHERE r.mode='agent'
               AND (r.user_message_id=m.id OR r.assistant_message_id=m.id)
           )
         ORDER BY m.seq ASC`
      )
      .all(conversationId) as MsgRow[]
  }

  createConversation(title = '新对话'): ConvRow {
    const now = Date.now()
    const row: ConvRow = { id: shortId(), title, created_at: now, updated_at: now }
    this.requireDb()
      .prepare('INSERT INTO conversations(id,title,created_at,updated_at) VALUES (?,?,?,?)')
      .run(row.id, row.title, row.created_at, row.updated_at)
    return row
  }

  addMessage(
    conversationId: string,
    role: MsgRow['role'],
    content: string,
    reasoning: string | null = null,
    model: string | null = null
  ): MsgRow {
    return this.requireDb().transaction(() =>
      this.insertMessage(conversationId, role, content, reasoning, model)
    )()
  }

  renameConversation(id: string, title: string): void {
    this.requireDb()
      .prepare('UPDATE conversations SET title=?, updated_at=? WHERE id=?')
      .run(title, Date.now(), id)
  }

  deleteConversation(id: string): void {
    const db = this.requireDb()
    const active = db
      .prepare(
        `SELECT 1 AS active FROM agent_runs
         WHERE conversation_id=? AND status NOT IN ('completed','failed','cancelled')
         LIMIT 1`
      )
      .get(id)
    if (active) throw new Error('CONVERSATION_HAS_ACTIVE_RUN')
    db.prepare('DELETE FROM conversations WHERE id=?').run(id)
  }

  setWorkspace(conversationId: string, rootPath: string, canonicalPath: string): void {
    this.requireDb()
      .prepare(
        `INSERT INTO conversation_workspaces(conversation_id,root_path,canonical_path,selected_at)
         VALUES (?,?,?,?)
         ON CONFLICT(conversation_id) DO UPDATE SET
           root_path=excluded.root_path,
           canonical_path=excluded.canonical_path,
           selected_at=excluded.selected_at`
      )
      .run(conversationId, rootPath, canonicalPath, Date.now())
  }

  getWorkspace(conversationId: string): ConversationWorkspace | null {
    return (
      (this.requireDb()
        .prepare(
          'SELECT conversation_id,root_path,canonical_path,selected_at FROM conversation_workspaces WHERE conversation_id=?'
        )
        .get(conversationId) as ConversationWorkspace | undefined) ?? null
    )
  }

  clearWorkspace(conversationId: string): void {
    this.requireDb()
      .prepare('DELETE FROM conversation_workspaces WHERE conversation_id=?')
      .run(conversationId)
  }

  startRun(request: StartRunRequest): AgentRunRow {
    const db = this.requireDb()
    return db.transaction(() => {
      const now = Date.now()
      const user = this.insertMessage(request.conversationId, 'user', request.text)
      const run: AgentRunRow = {
        id: randomUUID(),
        conversation_id: request.conversationId,
        user_message_id: user.id,
        assistant_message_id: null,
        mode: request.mode,
        status: 'running',
        model: request.model ?? 'deepseek-v4-flash',
        thinking: request.thinking === false ? 0 : 1,
        reasoning_effort: request.reasoningEffort ?? 'high',
        turn_count: 0,
        last_event_seq: 0,
        error_code: null,
        created_at: now,
        updated_at: now
      }
      db.prepare(
        `INSERT INTO agent_runs(
          id,conversation_id,user_message_id,assistant_message_id,mode,status,model,thinking,
          reasoning_effort,turn_count,last_event_seq,error_code,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        run.id,
        run.conversation_id,
        run.user_message_id,
        run.assistant_message_id,
        run.mode,
        run.status,
        run.model,
        run.thinking,
        run.reasoning_effort,
        run.turn_count,
        run.last_event_seq,
        run.error_code,
        run.created_at,
        run.updated_at
      )
      this.insertRunEvent(run.id, 'run.started', { mode: run.mode })
      return this.getRun(run.id) as AgentRunRow
    })()
  }

  getRun(id: string): AgentRunRow | null {
    return (
      (this.requireDb().prepare('SELECT * FROM agent_runs WHERE id=?').get(id) as
        | AgentRunRow
        | undefined) ?? null
    )
  }

  listRuns(conversationId: string): AgentRunRow[] {
    return this.requireDb()
      .prepare('SELECT * FROM agent_runs WHERE conversation_id=? ORDER BY created_at DESC')
      .all(conversationId) as AgentRunRow[]
  }

  getOpenAgentRun(): AgentRunRow | null {
    return (
      (this.requireDb()
        .prepare(
          `SELECT * FROM agent_runs
           WHERE mode='agent' AND status IN (
             'queued','running','awaiting_approval','awaiting_user','cancelling','interrupted'
           )
           ORDER BY created_at ASC
           LIMIT 1`
        )
        .get() as AgentRunRow | undefined) ?? null
    )
  }

  listRunEvents(runId: string): AgentEventRecord[] {
    return this.requireDb()
      .prepare('SELECT * FROM agent_events WHERE run_id=? ORDER BY seq ASC')
      .all(runId) as AgentEventRecord[]
  }

  appendRunEvent(runId: string, type: string, payload: unknown): AgentEventRecord {
    return this.requireDb().transaction(() => this.insertRunEvent(runId, type, payload))()
  }

  appendRunEventAt(runId: string, seq: number, type: string, payload: unknown): AgentEventRecord {
    return this.requireDb().transaction(() => this.insertRunEventAt(runId, seq, type, payload))()
  }

  setRunTurnCount(id: string, turnCount: number): void {
    this.requireDb()
      .prepare('UPDATE agent_runs SET turn_count=?, updated_at=? WHERE id=?')
      .run(turnCount, Date.now(), id)
  }

  setRunStatusAt(
    id: string,
    status: RunStatus,
    eventSeq: number,
    errorCode: string | null = null
  ): void {
    this.requireDb().transaction(() => {
      this.requireDb()
        .prepare('UPDATE agent_runs SET status=?, error_code=?, updated_at=? WHERE id=?')
        .run(status, errorCode, Date.now(), id)
      this.insertRunEventAt(id, eventSeq, 'run.status', { status, errorCode })
    })()
  }

  completeRunAt(
    id: string,
    content: string,
    reasoning: string | null,
    model: string,
    eventSeq: number
  ): MsgRow {
    return this.requireDb().transaction(() => {
      const run = this.getRun(id)
      if (!run) throw new Error('RUN_NOT_FOUND')
      const assistant = this.insertMessage(
        run.conversation_id,
        'assistant',
        content,
        reasoning,
        model
      )
      this.requireDb()
        .prepare(
          "UPDATE agent_runs SET assistant_message_id=?,status='completed',error_code=NULL,updated_at=? WHERE id=?"
        )
        .run(assistant.id, Date.now(), id)
      this.insertRunEventAt(id, eventSeq, 'run.status', { status: 'completed' })
      return assistant
    })()
  }

  updateRunStatus(id: string, status: RunStatus, errorCode: string | null = null): void {
    this.requireDb().transaction(() => {
      this.requireDb()
        .prepare('UPDATE agent_runs SET status=?, error_code=?, updated_at=? WHERE id=?')
        .run(status, errorCode, Date.now(), id)
      this.insertRunEvent(id, 'run.status', { status, errorCode })
    })()
  }

  recoverInterruptedRuns(): number {
    const db = this.requireDb()
    return db.transaction(() => {
      const rows = db
        .prepare("SELECT id FROM agent_runs WHERE status IN ('running','cancelling')")
        .all() as { id: string }[]
      const approvalsRequiringResume = db
        .prepare(
          `SELECT id FROM agent_runs
           WHERE status='awaiting_approval'
             AND COALESCE(error_code, '') <> 'APPROVAL_REQUIRES_RESUME'`
        )
        .all() as { id: string }[]
      for (const row of rows) {
        const toolEvents = db
          .prepare(
            "SELECT type,payload_json FROM agent_events WHERE run_id=? AND type IN ('tool.started','tool.completed','tool.failed') ORDER BY seq ASC"
          )
          .all(row.id) as Array<{ type: string; payload_json: string }>
        const inFlight = new Map<string, { toolCallId: string; name: string }>()
        for (const event of toolEvents) {
          let payload: { toolCallId?: string; name?: string } = {}
          try {
            payload = JSON.parse(event.payload_json) as { toolCallId?: string; name?: string }
          } catch {
            continue
          }
          if (!payload.toolCallId) continue
          if (
            event.type === 'tool.started' &&
            ['apply_patch', 'run_process', 'run_shell'].includes(payload.name ?? '')
          ) {
            inFlight.set(payload.toolCallId, {
              toolCallId: payload.toolCallId,
              name: payload.name ?? 'unknown'
            })
          } else if (event.type === 'tool.completed' || event.type === 'tool.failed') {
            inFlight.delete(payload.toolCallId)
          }
        }
        for (const tool of inFlight.values()) {
          this.insertRunEvent(row.id, 'tool.failed', {
            type: 'tool.failed',
            ...tool,
            error: 'TOOL_RESULT_UNKNOWN_AFTER_RESTART'
          })
        }
        db.prepare(
          "UPDATE agent_runs SET status='interrupted', error_code='CORE_RESTARTED', updated_at=? WHERE id=?"
        ).run(Date.now(), row.id)
        this.insertRunEvent(row.id, 'run.status', {
          status: 'interrupted',
          errorCode: 'CORE_RESTARTED'
        })
      }
      for (const row of approvalsRequiringResume) {
        db.prepare('UPDATE agent_runs SET error_code=?, updated_at=? WHERE id=?').run(
          'APPROVAL_REQUIRES_RESUME',
          Date.now(),
          row.id
        )
        this.insertRunEvent(row.id, 'run.status', {
          status: 'awaiting_approval',
          errorCode: 'APPROVAL_REQUIRES_RESUME'
        })
      }
      return rows.length
    })()
  }

  getKv(table: 'user_profile' | 'ai_persona', key: string): string | null {
    const row = this.requireDb()
      .prepare(`SELECT value FROM ${table} WHERE key=?`)
      .get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  setKv(table: 'user_profile' | 'ai_persona', key: string, value: string): void {
    this.requireDb()
      .prepare(
        `INSERT INTO ${table}(key,value,updated_at) VALUES (?,?,?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`
      )
      .run(key, value, Date.now())
  }

  addMemory(
    conversationId: string | null,
    kind: string,
    content: string,
    embedding: Uint8Array | null = null
  ): void {
    this.requireDb()
      .prepare(
        'INSERT INTO memories(id,conversation_id,kind,content,embedding,created_at) VALUES (?,?,?,?,?,?)'
      )
      .run(shortId(), conversationId, kind, content, embedding, Date.now())
  }

  listMemories(
    limit = 500
  ): { id: string; kind: string; content: string; created_at: number }[] {
    return this.requireDb()
      .prepare('SELECT id,kind,content,created_at FROM memories ORDER BY created_at DESC LIMIT ?')
      .all(limit) as { id: string; kind: string; content: string; created_at: number }[]
  }

  deleteMemory(id: string): void {
    this.requireDb().prepare('DELETE FROM memories WHERE id=?').run(id)
  }

  clearMemories(): void {
    this.requireDb().prepare('DELETE FROM memories').run()
  }

  clearAllMemory(): void {
    this.requireDb().transaction(() => {
      this.requireDb().prepare('DELETE FROM user_profile').run()
      this.requireDb().prepare('DELETE FROM ai_persona').run()
      this.requireDb().prepare('DELETE FROM memories').run()
      this.requireDb().prepare('DELETE FROM summaries').run()
    })()
  }

  pruneMemories(maxKeep: number): void {
    const count = (
      this.requireDb().prepare('SELECT COUNT(*) AS value FROM memories').get() as { value: number }
    ).value
    if (count <= maxKeep) return
    this.requireDb()
      .prepare(
        'DELETE FROM memories WHERE id IN (SELECT id FROM memories ORDER BY created_at ASC LIMIT ?)'
      )
      .run(count - maxKeep)
  }

  getMaxSeq(conversationId: string): number {
    return (
      this.requireDb()
        .prepare('SELECT COALESCE(MAX(seq),0) AS value FROM messages WHERE conversation_id=?')
        .get(conversationId) as { value: number }
    ).value
  }

  getLatestSummary(conversationId: string): { summary: string; end_seq: number } | null {
    return (
      (this.requireDb()
        .prepare(
          'SELECT summary,end_seq FROM summaries WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1'
        )
        .get(conversationId) as { summary: string; end_seq: number } | undefined) ?? null
    )
  }

  setSummary(conversationId: string, summary: string, startSeq: number, endSeq: number): void {
    this.requireDb()
      .prepare(
        'INSERT INTO summaries(id,conversation_id,summary,start_seq,end_seq,created_at) VALUES (?,?,?,?,?,?)'
      )
      .run(shortId(), conversationId, summary, startSeq, endSeq, Date.now())
  }

  private insertMessage(
    conversationId: string,
    role: MsgRow['role'],
    content: string,
    reasoning: string | null = null,
    model: string | null = null
  ): MsgRow {
    const db = this.requireDb()
    const now = Date.now()
    const max = db
      .prepare('SELECT COALESCE(MAX(seq),0) AS value FROM messages WHERE conversation_id=?')
      .get(conversationId) as { value: number }
    const row: MsgRow = {
      id: shortId(),
      conversation_id: conversationId,
      role,
      content,
      reasoning,
      model,
      created_at: now,
      seq: max.value + 1
    }
    db.prepare(
      `INSERT INTO messages(id,conversation_id,role,content,reasoning,model,created_at,seq)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(
      row.id,
      row.conversation_id,
      row.role,
      row.content,
      row.reasoning,
      row.model,
      row.created_at,
      row.seq
    )
    if (row.seq === 1 && row.role === 'user') {
      const title = row.content.slice(0, 28).replace(/\s+/g, ' ').trim() || '新对话'
      db.prepare(
        `UPDATE conversations
         SET title=CASE WHEN title='新对话' THEN ? ELSE title END, updated_at=?
         WHERE id=?`
      ).run(title, now, conversationId)
    } else {
      db.prepare('UPDATE conversations SET updated_at=? WHERE id=?').run(now, conversationId)
    }
    return row
  }

  private insertRunEvent(runId: string, type: string, payload: unknown): AgentEventRecord {
    const db = this.requireDb()
    const run = db
      .prepare('SELECT last_event_seq FROM agent_runs WHERE id=?')
      .get(runId) as { last_event_seq: number } | undefined
    if (!run) throw new Error('RUN_NOT_FOUND')
    return this.insertRunEventAt(runId, run.last_event_seq + 1, type, payload)
  }

  private insertRunEventAt(
    runId: string,
    seq: number,
    type: string,
    payload: unknown
  ): AgentEventRecord {
    const db = this.requireDb()
    const event: AgentEventRecord = {
      id: randomUUID(),
      run_id: runId,
      seq,
      type,
      payload_json: JSON.stringify(payload ?? null),
      created_at: Date.now()
    }
    db.prepare(
      'INSERT INTO agent_events(id,run_id,seq,type,payload_json,created_at) VALUES (?,?,?,?,?,?)'
    ).run(event.id, event.run_id, event.seq, event.type, event.payload_json, event.created_at)
    db.prepare('UPDATE agent_runs SET last_event_seq=?, updated_at=? WHERE id=?').run(
      event.seq,
      event.created_at,
      runId
    )
    return event
  }

  private requireDb(): Database.Database {
    if (!this.db) throw new Error('DATABASE_NOT_OPEN')
    return this.db
  }
}
