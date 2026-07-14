import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { CoreDatabase } from '../../src/core/database'

function createLegacyDatabase(path: string): void {
  const db = new Database(path)
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      reasoning TEXT,
      model TEXT,
      created_at INTEGER NOT NULL,
      seq INTEGER NOT NULL
    );
    CREATE TABLE user_profile (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
    CREATE TABLE ai_persona (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
    CREATE TABLE memories (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      kind TEXT,
      content TEXT NOT NULL,
      embedding BLOB,
      created_at INTEGER
    );
    CREATE TABLE summaries (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      start_seq INTEGER,
      end_seq INTEGER,
      created_at INTEGER NOT NULL
    );
    INSERT INTO conversations VALUES ('legacyconv01', '旧对话', 1, 2);
    INSERT INTO messages VALUES ('legacymsg001', 'legacyconv01', 'user', '旧消息', NULL, NULL, 2, 1);
  `)
  db.close()
}

describe('CoreDatabase migration', () => {
  it('迁移 sql.js 旧库并保留数据与备份', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const path = join(dir, 'memory.db')
    createLegacyDatabase(path)

    const db = new CoreDatabase(path)
    db.open()

    expect(db.listConversations()).toEqual([
      expect.objectContaining({ id: 'legacyconv01', title: '旧对话' })
    ])
    expect(db.getConversationMessages('legacyconv01')[0].content).toBe('旧消息')
    expect(db.getSchemaVersion()).toBe(2)
    expect(readdirSync(dir).some((name) => name.startsWith('memory.db.v0-') && name.endsWith('.bak'))).toBe(true)
    expect(existsSync(path)).toBe(true)
    db.close()
  })

  it('重复打开已迁移数据库不会再次备份', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const path = join(dir, 'memory.db')
    createLegacyDatabase(path)

    const first = new CoreDatabase(path)
    first.open()
    first.close()
    const backupCount = readdirSync(dir).filter((name) => name.endsWith('.bak')).length

    const second = new CoreDatabase(path)
    second.open()
    second.close()

    expect(readdirSync(dir).filter((name) => name.endsWith('.bak')).length).toBe(backupCount)
  })

  it('keeps a backup and never replaces a corrupt legacy database with an empty one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const path = join(dir, 'memory.db')
    const corrupt = Buffer.from('not-a-sqlite-database')
    writeFileSync(path, corrupt)

    const db = new CoreDatabase(path)
    expect(() => db.open()).toThrow()

    expect(readFileSync(path)).toEqual(corrupt)
    const backups = readdirSync(dir).filter((name) => name.endsWith('.bak'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]))).toEqual(corrupt)
  })
})

describe('CoreDatabase agent persistence', () => {
  it('原子创建用户消息、运行和首个事件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const db = new CoreDatabase(join(dir, 'memory.db'))
    db.open()
    const conversation = db.createConversation('Agent 测试')

    const run = db.startRun({
      conversationId: conversation.id,
      mode: 'agent',
      text: '检查项目',
      model: 'deepseek-v4-flash',
      thinking: true,
      reasoningEffort: 'high'
    })

    expect(run.status).toBe('running')
    expect(db.getConversationMessages(conversation.id)).toEqual([
      expect.objectContaining({ id: run.user_message_id, role: 'user', content: '检查项目' })
    ])
    expect(db.listRunEvents(run.id)).toEqual([
      expect.objectContaining({ seq: 1, type: 'run.started' })
    ])
    db.close()
  })

  it('保存并清除对话工作区', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const db = new CoreDatabase(join(dir, 'memory.db'))
    db.open()
    const conversation = db.createConversation()

    db.setWorkspace(conversation.id, 'C:\\Work', 'C:\\Work')
    expect(db.getWorkspace(conversation.id)).toEqual(
      expect.objectContaining({ root_path: 'C:\\Work', canonical_path: 'C:\\Work' })
    )
    db.clearWorkspace(conversation.id)
    expect(db.getWorkspace(conversation.id)).toBeNull()
    db.close()
  })

  it('重启恢复仅中断正在执行的运行', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const path = join(dir, 'memory.db')
    const first = new CoreDatabase(path)
    first.open()
    const conversation = first.createConversation()
    const running = first.startRun({
      conversationId: conversation.id,
      mode: 'chat',
      text: '执行中',
      model: 'deepseek-v4-flash',
      thinking: true,
      reasoningEffort: 'high'
    })
    const waiting = first.startRun({
      conversationId: conversation.id,
      mode: 'agent',
      text: '等待授权',
      model: 'deepseek-v4-flash',
      thinking: true,
      reasoningEffort: 'high'
    })
    first.updateRunStatus(waiting.id, 'awaiting_approval')
    first.close()

    const second = new CoreDatabase(path)
    second.open()
    expect(second.recoverInterruptedRuns()).toBe(1)
    expect(second.getRun(running.id)?.status).toBe('interrupted')
    expect(second.getRun(waiting.id)?.status).toBe('awaiting_approval')
    expect(second.getRun(waiting.id)?.error_code).toBe('APPROVAL_REQUIRES_RESUME')
    second.close()
  })

  it('marks an in-flight side-effect tool result as unknown after restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-db-'))
    const path = join(dir, 'memory.db')
    const first = new CoreDatabase(path)
    first.open()
    const conversation = first.createConversation()
    const run = first.startRun({
      conversationId: conversation.id,
      mode: 'agent',
      text: 'run a command'
    })
    first.appendRunEvent(run.id, 'tool.started', {
      type: 'tool.started',
      toolCallId: 'side-effect-1',
      name: 'run_process'
    })
    first.close()

    const second = new CoreDatabase(path)
    second.open()
    second.recoverInterruptedRuns()

    const events = second.listRunEvents(run.id)
    const unknown = events.find((event) => event.type === 'tool.failed')
    expect(unknown && JSON.parse(unknown.payload_json)).toEqual(
      expect.objectContaining({
        toolCallId: 'side-effect-1',
        error: 'TOOL_RESULT_UNKNOWN_AFTER_RESTART'
      })
    )
    second.close()
  })
})
