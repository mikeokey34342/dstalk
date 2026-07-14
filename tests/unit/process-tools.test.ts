import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProcessTools } from '../../src/core/tools/process-tools'

const temporaryDirectories: string[] = []

function workspace(): string {
  const path = mkdtempSync(join(tmpdir(), 'dstalk-process-'))
  temporaryDirectories.push(path)
  return path
}

afterEach(() => {
  for (const path of temporaryDirectories.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe('process tools', () => {
  it('runs a program without a shell and creates a stable approval signature', async () => {
    const root = workspace()
    const tools = createProcessTools(root)
    const args = {
      program: process.execPath,
      args: ['-e', 'process.stdout.write("hello")'],
      cwd: '.',
      timeoutMs: 5_000
    }

    const first = await tools.prepare('run_process', args)
    const second = await tools.prepare('run_process', args)

    expect(first.risk).toBe('process')
    expect(first.approvalScope).toBe(second.approvalScope)
    expect(first.approvalScope).toMatch(/^process:sha256:/)
    await expect(first.execute()).resolves.toMatchObject({
      output: expect.stringContaining('hello'),
      exitCode: 0
    })
  })

  it('streams bounded process output while the process is running', async () => {
    const tools = createProcessTools(workspace())
    const prepared = await tools.prepare('run_process', {
      program: process.execPath,
      args: ['-e', 'process.stdout.write("live output")'],
      timeoutMs: 5_000
    })
    const chunks: string[] = []

    await prepared.execute(undefined, { onOutput: (content) => chunks.push(content) })

    expect(chunks.join('')).toContain('live output')
  })

  it('rejects shell entry points from run_process', async () => {
    const tools = createProcessTools(workspace())
    await expect(
      tools.prepare('run_process', { program: 'powershell.exe', args: ['-Command', 'echo unsafe'] })
    ).rejects.toThrow('SHELL_REQUIRES_RUN_SHELL')
    await expect(
      tools.prepare('run_process', { program: 'build.cmd', args: [] })
    ).rejects.toThrow('SHELL_REQUIRES_RUN_SHELL')
  })

  it('marks timed-out execution as a structured tool error', async () => {
    const tools = createProcessTools(workspace())
    const prepared = await tools.prepare('run_process', {
      program: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      timeoutMs: 50
    })

    await expect(prepared.execute()).resolves.toMatchObject({
      timedOut: true,
      errorCode: 'PROCESS_TIMEOUT'
    })
  })

  it('retains both the beginning and the end when output is truncated', async () => {
    const tools = createProcessTools(workspace())
    const prepared = await tools.prepare('run_process', {
      program: process.execPath,
      args: [
        '-e',
        "process.stdout.write('HEAD' + 'a'.repeat(700000) + 'z'.repeat(700000) + 'TAIL')"
      ],
      timeoutMs: 5_000
    })
    const result = await prepared.execute()

    expect(result.truncated).toBe(true)
    expect(result.output).toContain('HEAD')
    expect(result.output).toContain('TAIL')
  })

  it('classifies PowerShell as per-call shell approval and truncates large output', async () => {
    const tools = createProcessTools(workspace())
    const prepared = await tools.prepare('run_shell', {
      command: "$value = 'x' * 1100000; [Console]::Out.Write($value)",
      timeoutMs: 500
    })

    expect(prepared.risk).toBe('shell')
    expect(prepared.approvalScope).toMatch(/^shell:once:/)
    const result = await prepared.execute()
    expect(result.truncated).toBe(true)
    expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(200 * 1024)
    expect(result.output).toContain('[output truncated')
  })

  it('stops the spawned process tree when the run is cancelled', async () => {
    const tools = createProcessTools(workspace())
    const prepared = await tools.prepare('run_process', {
      program: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      timeoutMs: 500
    })
    const controller = new AbortController()
    const execution = prepared.execute(controller.signal)
    setTimeout(() => controller.abort(), 20)

    await expect(execution).rejects.toThrow('PROCESS_CANCELLED')
  })
})
