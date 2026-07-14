import { createHash, randomUUID } from 'crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path'

export type ToolRisk = 'read' | 'write' | 'process' | 'shell'

const MAX_PATCH_BYTES = 1024 * 1024

export interface ToolExecutionResult {
  output: string
  errorCode?: string
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  truncated?: boolean
  timedOut?: boolean
}

export interface ToolExecutionOptions {
  onOutput?: (content: string) => void
  allowRetry?: boolean
}

export interface PreparedTool {
  name: string
  risk: ToolRisk
  summary: string
  preview?: string
  approvalScope: string
  planSteps?: Array<{ text: string; status: string }>
  execute: (signal?: AbortSignal, options?: ToolExecutionOptions) => Promise<ToolExecutionResult>
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isInside(root: string, candidate: string): boolean {
  const normalizedRoot = root.toLocaleLowerCase()
  const normalizedCandidate = candidate.toLocaleLowerCase()
  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep)
  )
}

class WorkspaceBoundary {
  readonly root: string

  constructor(root: string) {
    this.root = realpathSync.native(root)
  }

  resolve(input: string, allowMissing = false): string {
    if (!input || input.includes('\0')) throw new Error('INVALID_PATH')
    const candidate = isAbsolute(input) ? resolve(input) : resolve(this.root, input)
    if (!isInside(this.root, candidate)) throw new Error('PATH_OUTSIDE_WORKSPACE')
    if (existsSync(candidate)) {
      const real = realpathSync.native(candidate)
      if (!isInside(this.root, real)) throw new Error('PATH_OUTSIDE_WORKSPACE')
      return real
    }
    if (!allowMissing) throw new Error('PATH_NOT_FOUND')

    let parent = dirname(candidate)
    while (!existsSync(parent)) {
      const next = dirname(parent)
      if (next === parent) throw new Error('PATH_OUTSIDE_WORKSPACE')
      parent = next
    }
    const realParent = realpathSync.native(parent)
    if (!isInside(this.root, realParent)) throw new Error('PATH_OUTSIDE_WORKSPACE')
    return candidate
  }
}

function textPreview(before: string, after: string): string {
  const beforeLines = before.split(/\r?\n/).slice(0, 200).map((line) => `-${line}`)
  const afterLines = after.split(/\r?\n/).slice(0, 200).map((line) => `+${line}`)
  return [...beforeLines, ...afterLines].join('\n').slice(0, 64 * 1024)
}

function readText(path: string): string {
  const stat = statSync(path)
  if (!stat.isFile()) throw new Error('PATH_NOT_FILE')
  if (stat.size > 1024 * 1024) throw new Error('FILE_TOO_LARGE')
  return readFileSync(path, 'utf8')
}

export function createWorkspaceTools(root: string): {
  prepare(name: string, args: Record<string, unknown>): Promise<PreparedTool>
} {
  const boundary = new WorkspaceBoundary(root)

  return {
    async prepare(name: string, args: Record<string, unknown>): Promise<PreparedTool> {
      if (name === 'list_directory') {
        const target = boundary.resolve(String(args.path ?? '.'))
        return {
          name,
          risk: 'read',
          summary: `列出 ${relative(boundary.root, target) || '.'}`,
          approvalScope: target,
          execute: async () => {
            const executionTarget = boundary.resolve(target)
            if (!lstatSync(executionTarget).isDirectory()) throw new Error('PATH_NOT_DIRECTORY')
            const entries = readdirSync(executionTarget, { withFileTypes: true })
              .slice(0, 500)
              .map((entry) => `${entry.isDirectory() ? '[dir]' : '[file]'} ${entry.name}`)
            return { output: entries.join('\n') || '(empty)' }
          }
        }
      }

      if (name === 'read_file') {
        const target = boundary.resolve(String(args.path ?? ''))
        const startLine = Math.max(1, Number(args.startLine ?? 1))
        const endLine = Math.min(startLine + 1999, Number(args.endLine ?? startLine + 1999))
        return {
          name,
          risk: 'read',
          summary: `读取 ${relative(boundary.root, target)}`,
          approvalScope: target,
          execute: async () => {
            const executionTarget = boundary.resolve(target)
            const lines = readText(executionTarget).split(/\r?\n/)
            const output = lines
              .slice(startLine - 1, endLine)
              .map((line, index) => `${startLine + index}: ${line}`)
              .join('\n')
              .slice(0, 256 * 1024)
            return { output }
          }
        }
      }

      if (name === 'search_text') {
        const query = String(args.query ?? '')
        if (!query) throw new Error('EMPTY_SEARCH_QUERY')
        const target = boundary.resolve(String(args.path ?? '.'))
        return {
          name,
          risk: 'read',
          summary: `在 ${relative(boundary.root, target) || '.'} 搜索 ${query}`,
          approvalScope: target,
          execute: async () => {
            const results: string[] = []
            const visit = (path: string): void => {
              if (results.length >= 200) return
              const safePath = boundary.resolve(path)
              const stat = lstatSync(safePath)
              if (stat.isDirectory()) {
                for (const entry of readdirSync(safePath, { withFileTypes: true })) {
                  if (entry.name === '.git' || entry.name === 'node_modules') continue
                  visit(join(safePath, entry.name))
                  if (results.length >= 200) break
                }
                return
              }
              if (!stat.isFile() || stat.size > 1024 * 1024) return
              let text: string
              try {
                text = readFileSync(safePath, 'utf8')
              } catch {
                return
              }
              text.split(/\r?\n/).forEach((line, index) => {
                if (results.length < 200 && line.includes(query)) {
                  results.push(`${relative(boundary.root, safePath)}:${index + 1}:${line}`)
                }
              })
            }
            visit(target)
            return { output: (results.join('\n') || '(no matches)').slice(0, 128 * 1024) }
          }
        }
      }

      if (name === 'apply_patch') {
        const target = boundary.resolve(String(args.path ?? ''), true)
        const oldText = String(args.oldText ?? '')
        const newText = String(args.newText ?? '')
        const expectedSha256 = String(args.expectedSha256 ?? '')
        const before = existsSync(target) ? readText(target) : ''
        if (!expectedSha256) throw new Error('EXPECTED_SHA256_REQUIRED')
        if (oldText && before.split(oldText).length !== 2) throw new Error('PATCH_CONTEXT_NOT_UNIQUE')
        const after = oldText ? before.replace(oldText, newText) : before + newText
        if (before && !after) throw new Error('PATCH_WOULD_DELETE_FILE')
        if (Buffer.byteLength(after, 'utf8') > MAX_PATCH_BYTES) throw new Error('PATCH_TOO_LARGE')
        return {
          name,
          risk: 'write',
          summary: `修改 ${relative(boundary.root, target)}`,
          preview: textPreview(before, after),
          approvalScope: `write:${target}`,
          execute: async () => {
            const executionTarget = boundary.resolve(target, true)
            const current = existsSync(executionTarget)
              ? readText(boundary.resolve(executionTarget))
              : ''
            if (sha256Text(current) !== expectedSha256) throw new Error('FILE_CHANGED_SINCE_READ')
            const next = oldText ? current.replace(oldText, newText) : current + newText
            if (Buffer.byteLength(next, 'utf8') > MAX_PATCH_BYTES) throw new Error('PATCH_TOO_LARGE')
            mkdirSync(dirname(executionTarget), { recursive: true })
            const finalTarget = boundary.resolve(executionTarget, true)
            const temporary = `${finalTarget}.dstalk-${randomUUID()}.tmp`
            let writtenTemporary: string | null = null
            try {
              writeFileSync(temporary, next, 'utf8')
              writtenTemporary = boundary.resolve(temporary)
              const revalidatedTarget = boundary.resolve(finalTarget, true)
              renameSync(writtenTemporary, revalidatedTarget)
            } finally {
              if (writtenTemporary && existsSync(writtenTemporary)) unlinkSync(writtenTemporary)
            }
            return {
              output: `updated ${relative(boundary.root, finalTarget)} sha256=${sha256Text(next)}`
            }
          }
        }
      }

      throw new Error('UNKNOWN_TOOL')
    }
  }
}
