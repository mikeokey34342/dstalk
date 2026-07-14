import { z } from 'zod'
import type { FunctionToolDefinition } from '../deepseek-client'
import type { PreparedTool } from './workspace-tools'
import { createWorkspaceTools } from './workspace-tools'
import { createProcessTools } from './process-tools'
import { createWebTools } from './web-tools'

const planSchema = z.object({
  steps: z
    .array(
      z.object({
        text: z.string().min(1).max(500),
        status: z.enum(['pending', 'in_progress', 'completed'])
      })
    )
    .max(20)
})

const schemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  update_plan: planSchema,
  get_datetime: z.object({}),
  list_directory: z.object({ path: z.string().default('.') }),
  search_text: z.object({ query: z.string().min(1), path: z.string().default('.') }),
  read_file: z.object({
    path: z.string().min(1),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional()
  }),
  apply_patch: z.object({
    path: z.string().min(1),
    oldText: z.string(),
    newText: z.string(),
    expectedSha256: z.string().regex(/^[a-f0-9]{64}$/i)
  }),
  run_process: z.object({
    program: z.string().min(1),
    args: z.array(z.string()).max(256).default([]),
    cwd: z.string().default('.'),
    timeoutMs: z.number().int().positive().max(600_000).optional()
  }),
  run_shell: z.object({
    command: z.string().min(1),
    cwd: z.string().default('.'),
    timeoutMs: z.number().int().positive().max(600_000).optional()
  }),
  web_search: z.object({ query: z.string().min(1).max(2_000) }),
  fetch_url: z.object({ url: z.string().url() })
}

function definition(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = []
): FunctionToolDefinition {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties, required, additionalProperties: false }
    }
  }
}

export const AGENT_TOOL_DEFINITIONS: FunctionToolDefinition[] = [
  definition(
    'update_plan',
    'Update the current task plan with at most 20 steps.',
    {
      steps: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }
          },
          required: ['text', 'status'],
          additionalProperties: false
        }
      }
    },
    ['steps']
  ),
  definition('get_datetime', 'Get the local date, time, and timezone.', {}),
  definition(
    'list_directory',
    'List up to 500 entries inside the selected workspace.',
    { path: { type: 'string', default: '.' } }
  ),
  definition(
    'search_text',
    'Search text inside workspace files.',
    { query: { type: 'string' }, path: { type: 'string', default: '.' } },
    ['query']
  ),
  definition(
    'read_file',
    'Read a page of a text file with line numbers.',
    {
      path: { type: 'string' },
      startLine: { type: 'integer', minimum: 1 },
      endLine: { type: 'integer', minimum: 1 }
    },
    ['path']
  ),
  definition(
    'apply_patch',
    'Create or modify one file. Requires the SHA-256 of the file version that was read.',
    {
      path: { type: 'string' },
      oldText: { type: 'string' },
      newText: { type: 'string' },
      expectedSha256: { type: 'string' }
    },
    ['path', 'oldText', 'newText', 'expectedSha256']
  ),
  definition(
    'run_process',
    'Run a non-shell program with separated arguments in the workspace.',
    {
      program: { type: 'string' },
      args: { type: 'array', items: { type: 'string' }, default: [] },
      cwd: { type: 'string', default: '.' },
      timeoutMs: { type: 'integer', minimum: 1, maximum: 600000 }
    },
    ['program']
  ),
  definition(
    'run_shell',
    'Run a PowerShell command. Every call requires separate approval.',
    {
      command: { type: 'string' },
      cwd: { type: 'string', default: '.' },
      timeoutMs: { type: 'integer', minimum: 1, maximum: 600000 }
    },
    ['command']
  ),
  definition(
    'web_search',
    'Search the public web with Tavily.',
    { query: { type: 'string' } },
    ['query']
  ),
  definition('fetch_url', 'Fetch bounded text from a public HTTP(S) URL.', { url: { type: 'string' } }, [
    'url'
  ])
]

export interface AgentToolRegistry {
  definitions: FunctionToolDefinition[]
  prepare(name: string, args: unknown): Promise<PreparedTool>
}

export function createAgentTools(workspaceRoot: string, tavilyKey?: string): AgentToolRegistry {
  const workspace = createWorkspaceTools(workspaceRoot)
  const process = createProcessTools(workspaceRoot)
  const web = createWebTools({ tavilyKey })
  return {
    definitions: AGENT_TOOL_DEFINITIONS,
    async prepare(name, raw): Promise<PreparedTool> {
      const schema = schemas[name]
      if (!schema) throw new Error('UNKNOWN_TOOL')
      const parsed = schema.safeParse(raw)
      if (!parsed.success) throw new Error(`INVALID_TOOL_ARGUMENTS:${parsed.error.issues[0]?.message}`)
      const args = parsed.data

      if (name === 'update_plan') {
        const steps = (args as z.infer<typeof planSchema>).steps
        return {
          name,
          risk: 'read',
          summary: 'Update task plan',
          approvalScope: 'plan',
          planSteps: steps,
          execute: async () => ({ output: JSON.stringify({ steps }) })
        }
      }
      if (name === 'get_datetime') {
        return {
          name,
          risk: 'read',
          summary: 'Get local date and time',
          approvalScope: 'datetime',
          execute: async () => {
            const now = new Date()
            return {
              output: JSON.stringify({
                iso: now.toISOString(),
                local: now.toString(),
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
              })
            }
          }
        }
      }
      if (['list_directory', 'search_text', 'read_file', 'apply_patch'].includes(name)) {
        return workspace.prepare(name, args)
      }
      if (['run_process', 'run_shell'].includes(name)) return process.prepare(name, args)
      return web.prepare(name, args)
    }
  }
}
