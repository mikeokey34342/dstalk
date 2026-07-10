import { describe, it, expect } from 'vitest'
import {
  addMessageInputSchema,
  apiKeySchema,
  chatSendRequestSchema,
  configPatchSchema,
  idSchema,
  keyIdSchema,
  titleSchema
} from '../../src/main/schemas'

describe('chatSendRequestSchema', () => {
  it('合法', () => {
    expect(
      chatSendRequestSchema.safeParse({
        conversationId: 'abc123def456',
        model: 'deepseek-v4-flash',
        thinking: true
      }).success
    ).toBe(true)
  })
  it('拒绝未知 model', () => {
    expect(
      chatSendRequestSchema.safeParse({ conversationId: 'abc123def456', model: 'gpt-4' }).success
    ).toBe(false)
  })
  it('拒绝坏 conversationId', () => {
    expect(chatSendRequestSchema.safeParse({ conversationId: 'has space!' }).success).toBe(false)
  })
})

describe('configPatchSchema', () => {
  it('拒绝多余键', () => {
    expect(configPatchSchema.safeParse({ theme: 'dark', extra: 1 }).success).toBe(false)
  })
  it('枚举校验', () => {
    expect(configPatchSchema.safeParse({ theme: 'pink' }).success).toBe(false)
    expect(configPatchSchema.safeParse({ language: 'en-US' }).success).toBe(true)
  })
})

describe('addMessageInputSchema', () => {
  it('拒绝 role=system', () => {
    expect(addMessageInputSchema.safeParse({ role: 'system', content: 'x' }).success).toBe(false)
  })
  it('拒绝空 content', () => {
    expect(addMessageInputSchema.safeParse({ role: 'user', content: '' }).success).toBe(false)
  })
})

describe('限制', () => {
  it('apiKey 512 上限', () => {
    expect(apiKeySchema.safeParse('k'.repeat(512)).success).toBe(true)
    expect(apiKeySchema.safeParse('k'.repeat(513)).success).toBe(false)
  })
  it('title 200 上限', () => {
    expect(titleSchema.safeParse('t'.repeat(200)).success).toBe(true)
    expect(titleSchema.safeParse('t'.repeat(201)).success).toBe(false)
  })
  it('id 格式', () => {
    expect(idSchema.safeParse('abc123def').success).toBe(true)
    expect(idSchema.safeParse('has space').success).toBe(false)
  })
  it('keyId 允许连字符', () => {
    expect(keyIdSchema.safeParse('a1b2c3d4-e5f6-7890-abcd-ef1234567890').success).toBe(true)
  })
})
