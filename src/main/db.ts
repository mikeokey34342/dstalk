import { app } from 'electron'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import initSqlJs, { type Database as SqlDatabase } from 'sql.js'
import type { ConvRow, MsgRow } from '../shared/types'

// 用 sql.js（纯 WASM SQLite，零原生编译）做本地持久化。
// 全部数据存放于 userData/memory.db；写入按 1s 防抖落盘，退出时强制 flush。
// schema 一次性建好，覆盖 Phase 3-5（对话/消息/用户画像/AI 人设/记忆/摘要）。

type SqlStatic = Awaited<ReturnType<typeof initSqlJs>>

let SQL: SqlStatic
let db: SqlDatabase
let dbPath: string
let saveTimer: ReturnType<typeof setTimeout> | null = null

const SCHEMA = `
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

CREATE TABLE IF NOT EXISTS user_profile (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS ai_persona (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER
);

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
`

const uid = (): string =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

export async function initDb(): Promise<void> {
  if (db) return
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  dbPath = join(dir, 'memory.db')

  SQL = await initSqlJs()
  if (existsSync(dbPath)) {
    db = new SQL.Database(new Uint8Array(readFileSync(dbPath)))
  } else {
    db = new SQL.Database()
  }
  db.run(SCHEMA)
}

function scheduleSave(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    flush()
  }, 1000)
}

export function flush(): void {
  if (!db) return
  try {
    const data = db.export()
    writeFileSync(dbPath, Buffer.from(data))
  } catch {
    /* 落盘失败不阻断流程 */
  }
}

// 通用查询：返回对象数组
function all<T>(sql: string, params: unknown[] = []): T[] {
  const stmt = db.prepare(sql)
  stmt.bind(params as never)
  const rows: T[] = []
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T)
  stmt.free()
  return rows
}

export function createConversation(title = '新对话'): ConvRow {
  const now = Date.now()
  const id = uid()
  db.run(
    'INSERT INTO conversations (id,title,created_at,updated_at) VALUES (?,?,?,?)',
    [id, title, now, now]
  )
  scheduleSave()
  return { id, title, created_at: now, updated_at: now }
}

export function listConversations(): ConvRow[] {
  return all<ConvRow>(
    'SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC'
  )
}

export function getConversationMessages(convId: string): MsgRow[] {
  return all<MsgRow>(
    'SELECT id, conversation_id, role, content, reasoning, model, created_at, seq FROM messages WHERE conversation_id=? ORDER BY seq ASC',
    [convId]
  )
}

export function addMessage(
  convId: string,
  role: MsgRow['role'],
  content: string,
  reasoning: string | null = null,
  model: string | null = null
): MsgRow {
  const now = Date.now()
  const id = uid()
  const row = all<{ mx: number }>(
    'SELECT COALESCE(MAX(seq),0) AS mx FROM messages WHERE conversation_id=?',
    [convId]
  )
  const seq = (row[0]?.mx ?? 0) + 1
  db.run(
    'INSERT INTO messages (id,conversation_id,role,content,reasoning,model,created_at,seq) VALUES (?,?,?,?,?,?,?,?)',
    [id, convId, role, content, reasoning, model, now, seq]
  )
  // 第一条用户消息自动设为对话标题
  if (seq === 1 && role === 'user') {
    const t = content.slice(0, 28).replace(/\s+/g, ' ').trim() || '新对话'
    db.run('UPDATE conversations SET title=?, updated_at=? WHERE id=?', [t, now, convId])
  } else {
    db.run('UPDATE conversations SET updated_at=? WHERE id=?', [now, convId])
  }
  scheduleSave()
  return {
    id,
    conversation_id: convId,
    role,
    content,
    reasoning,
    model,
    created_at: now,
    seq
  }
}

export function renameConversation(id: string, title: string): void {
  db.run('UPDATE conversations SET title=?, updated_at=? WHERE id=?', [
    title,
    Date.now(),
    id
  ])
  scheduleSave()
}

export function deleteConversation(id: string): void {
  db.run('DELETE FROM messages WHERE conversation_id=?', [id])
  db.run('DELETE FROM conversations WHERE id=?', [id])
  scheduleSave()
}

// ---- Phase 4-5：画像 / 人设 / 记忆 / 摘要 ----

/** 读取 user_profile / ai_persona 表中的某个 key（document 为整份画像 JSON）。 */
export function getKv(table: 'user_profile' | 'ai_persona', key: string): string | null {
  const rows = all<{ value: string }>(`SELECT value FROM ${table} WHERE key=?`, [key])
  return rows[0]?.value ?? null
}

export function setKv(table: 'user_profile' | 'ai_persona', key: string, value: string): void {
  db.run(
    `INSERT INTO ${table} (key,value,updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    [key, value, Date.now()]
  )
  scheduleSave()
}

export function addMemory(
  convId: string | null,
  kind: string,
  content: string,
  embedding: Uint8Array | null = null
): void {
  db.run(
    'INSERT INTO memories (id,conversation_id,kind,content,embedding,created_at) VALUES (?,?,?,?,?,?)',
    [uid(), convId, kind, content, embedding, Date.now()]
  )
  scheduleSave()
}

export function listMemories(
  limit = 500
): { id: string; kind: string; content: string; created_at: number }[] {
  return all<{ id: string; kind: string; content: string; created_at: number }>(
    'SELECT id, kind, content, created_at FROM memories ORDER BY created_at DESC LIMIT ?',
    [limit]
  )
}

export function deleteMemory(id: string): void {
  db.run('DELETE FROM memories WHERE id=?', [id])
  scheduleSave()
}

/** 清空全部记忆条目（压缩后整表替换用）。 */
export function clearMemories(): void {
  db.run('DELETE FROM memories')
  scheduleSave()
}

/** 清空全部记忆（画像 / 人设 / 记忆条目 / 摘要），保留对话与消息。 */
export function clearAllMemory(): void {
  db.run('DELETE FROM user_profile')
  db.run('DELETE FROM ai_persona')
  db.run('DELETE FROM memories')
  db.run('DELETE FROM summaries')
  scheduleSave()
}

/** 记忆条目超过上限时删除最早的，保留最近 maxKeep 条。 */
export function pruneMemories(maxKeep: number): void {
  const rows = all<{ c: number }>('SELECT COUNT(*) AS c FROM memories')
  const cnt = rows[0]?.c ?? 0
  if (cnt <= maxKeep) return
  db.run(
    'DELETE FROM memories WHERE id IN (SELECT id FROM memories ORDER BY created_at ASC LIMIT ?)',
    [cnt - maxKeep]
  )
  scheduleSave()
}

export function getMaxSeq(convId: string): number {
  const rows = all<{ mx: number }>(
    'SELECT COALESCE(MAX(seq),0) AS mx FROM messages WHERE conversation_id=?',
    [convId]
  )
  return rows[0]?.mx ?? 0
}

export function getLatestSummary(
  convId: string
): { summary: string; end_seq: number } | null {
  const rows = all<{ summary: string; end_seq: number }>(
    'SELECT summary, end_seq FROM summaries WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1',
    [convId]
  )
  return rows[0] ?? null
}

export function setSummary(
  convId: string,
  summary: string,
  startSeq: number,
  endSeq: number
): void {
  db.run(
    'INSERT INTO summaries (id,conversation_id,summary,start_seq,end_seq,created_at) VALUES (?,?,?,?,?,?)',
    [uid(), convId, summary, startSeq, endSeq, Date.now()]
  )
  scheduleSave()
}
