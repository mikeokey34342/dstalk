import { app, safeStorage } from 'electron'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import type { Language, MaskedApiKey, Model, ReasoningEffort, Theme } from '../shared/types'

// 本地配置：模型 / 思考 / 主题 / 语言 / 多个 API Key 历史。
// 全部存于 userData/config.json；API Key 用 safeStorage（OS 密钥环）加密，掩码展示。

interface ApiKeyRecord {
  id: string
  enc: string // base64(safeStorage.encryptString(key))
  addedAt: number
}

interface AppConfig {
  model: Model
  thinking: boolean
  reasoningEffort: ReasoningEffort
  theme: Theme
  language: Language
  apiKeys: ApiKeyRecord[]
  activeKeyId: string | null
  // 旧版单 key 迁移用
  apiKeyEnc?: string
}

const DEFAULT: AppConfig = {
  model: 'deepseek-v4-flash',
  thinking: true,
  reasoningEffort: 'high',
  theme: 'auto',
  language: 'zh-CN',
  apiKeys: [],
  activeKeyId: null
}

function configPath(): string {
  return join(app.getPath('userData'), 'config.json')
}

export function loadConfig(): AppConfig {
  let parsed: Partial<AppConfig> = {}
  try {
    if (existsSync(configPath())) {
      parsed = JSON.parse(readFileSync(configPath(), 'utf8')) as Partial<AppConfig>
    }
  } catch {
    /* 损坏则回退默认 */
  }
  const merged = { ...DEFAULT, ...parsed }
  // 旧版单 key 迁移到多 key 列表
  if (parsed.apiKeyEnc && merged.apiKeys.length === 0) {
    merged.apiKeys = [
      { id: randomUUID(), enc: parsed.apiKeyEnc, addedAt: Date.now() }
    ]
    merged.activeKeyId = merged.apiKeys[0].id
    delete merged.apiKeyEnc
  }
  // activeKeyId 失效时回退到第一个
  if (merged.apiKeys.length > 0 && !merged.apiKeys.some((k) => k.id === merged.activeKeyId)) {
    merged.activeKeyId = merged.apiKeys[0].id
  }
  if (merged.apiKeys.length === 0) merged.activeKeyId = null
  return merged
}

export function saveConfig(patch: Partial<AppConfig>): AppConfig {
  const merged = { ...loadConfig(), ...patch }
  writeFileSync(configPath(), JSON.stringify(merged, null, 2), 'utf8')
  return merged
}

// ---- API Key 历史管理 ----

function decrypt(enc: string): string {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    }
  } catch {
    /* 解密失败视为空 */
  }
  return ''
}

function mask(plain: string): string {
  if (!plain) return ''
  if (plain.length <= 8) return '••••'
  return plain.slice(0, 4) + '••••' + plain.slice(-4)
}

export function getApiKey(): string {
  const c = loadConfig()
  const active = c.apiKeys.find((k) => k.id === c.activeKeyId)
  return active ? decrypt(active.enc) : ''
}

export function listApiKeys(): MaskedApiKey[] {
  const c = loadConfig()
  return c.apiKeys.map((k) => ({
    id: k.id,
    masked: mask(decrypt(k.enc)),
    addedAt: k.addedAt,
    active: k.id === c.activeKeyId
  }))
}

export function addApiKey(plain: string): MaskedApiKey | null {
  const key = plain.trim()
  if (!key) return null
  if (!safeStorage.isEncryptionAvailable()) return null // 加密不可用拒绝存储明文
  const enc = safeStorage.encryptString(key).toString('base64')
  const record: ApiKeyRecord = { id: randomUUID(), enc, addedAt: Date.now() }
  const c = loadConfig()
  // 去重：已存在相同明文则激活已有项
  for (const k of c.apiKeys) {
    if (decrypt(k.enc) === key) {
      saveConfig({ activeKeyId: k.id })
      return { id: k.id, masked: mask(key), addedAt: k.addedAt, active: true }
    }
  }
  saveConfig({
    apiKeys: [...c.apiKeys, record],
    activeKeyId: record.id
  })
  return { id: record.id, masked: mask(key), addedAt: record.addedAt, active: true }
}

export function setActiveApiKey(id: string): void {
  const c = loadConfig()
  if (c.apiKeys.some((k) => k.id === id)) saveConfig({ activeKeyId: id })
}

export function deleteApiKey(id: string): void {
  const c = loadConfig()
  const remaining = c.apiKeys.filter((k) => k.id !== id)
  let activeKeyId = c.activeKeyId
  if (activeKeyId === id) {
    activeKeyId = remaining.length > 0 ? remaining[0].id : null
  }
  saveConfig({ apiKeys: remaining, activeKeyId })
}

// 旧版兼容（迁移后不再使用，但保留给可能残留的调用）
export function setApiKey(key: string): void {
  if (!key) return
  addApiKey(key)
}
