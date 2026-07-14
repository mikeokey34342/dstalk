import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { CoreService } from '../../src/core/service'

describe('CoreService RPC', () => {
  it('通过统一分发器管理会话和工作区', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-service-'))
    const service = new CoreService(join(dir, 'memory.db'))
    service.open()

    const conversation = await service.dispatch('conversations.create', { title: 'RPC 对话' })
    expect(conversation).toEqual(expect.objectContaining({ title: 'RPC 对话' }))

    await service.dispatch('workspace.set', {
      conversationId: (conversation as { id: string }).id,
      rootPath: 'C:\\Work',
      canonicalPath: 'C:\\Work'
    })
    expect(
      await service.dispatch('workspace.get', {
        conversationId: (conversation as { id: string }).id
      })
    ).toEqual(expect.objectContaining({ canonical_path: 'C:\\Work' }))
    service.close()
  })

  it('未知方法返回稳定错误码', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dstalk-core-service-'))
    const service = new CoreService(join(dir, 'memory.db'))
    service.open()

    await expect(service.dispatch('unknown.method', {})).rejects.toThrow('UNKNOWN_CORE_METHOD')
    service.close()
  })
})
