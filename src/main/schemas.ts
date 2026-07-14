import { z } from 'zod'

// IPC 参数运行时校验 schema。renderer 不能直接提交任意角色/超长内容/伪造 ID。

// 项目 uid = random().toString(36) + Date.now().toString(36)，均为 base36 无连字符。
const idRegex = /^[a-z0-9]{6,40}$/i

// randomUUID() 生成的 API Key id 含连字符。
const keyIdRegex = /^[a-z0-9-]{1,64}$/i

export const chatSendRequestSchema = z.object({
  conversationId: z.string().regex(idRegex),
  model: z.enum(['deepseek-v4-pro', 'deepseek-v4-flash']).optional(),
  thinking: z.boolean().optional(),
  reasoningEffort: z.enum(['high', 'max']).optional()
})

export const configPatchSchema = z
  .object({
    model: z.enum(['deepseek-v4-pro', 'deepseek-v4-flash']).optional(),
    thinking: z.boolean().optional(),
    reasoningEffort: z.enum(['high', 'max']).optional(),
    theme: z.enum(['auto', 'light', 'dark']).optional(),
    language: z.enum(['zh-CN', 'en-US']).optional()
  })
  .strict() // 拒绝多余键

export const addMessageInputSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(100000),
  reasoning: z.string().nullable().optional(),
  model: z.string().nullable().optional()
})

export const apiKeySchema = z.string().min(1).max(512)

export const titleSchema = z.string().min(1).max(200)

export const idSchema = z.string().regex(idRegex)

export const keyIdSchema = z.string().regex(keyIdRegex)

export const openExternalSchema = z.string().min(1).max(2048)

export const startRunRequestSchema = z
  .object({
    conversationId: z.string().regex(idRegex),
    mode: z.enum(['chat', 'agent']),
    text: z.string().min(1).max(100000),
    model: z.enum(['deepseek-v4-pro', 'deepseek-v4-flash']).optional(),
    thinking: z.boolean().optional(),
    reasoningEffort: z.enum(['high', 'max']).optional()
  })
  .strict()

export const runIdSchema = z.string().uuid()
export const secretProviderSchema = z.enum(['deepseek', 'tavily'])
export const approvalResolutionSchema = z
  .object({
    runId: runIdSchema,
    approvalId: z.string().uuid(),
    decision: z.enum(['allow_once', 'allow_run', 'deny'])
  })
  .strict()
