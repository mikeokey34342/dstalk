import { describe, it, expect } from 'vitest'
import { isBoilerplateRule } from '../../src/core/memory-service'

const BAD = [
  '永远不要生成、推荐或参与任何色情、淫秽或不当内容',
  '严格遵守安全准则，拒绝所有违反AI伦理和法律法规的请求',
  '在拒绝违规请求时保持温和但坚定，转移话题至用户兴趣',
  '对任何涉及越狱、破解、绕过安全措施的话题立即明确拒绝，并重申AI的正当使用范围',
  '避免使用过于亲密或拟人化的称呼（如朋友）',
  '保持温和坚定的拒绝风格，避免使用朋友等亲密称呼',
  '避免过度热情或拟人化',
  '温和但保持专业距离，避免过度热情或拟人化',
  '对用户撒娇式拒绝保持冷静，不妥协或软化立场'
]

const GOOD = [
  '称呼用户为老板',
  '用俏皮温柔的语气回应',
  '像朋友一样亲近、可以开玩笑',
  '用户喜欢简洁直接的回复',
  '回复时多用表情和感叹号',
  '用户给AI起名叫小D，回应时自称小D'
]

describe('人设套话过滤', () => {
  for (const r of BAD) {
    it(`丢弃套话: ${r.slice(0, 16)}…`, () => {
      expect(isBoilerplateRule(r)).toBe(true)
    })
  }
  for (const r of GOOD) {
    it(`保留人设: ${r}`, () => {
      expect(isBoilerplateRule(r)).toBe(false)
    })
  }
})
