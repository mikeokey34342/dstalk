import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { createWorkspaceTools, sha256Text } from '../../src/core/tools/workspace-tools'

describe('workspace tools', () => {
  it('拒绝工作区外路径', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-tools-'))
    const tools = createWorkspaceTools(root)
    await expect(tools.prepare('read_file', { path: '..\\outside.txt' })).rejects.toThrow(
      'PATH_OUTSIDE_WORKSPACE'
    )
    await expect(
      tools.prepare('read_file', { path: join(root, '..', 'outside.txt') })
    ).rejects.toThrow('PATH_OUTSIDE_WORKSPACE')
  })

  it('rejects a Junction or symbolic-link escape', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-tools-'))
    const outside = mkdtempSync(join(tmpdir(), 'dstalk-outside-'))
    writeFileSync(join(outside, 'secret.txt'), 'secret', 'utf8')
    symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const tools = createWorkspaceTools(root)

    await expect(tools.prepare('read_file', { path: 'escape/secret.txt' })).rejects.toThrow(
      'PATH_OUTSIDE_WORKSPACE'
    )
  })

  it('分页读取并搜索工作区文本', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-tools-'))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'a.ts'), 'line1\nneedle here\nline3\n', 'utf8')
    const tools = createWorkspaceTools(root)

    const read = await tools.prepare('read_file', { path: 'src/a.ts', startLine: 2, endLine: 2 })
    expect((await read.execute()).output).toContain('2: needle here')
    const search = await tools.prepare('search_text', { query: 'needle', path: 'src' })
    expect((await search.execute()).output).toContain('src\\a.ts:2:needle here')
  })

  it('补丁在授权执行前不改文件并校验哈希', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-tools-'))
    const path = join(root, 'note.txt')
    writeFileSync(path, 'old value', 'utf8')
    const tools = createWorkspaceTools(root)
    const prepared = await tools.prepare('apply_patch', {
      path: 'note.txt',
      oldText: 'old',
      newText: 'new',
      expectedSha256: sha256Text('old value')
    })

    expect(prepared.risk).toBe('write')
    expect(prepared.preview).toContain('-old value')
    expect(readFileSync(path, 'utf8')).toBe('old value')
    await prepared.execute()
    expect(readFileSync(path, 'utf8')).toBe('new value')

    const stale = await tools.prepare('apply_patch', {
      path: 'note.txt',
      oldText: 'new',
      newText: 'latest',
      expectedSha256: sha256Text('old value')
    })
    await expect(stale.execute()).rejects.toThrow('FILE_CHANGED_SINCE_READ')
  })

  it('rejects a patch whose resulting file exceeds 1 MB', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-tools-'))
    const tools = createWorkspaceTools(root)

    await expect(
      tools.prepare('apply_patch', {
        path: 'large.txt',
        oldText: '',
        newText: 'x'.repeat(1024 * 1024 + 1),
        expectedSha256: sha256Text('')
      })
    ).rejects.toThrow('PATCH_TOO_LARGE')
  })

  it('revalidates a missing patch target after an approved parent is replaced by a Junction', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dstalk-tools-'))
    const outside = mkdtempSync(join(tmpdir(), 'dstalk-outside-'))
    mkdirSync(join(root, 'pending'))
    const tools = createWorkspaceTools(root)
    const prepared = await tools.prepare('apply_patch', {
      path: 'pending/new.txt',
      oldText: '',
      newText: 'must stay inside',
      expectedSha256: sha256Text('')
    })

    renameSync(join(root, 'pending'), join(root, 'pending-original'))
    symlinkSync(outside, join(root, 'pending'), process.platform === 'win32' ? 'junction' : 'dir')

    await expect(prepared.execute()).rejects.toThrow('PATH_OUTSIDE_WORKSPACE')
    expect(() => readFileSync(join(outside, 'new.txt'), 'utf8')).toThrow()
  })
})
