import { createHash, randomUUID } from 'crypto'
import { spawn } from 'child_process'
import { existsSync, realpathSync } from 'fs'
import { basename, delimiter, extname, isAbsolute, join, resolve, sep } from 'path'
import type {
  PreparedTool,
  ToolExecutionOptions,
  ToolExecutionResult
} from './workspace-tools'

const RAW_OUTPUT_LIMIT = 1024 * 1024
const MODEL_OUTPUT_LIMIT = 200 * 1024
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000
const SHELL_PROGRAMS = new Set([
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'cmd',
  'cmd.exe',
  'bash',
  'bash.exe',
  'sh',
  'sh.exe',
  'wsl',
  'wsl.exe'
])
const SHELL_EXTENSIONS = new Set(['.bat', '.cmd', '.ps1', '.sh'])

export interface ProcessExecutionResult extends ToolExecutionResult {
  exitCode: number | null
  signal: NodeJS.Signals | null
  truncated: boolean
  timedOut: boolean
}

function isInside(root: string, candidate: string): boolean {
  const normalizedRoot = root.toLocaleLowerCase()
  const normalizedCandidate = candidate.toLocaleLowerCase()
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep)
  )
}

function resolveWorkingDirectory(root: string, input: unknown): string {
  const candidate = resolve(root, typeof input === 'string' && input ? input : '.')
  if (!isInside(root, candidate) || !existsSync(candidate)) throw new Error('INVALID_PROCESS_CWD')
  const canonical = realpathSync.native(candidate)
  if (!isInside(root, canonical)) throw new Error('PROCESS_CWD_OUTSIDE_WORKSPACE')
  return canonical
}

function timeoutValue(input: unknown): number {
  const requested = Number(input ?? DEFAULT_TIMEOUT_MS)
  if (!Number.isFinite(requested) || requested <= 0) throw new Error('INVALID_PROCESS_TIMEOUT')
  return Math.min(Math.trunc(requested), MAX_TIMEOUT_MS)
}

function normalizedProgram(input: unknown, cwd: string): string {
  const value = String(input ?? '').trim()
  if (!value || value.includes('\0')) throw new Error('INVALID_PROCESS_PROGRAM')
  const lowerBase = basename(value).toLocaleLowerCase()
  if (SHELL_PROGRAMS.has(lowerBase) || SHELL_EXTENSIONS.has(extname(lowerBase))) {
    throw new Error('SHELL_REQUIRES_RUN_SHELL')
  }
  if (isAbsolute(value)) {
    if (!existsSync(value)) throw new Error('PROCESS_PROGRAM_NOT_FOUND')
    return realpathSync.native(value)
  }
  if (value.includes('\\') || value.includes('/')) {
    const candidate = resolve(cwd, value)
    if (!existsSync(candidate)) throw new Error('PROCESS_PROGRAM_NOT_FOUND')
    return realpathSync.native(candidate)
  }
  const extensions =
    process.platform === 'win32' && !extname(value)
      ? (process.env.PATHEXT ?? '.COM;.EXE').split(';').filter(Boolean)
      : ['']
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const directory = entry.replace(/^"|"$/g, '')
    if (!directory) continue
    for (const extension of extensions) {
      const candidate = join(directory, value + extension)
      if (existsSync(candidate)) return realpathSync.native(candidate)
    }
  }
  throw new Error('PROCESS_PROGRAM_NOT_FOUND')
}

function stringArguments(input: unknown): string[] {
  if (!Array.isArray(input) || input.some((value) => typeof value !== 'string')) {
    throw new Error('INVALID_PROCESS_ARGUMENTS')
  }
  if (input.length > 256) throw new Error('TOO_MANY_PROCESS_ARGUMENTS')
  return input
}

function approvalSignature(program: string, args: string[], cwd: string): string {
  const normalized = JSON.stringify({
    program: program.toLocaleLowerCase(),
    args,
    cwd: cwd.toLocaleLowerCase()
  })
  return `process:sha256:${createHash('sha256').update(normalized).digest('hex')}`
}

function boundedModelOutput(raw: Buffer, rawTruncated: boolean): string {
  const decoded = raw.toString('utf8')
  if (!rawTruncated && Buffer.byteLength(decoded, 'utf8') <= MODEL_OUTPUT_LIMIT) return decoded
  const marker = Buffer.from('\n[output truncated; retained first and last sections]\n')
  const retainedBytes = MODEL_OUTPUT_LIMIT - marker.length
  const headBytes = Math.floor(retainedBytes / 2)
  const tailBytes = retainedBytes - headBytes
  return Buffer.concat([
    raw.subarray(0, headBytes),
    marker,
    raw.subarray(Math.max(0, raw.length - tailBytes))
  ]).toString('utf8')
}

function stopProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid || child.killed) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore'
    })
    killer.unref()
  } else {
    child.kill('SIGKILL')
  }
}

function executeProcess(
  program: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  options?: ToolExecutionOptions
): Promise<ProcessExecutionResult> {
  return new Promise((resolvePromise, reject) => {
    let head = Buffer.alloc(0)
    let tail = Buffer.alloc(0)
    let totalBytes = 0
    let truncated = false
    let timedOut = false
    let cancelled = false
    let settled = false
    let streamedBytes = 0
    const child = spawn(program, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const cancel = (): void => {
      cancelled = true
      stopProcessTree(child)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()

    const append = (chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const liveBytes = Math.min(buffer.length, Math.max(0, RAW_OUTPUT_LIMIT - streamedBytes))
      if (liveBytes > 0) {
        options?.onOutput?.(buffer.subarray(0, liveBytes).toString('utf8'))
        streamedBytes += liveBytes
      }
      const sectionLimit = RAW_OUTPUT_LIMIT / 2
      totalBytes += buffer.length
      let remainder = buffer
      if (head.length < sectionLimit) {
        const keep = Math.min(sectionLimit - head.length, remainder.length)
        head = Buffer.concat([head, remainder.subarray(0, keep)])
        remainder = remainder.subarray(keep)
      }
      if (remainder.length) {
        tail = Buffer.concat([tail, remainder])
        if (tail.length > sectionLimit) tail = tail.subarray(tail.length - sectionLimit)
      }
      truncated = totalBytes > RAW_OUTPUT_LIMIT
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.once('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      reject(new Error(`PROCESS_START_FAILED:${error.message}`))
    })
    child.once('close', (exitCode, exitSignal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (cancelled) {
        reject(new Error('PROCESS_CANCELLED'))
        return
      }
      const raw = Buffer.concat([head, tail])
      resolvePromise({
        output: boundedModelOutput(raw, truncated),
        ...(timedOut ? { errorCode: 'PROCESS_TIMEOUT' } : {}),
        exitCode,
        signal: exitSignal,
        truncated,
        timedOut
      })
    })
    const timer = setTimeout(() => {
      timedOut = true
      stopProcessTree(child)
    }, timeoutMs)
  })
}

export function createProcessTools(rootPath: string): {
  prepare(name: string, args: Record<string, unknown>): Promise<PreparedTool>
} {
  const root = realpathSync.native(rootPath)
  return {
    async prepare(name, raw): Promise<PreparedTool> {
      const cwd = resolveWorkingDirectory(root, raw.cwd)
      const timeoutMs = timeoutValue(raw.timeoutMs)

      if (name === 'run_process') {
        const program = normalizedProgram(raw.program, cwd)
        const args = stringArguments(raw.args ?? [])
        return {
          name,
          risk: 'process',
          summary: `${program} ${args.join(' ')}`.trim(),
          approvalScope: approvalSignature(program, args, cwd),
          execute: (signal, options) => {
            const executionCwd = resolveWorkingDirectory(root, cwd)
            const executionProgram = normalizedProgram(program, executionCwd)
            if (executionCwd.toLocaleLowerCase() !== cwd.toLocaleLowerCase()) {
              throw new Error('PROCESS_CWD_CHANGED_SINCE_APPROVAL')
            }
            if (executionProgram.toLocaleLowerCase() !== program.toLocaleLowerCase()) {
              throw new Error('PROCESS_PROGRAM_CHANGED_SINCE_APPROVAL')
            }
            return executeProcess(executionProgram, args, executionCwd, timeoutMs, signal, options)
          }
        }
      }

      if (name === 'run_shell') {
        const command = String(raw.command ?? '')
        if (!command || command.includes('\0')) throw new Error('INVALID_SHELL_COMMAND')
        return {
          name,
          risk: 'shell',
          summary: `PowerShell: ${command.slice(0, 500)}`,
          approvalScope: `shell:once:${randomUUID()}`,
          execute: (signal, options) => {
            const executionCwd = resolveWorkingDirectory(root, cwd)
            if (executionCwd.toLocaleLowerCase() !== cwd.toLocaleLowerCase()) {
              throw new Error('PROCESS_CWD_CHANGED_SINCE_APPROVAL')
            }
            return executeProcess(
              'powershell.exe',
              ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
              executionCwd,
              timeoutMs,
              signal,
              options
            )
          }
        }
      }

      throw new Error('UNKNOWN_TOOL')
    }
  }
}
