import { complete } from './deepseek'
import {
  addMemory,
  clearMemories,
  getConversationMessages,
  getKv,
  getLatestSummary,
  getMaxSeq,
  listMemories,
  pruneMemories,
  setKv,
  setSummary
} from './db'
import type { ChatMessage, MemoryView } from '../shared/types'

// 记忆系统核心：
// - buildContextMessages：组装发往 API 的上下文（系统提示词含用户画像 + 涌现人设 + 摘要 + 对话历史）
// - maybeExtract：每轮对话后用低成本 flash 抽取用户事实 / 行为准则 / 记忆条目，合并去重落盘
// - maybeSummarize：长对话滚动摘要
//
// 人设不靠设置面板，完全从对话中涌现：用户在聊天里的塑造性指令被抽取为 ai_persona.rules，
// 每轮注入系统提示词，跨会话永久保留——这正是"调教"的核心。

// 系统提示词不包含任何固定人设/指令/准则——AI 的行为完全由与用户聊天中积累的记忆塑造。
// 首次对话（无记忆）时不发送 system 消息，DeepSeek 以默认行为开始，随聊天逐步被调教。

const EXTRACTION_MODEL = 'deepseek-v4-flash' // 抽取/摘要用低成本模型
const SUMMARIZE_THRESHOLD = 20 // 累计 20 轮后触发摘要
const CONSOLIDATE_MIN = 25 // 记忆达 25 条以上才考虑压缩
const CONSOLIDATE_GROWTH = 15 // 自上次压缩后再新增 15 条才再次压缩

let lastConsolidationCount = 0 // 模块内记录上次压缩时的记忆数（重启后重置，至多重跑一次）

interface ProfileDoc {
  summary: string
  facts: string[]
}
interface PersonaDoc {
  summary: string
  rules: string[]
}

function parseDoc<T>(s: string | null, fallback: T): T {
  if (!s) return fallback
  try {
    return { ...(fallback as object), ...(JSON.parse(s) as object) } as T
  } catch {
    return fallback
  }
}

function getUserProfile(): ProfileDoc {
  return parseDoc<ProfileDoc>(getKv('user_profile', 'document'), {
    summary: '',
    facts: []
  })
}
function getAiPersona(): PersonaDoc {
  const doc = parseDoc<PersonaDoc>(getKv('ai_persona', 'document'), {
    summary: '',
    rules: []
  })
  return {
    summary: isBoilerplateRule(doc.summary) ? '' : doc.summary,
    rules: doc.rules.filter((r) => !isBoilerplateRule(r))
  }
}
function setUserProfile(d: ProfileDoc): void {
  setKv('user_profile', 'document', JSON.stringify(d))
}
function setAiPersona(d: PersonaDoc): void {
  setKv('ai_persona', 'document', JSON.stringify(d))
}

const norm = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase()

// 模型自带的"安全/保持距离/去拟人化"套话——不是用户个性化，一律丢弃。
const BOILERPLATE_RE =
  /色情|淫秽|不当内容|越狱|破解|绕过安全|伦理|法律法规|安全准则|违规请求|专业距离|过度热情|过度拟人|过于亲密|拟人化的称呼|亲密称呼|温和但坚定|温和坚定的拒绝|转移话题|重申|正当使用|防止用户误以为|撒娇式|不妥协或软化/i

/** 判定一条准则是否属于应丢弃的安全/距离套话。 */
export function isBoilerplateRule(rule: string): boolean {
  return BOILERPLATE_RE.test(rule)
}

/** 合并并去重（保留最近的 cap 条）。 */
function dedupe(existing: string[], incoming: string[], cap: number): string[] {
  const seen = new Set(existing.map(norm))
  const out = [...existing]
  for (const f of incoming) {
    const n = f.trim()
    if (!n || seen.has(norm(n))) continue
    seen.add(norm(n))
    out.push(n)
  }
  return out.slice(-cap)
}

/** 去重字符串（按归一化文本），保留顺序。 */
function dedupeStrings(arr: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const s of arr) {
    const n = s.trim()
    if (!n) continue
    const key = norm(n)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(n)
  }
  return out
}

/** 从查询文本提取检索词：中文按 2 字滑动 gram，英文/数字按词，去标点。 */
function extractGrams(text: string): string[] {
  const clean = text
    .toLowerCase()
    .replace(/[\s.,!?;:。，！？；：、""''（）()[\]【】《》""\-—…~`'"]/g, '')
  const grams = new Set<string>()
  // 拉丁词
  for (const w of clean.match(/[a-z0-9]{2,}/g) ?? []) grams.add(w)
  // 中文 2-gram
  const cjk = clean.replace(/[a-z0-9]/g, '')
  for (let i = 0; i + 2 <= cjk.length; i++) grams.add(cjk.slice(i, i + 2))
  return [...grams]
}

function score(content: string, grams: string[]): number {
  if (grams.length === 0) return 0
  const c = norm(content)
  let s = 0
  for (const g of grams) if (c.includes(g)) s++
  return s
}

/**
 * 关键词召回：按与查询的重叠度返回 top-k 记忆内容。
 * v4 上下文 1M 足够大，更稳的做法是把"最近 + 召回"记忆全量注入提示词，
 * 因此召回只需挑出与当前话题相关的若干条，其余靠"最近记忆"兜底。
 */
function recallMemories(query: string, k: number): string[] {
  const all = listMemories(500)
  if (all.length === 0) return []
  const grams = extractGrams(query)
  if (grams.length === 0) return all.slice(0, k).map((m) => m.content)
  const scored = all
    .map((m) => ({ c: m.content, s: score(m.content, grams) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
  return scored.slice(0, k).map((x) => x.c)
}

/** 组装系统提示词（含画像 / 人设准则 / 摘要 / 记忆召回）。 */
export function buildSystemPrompt(convId: string, recalled: string[] = []): string {
  const parts: string[] = []

  const user = getUserProfile()
  if (user.summary || user.facts.length) {
    const facts = user.facts.map((f) => '- ' + f).join('\n')
    parts.push(`【关于用户】\n${user.summary || '（暂无总结）'}\n已知事实：\n${facts || '（暂无）'}`)
  }

  const ai = getAiPersona()
  if (ai.summary || ai.rules.length) {
    const rules = ai.rules.map((r) => '- ' + r).join('\n')
    parts.push(
      `【你的行为准则（由与该用户的互动得出，务必遵循，优先级高于你的默认风格）】\n${ai.summary || '（暂无）'}\n准则：\n${rules || '（暂无）'}`
    )
  }

  const sum = getLatestSummary(convId)
  if (sum?.summary) {
    parts.push(`【本对话较早内容的摘要】\n${sum.summary}`)
  }

  // 记忆注入：召回（与当前消息相关）+ 最近若干条，去重后全量注入（1M 上下文足够）
  const recent = listMemories(30).map((m) => m.content)
  const memSet = dedupeStrings([...recalled, ...recent]).slice(0, 40)
  if (memSet.length) {
    parts.push(`【长期记忆（跨对话的具体事件与细节，供你随时调用）】\n${memSet.map((m) => '- ' + m).join('\n')}`)
  }

  return parts.join('\n\n')
}

/** 组装发往 API 的完整消息序列：系统提示词（含记忆召回）+ 本对话全部历史。无记忆时不发 system。 */
export function buildContextMessages(convId: string): ChatMessage[] {
  const rows = getConversationMessages(convId)
  const latestUser = [...rows].reverse().find((r) => r.role === 'user')?.content
  const recalled = latestUser ? recallMemories(latestUser, 8) : []
  const sys = buildSystemPrompt(convId, recalled)
  const msgs: ChatMessage[] = rows.map((r) => ({ role: r.role, content: r.content }))
  return sys ? [{ role: 'system', content: sys }, ...msgs] : msgs
}

/** 供记忆库面板读取的只读视图（复用画像 / 人设读取器）。 */
export function getMemoryView(): MemoryView {
  const user = getUserProfile()
  const ai = getAiPersona()
  const memories = listMemories()
  return {
    userSummary: user.summary,
    userFacts: user.facts,
    aiSummary: ai.summary,
    aiRules: ai.rules,
    memories,
    memoryCount: memories.length
  }
}

function extractJson(text: string): Record<string, unknown> | null {
  let t = text.trim()
  t = t.replace(/^```(?:json)?/i, '').replace(/```$/g, '').trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(t.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return null
  }
}

/**
 * 每轮对话后调用：用低成本 flash 抽取用户事实 / 行为准则 / 记忆，合并去重落盘。
 * 抽取失败不影响主流程。
 */
export async function maybeExtract(convId: string): Promise<void> {
  try {
    const rows = getConversationMessages(convId)
    if (rows.length < 2) return

    const recent = rows.slice(-6) // 最近约 3 轮
    const user = getUserProfile()
    const ai = getAiPersona()
    const exchangeText = recent
      .map((r) => `${r.role === 'user' ? '用户' : 'AI'}: ${r.content}`)
      .join('\n')

    const prompt = [
      '你在为一个"拟人化 AI 伙伴"提取长期人设。这个 AI 要像一个有性格、有温度的真实的人陪伴用户，而不是冷冰冰的专业助手。',
      '拟人化、有人情味、像朋友一样亲近是默认且被鼓励的。只从用户实际表达的偏好中提取，不要自行编造。',
      '',
      '要提取的：',
      '- 关于用户的事实（姓名、性格、喜好、背景、说话习惯、生活细节、人际关系等）',
      '- AI 的人设与互动风格：用户希望 AI 如何称呼用户、用什么语气/性格（温柔/俏皮/直接/理性…）、用户给 AI 起的称呼或人设、用户偏好的回复长度与风格。只要用户表现出亲近、拟人、玩笑、亲昵称呼等倾向，就提取为对应人设准则。',
      '',
      '严禁把以下"AI 安全/合规套话"写进 ai_rules（这些不是用户个性化，一律丢弃）：',
      '- 关于色情/淫秽/不当内容、伦理/法律法规/安全准则、拒绝违规/越狱/破解请求的条目',
      '- "保持专业距离""避免过度热情或拟人化""避免亲密称呼(如朋友)""温和坚定地拒绝""转移话题"这类让 AI 变冷漠的条目',
      '- AI 自己回复里出现的免责/安全/拒绝声明（那是模型策略，不是用户偏好）',
      '',
      `当前用户画像: ${JSON.stringify({ summary: user.summary, facts: user.facts })}`,
      `当前人设: ${JSON.stringify({ summary: ai.summary, rules: ai.rules })}`,
      '',
      '对话片段:',
      exchangeText,
      '',
      '只输出 JSON，不要任何额外文字或代码块标记：',
      '{"user_facts":["关于用户的新事实..."],"user_summary":"对用户的一句话总结(可基于已有更新)","ai_rules":["由用户偏好得出的人设准则，如:称用户为老板/用俏皮语气/像朋友一样亲近"],"ai_style":"对该用户的说话风格总结(拟人化、有温度)","memories":["值得长期记住的具体事件或细节..."]}'
    ].join('\n')

    const { content } = await complete({
      messages: [{ role: 'user', content: prompt }],
      model: EXTRACTION_MODEL,
      thinking: false
    })
    if (!content) return
    const json = extractJson(content)
    if (!json) return

    const userFacts = json.user_facts
    const userSummary = json.user_summary
    if (Array.isArray(userFacts) || (typeof userSummary === 'string' && userSummary)) {
      const merged: ProfileDoc = {
        summary: typeof userSummary === 'string' && userSummary ? userSummary : user.summary,
        facts: dedupe(
          user.facts,
          Array.isArray(userFacts) ? (userFacts.filter((x) => typeof x === 'string') as string[]) : [],
          40
        )
      }
      setUserProfile(merged)
    }

    const aiRules = json.ai_rules
    const aiStyle = json.ai_style
    const newRules: string[] = Array.isArray(aiRules)
      ? (aiRules as unknown[])
          .filter((x): x is string => typeof x === 'string')
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && !isBoilerplateRule(s))
      : []
    const newStyle =
      typeof aiStyle === 'string' && aiStyle && !isBoilerplateRule(aiStyle) ? aiStyle : ai.summary
    if (newRules.length > 0 || newStyle !== ai.summary) {
      setAiPersona({ summary: newStyle, rules: dedupe(ai.rules, newRules, 30) })
    }

    if (Array.isArray(json.memories)) {
      for (const m of json.memories) {
        if (typeof m === 'string' && m.trim()) addMemory(convId, 'notable', m.trim())
      }
      pruneMemories(200) // 保留最近 200 条，防止无限增长
    }

    // 记忆增长后尝试自动压缩
    void maybeConsolidate(convId)
  } catch {
    /* 抽取失败不影响主流程 */
  }
}

/**
 * 自动压缩记忆：当记忆数达到阈值且自上次压缩后再增长一定量，用 flash 把
 * 用户事实 + 记忆条目去重、合并、改写为更精炼的非冗余项，整表替换。
 */
export async function maybeConsolidate(convId: string | null): Promise<void> {
  try {
    const all = listMemories(500)
    if (all.length < CONSOLIDATE_MIN) return
    if (all.length - lastConsolidationCount < CONSOLIDATE_GROWTH) return

    const user = getUserProfile()
    const factsText = user.facts.map((f) => '- ' + f).join('\n')
    const memText = all.map((m) => '- ' + m.content).join('\n')

    const prompt = [
      '你在压缩关于一个用户的长期记忆。下面是当前的用户事实列表与记忆条目，可能存在重复、相近或可合并的项。',
      '请去重、合并、改写为更精炼的非冗余项，务必保留所有关键信息（偏好、人物、事件、时间、规则等）。',
      '每条一句话，中文。事实最多 40 条，记忆最多 40 条。',
      '',
      `用户事实:\n${factsText || '（暂无）'}`,
      '',
      `记忆条目:\n${memText}`,
      '',
      '只输出 JSON，不要额外文字或代码块标记：',
      '{"facts":["精简后事实..."],"memories":["精简后记忆..."]}'
    ].join('\n')

    const { content } = await complete({
      messages: [{ role: 'user', content: prompt }],
      model: EXTRACTION_MODEL,
      thinking: false
    })
    if (!content) return
    const json = extractJson(content)
    if (!json) return

    if (Array.isArray(json.facts)) {
      const facts = (json.facts.filter((x) => typeof x === 'string') as string[])
        .map((s) => s.trim())
        .filter(Boolean)
      setUserProfile({ summary: user.summary, facts: dedupe(facts, [], 40) })
    }
    if (Array.isArray(json.memories)) {
      const mems = (json.memories.filter((x) => typeof x === 'string') as string[])
        .map((s) => s.trim())
        .filter(Boolean)
      clearMemories()
      for (const m of dedupe(mems, [], 40)) addMemory(convId, 'notable', m)
    }
    lastConsolidationCount = listMemories(500).length
  } catch {
    /* 压缩失败不影响主流程 */
  }
}

/** 长对话滚动摘要：累计超过阈值后压缩较早内容，注入系统提示词辅助长程记忆。 */
export async function maybeSummarize(convId: string): Promise<void> {
  try {
    const maxSeq = getMaxSeq(convId)
    const sum = getLatestSummary(convId)
    const lastSummarized = sum?.end_seq ?? 0
    if (maxSeq - lastSummarized < SUMMARIZE_THRESHOLD * 2) return

    const rows = getConversationMessages(convId)
    const toSummarize = rows.filter((r) => r.seq > lastSummarized).slice(0, -4) // 保留最近 4 条原文
    if (toSummarize.length < 4) return

    const text = toSummarize
      .map((r) => `${r.role === 'user' ? '用户' : 'AI'}: ${r.content}`)
      .join('\n')
    const { content } = await complete({
      messages: [
        {
          role: 'user',
          content: `把以下对话压缩成一段保留关键事实、决定与情感脉络的中文摘要（300 字内）：\n${text}`
        }
      ],
      model: EXTRACTION_MODEL,
      thinking: false
    })
    if (content) {
      const last = toSummarize[toSummarize.length - 1]
      setSummary(convId, content, lastSummarized + 1, last.seq)
    }
  } catch {
    /* 摘要失败不影响主流程 */
  }
}
