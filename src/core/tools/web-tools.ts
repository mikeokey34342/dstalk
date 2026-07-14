import { lookup as dnsLookup } from 'dns/promises'
import { isIP } from 'net'
import { convert } from 'html-to-text'
import { Agent, fetch as undiciFetch } from 'undici'
import type {
  PreparedTool,
  ToolExecutionOptions,
  ToolExecutionResult
} from './workspace-tools'

const DOWNLOAD_LIMIT = 2 * 1024 * 1024
const TEXT_LIMIT = 100_000
const REDIRECT_LIMIT = 5
const REQUEST_TIMEOUT_MS = 30_000

type Lookup = (hostname: string) => Promise<string[]>

interface ResolvedWebUrl {
  url: URL
  addresses: string[]
}

export interface WebToolOptions {
  tavilyKey?: string
  fetch?: typeof globalThis.fetch
  lookup?: Lookup
  sleep?: (milliseconds: number) => Promise<void>
  requestTimeoutMs?: number
}

interface WebToolResult extends ToolExecutionResult {
  errorCode?: string
}

function ipv4Parts(address: string): number[] | null {
  const parts = address.split('.').map(Number)
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null
}

function isPrivateIpv4(address: string): boolean {
  const parts = ipv4Parts(address)
  if (!parts) return true
  const [a, b, c] = parts
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  )
}

function parseIpv6Words(address: string): number[] | null {
  const normalized = address.toLocaleLowerCase().split('%')[0]
  if (!normalized || normalized.indexOf('::') !== normalized.lastIndexOf('::')) return null
  const parseSide = (side: string): number[] | null => {
    if (!side) return []
    const result: number[] = []
    for (const part of side.split(':')) {
      if (!part) return null
      if (part.includes('.')) {
        const ipv4 = ipv4Parts(part)
        if (!ipv4) return null
        result.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
        continue
      }
      if (!/^[a-f0-9]{1,4}$/.test(part)) return null
      result.push(Number.parseInt(part, 16))
    }
    return result
  }
  const compressed = normalized.includes('::')
  const [leftRaw, rightRaw = ''] = compressed ? normalized.split('::') : [normalized, '']
  const left = parseSide(leftRaw)
  const right = parseSide(rightRaw)
  if (!left || !right) return null
  if (!compressed) return left.length === 8 ? left : null
  const zeros = 8 - left.length - right.length
  return zeros >= 1 ? [...left, ...Array<number>(zeros).fill(0), ...right] : null
}

function isPrivateIpv6(address: string): boolean {
  const words = parseIpv6Words(address)
  if (!words) return true
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) return true
  if (words.slice(0, 6).every((word) => word === 0)) return true
  if ((words[0] & 0xe000) !== 0x2000) return true
  if (words[0] === 0x2002) return true
  if (
    words[0] === 0x2001 &&
    (words[1] === 0x0000 ||
      words[1] === 0x0002 ||
      words[1] === 0x0db8 ||
      (words[1] & 0xfff0) === 0x0010 ||
      (words[1] & 0xfff0) === 0x0020)
  ) {
    return true
  }
  return false
}

function isPublicAddress(address: string): boolean {
  const kind = isIP(address)
  if (kind === 4) return !isPrivateIpv4(address)
  if (kind === 6) return !isPrivateIpv6(address)
  return false
}

function retryDelay(retryAfter: string | null, attempt: number): number {
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, 60_000)
    const date = Date.parse(retryAfter)
    if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 60_000))
  }
  return Math.min(1_000 * 2 ** attempt, 10_000)
}

async function defaultLookup(hostname: string): Promise<string[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true })
  return results.map((result) => result.address)
}

async function resolvePublicUrl(rawUrl: string, lookup: Lookup): Promise<ResolvedWebUrl> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('INVALID_WEB_URL')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('WEB_SCHEME_NOT_ALLOWED')
  }
  const hostname =
    url.hostname.startsWith('[') && url.hostname.endsWith(']')
      ? url.hostname.slice(1, -1)
      : url.hostname
  if (hostname.toLocaleLowerCase() === 'localhost') throw new Error('WEB_ADDRESS_NOT_ALLOWED')
  const literalKind = isIP(hostname)
  const addresses = literalKind ? [hostname] : await lookup(hostname)
  if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) {
    throw new Error('WEB_ADDRESS_NOT_ALLOWED')
  }
  return { url, addresses }
}

export async function validatePublicUrl(rawUrl: string, lookup: Lookup = defaultLookup): Promise<URL> {
  return (await resolvePublicUrl(rawUrl, lookup)).url
}

async function fetchPinned(
  resolved: ResolvedWebUrl,
  init: RequestInit,
  fetchImpl: typeof globalThis.fetch,
  pinDns: boolean
): Promise<{ response: Response; close: () => Promise<void> }> {
  if (init.signal?.aborted) throw new Error('WEB_REQUEST_CANCELLED')
  if (!pinDns) {
    return { response: await fetchImpl(resolved.url, init), close: async () => {} }
  }
  const address = resolved.addresses[0]
  const family = isIP(address)
  const dispatcher = new Agent({
    connect: {
      lookup: (_hostname, _options, callback) => callback(null, address, family)
    }
  })
  try {
    const response = (await undiciFetch(resolved.url, {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher
    })) as unknown as Response
    return { response, close: () => dispatcher.close() }
  } catch (error) {
    await dispatcher.close()
    throw error
  }
}

async function readBoundedBody(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > DOWNLOAD_LIMIT) throw new Error('WEB_RESPONSE_TOO_LARGE')
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > DOWNLOAD_LIMIT) {
      await reader.cancel()
      throw new Error('WEB_RESPONSE_TOO_LARGE')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

function responseText(contentType: string, body: Buffer): string {
  const allowed =
    contentType.startsWith('text/') ||
    contentType.includes('json') ||
    contentType.includes('xml') ||
    contentType.includes('html')
  if (!allowed) throw new Error('WEB_CONTENT_TYPE_NOT_ALLOWED')
  const decoded = body.toString('utf8')
  if (contentType.includes('html')) {
    return convert(decoded, {
      wordwrap: false,
      selectors: [
        { selector: 'script', format: 'skip' },
        { selector: 'style', format: 'skip' },
        { selector: 'noscript', format: 'skip' }
      ]
    }).slice(0, TEXT_LIMIT)
  }
  return decoded.slice(0, TEXT_LIMIT)
}

async function fetchPublicText(
  initialUrl: string,
  fetchImpl: typeof globalThis.fetch,
  lookup: Lookup,
  pinDns: boolean,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<string> {
  const controller = new AbortController()
  let timedOut = false
  const cancel = (): void => controller.abort()
  externalSignal?.addEventListener('abort', cancel, { once: true })
  if (externalSignal?.aborted) cancel()
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    let resolved = await resolvePublicUrl(initialUrl, lookup)
    for (let redirects = 0; redirects <= REDIRECT_LIMIT; redirects += 1) {
      const step = await fetchPinned(
        resolved,
        {
          redirect: 'manual',
          signal: controller.signal,
          headers: { Accept: 'text/html,text/plain,application/json,application/xml;q=0.9' }
        },
        fetchImpl,
        pinDns
      )
      try {
        const response = step.response
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location')
          if (!location) throw new Error('WEB_REDIRECT_WITHOUT_LOCATION')
          if (redirects === REDIRECT_LIMIT) throw new Error('WEB_TOO_MANY_REDIRECTS')
          resolved = await resolvePublicUrl(new URL(location, resolved.url).toString(), lookup)
          continue
        }
        if (!response.ok) throw new Error(`WEB_HTTP_${response.status}`)
        const contentType = response.headers.get('content-type')?.toLocaleLowerCase() ?? ''
        return responseText(contentType, await readBoundedBody(response))
      } finally {
        await step.close()
      }
    }
    throw new Error('WEB_TOO_MANY_REDIRECTS')
  } catch (error) {
    if (controller.signal.aborted) {
      if (externalSignal?.aborted) throw new Error('WEB_REQUEST_CANCELLED')
      if (timedOut) throw new Error('FETCH_TIMEOUT')
    }
    throw error
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', cancel)
  }
}

export function createWebTools(options: WebToolOptions = {}): {
  prepare(name: string, args: Record<string, unknown>): Promise<PreparedTool>
} {
  const fetchImpl = options.fetch ?? (undiciFetch as unknown as typeof globalThis.fetch)
  const lookup = options.lookup ?? defaultLookup
  const pinDns = !options.fetch
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  return {
    async prepare(name, raw): Promise<PreparedTool> {
      if (name === 'fetch_url') {
        const url = String(raw.url ?? '')
        await validatePublicUrl(url, lookup)
        return {
          name,
          risk: 'read',
          summary: `Fetch ${url}`,
          approvalScope: url,
          execute: async (signal) => ({
            output: await fetchPublicText(url, fetchImpl, lookup, pinDns, requestTimeoutMs, signal)
          })
        }
      }

      if (name === 'web_search') {
        const query = String(raw.query ?? '').trim()
        if (!query) throw new Error('EMPTY_SEARCH_QUERY')
        return {
          name,
          risk: 'read',
          summary: `Search the web for ${query}`,
          approvalScope: query,
          execute: async (
            externalSignal,
            executionOptions?: ToolExecutionOptions
          ): Promise<WebToolResult> => {
            if (!options.tavilyKey) {
              return {
                output: 'Tavily API key is not configured.',
                errorCode: 'MISSING_PROVIDER_KEY'
              }
            }
            const resolved = await resolvePublicUrl('https://api.tavily.com/search', lookup)
            const controller = new AbortController()
            let timedOut = false
            const cancel = (): void => controller.abort()
            externalSignal?.addEventListener('abort', cancel, { once: true })
            if (externalSignal?.aborted) cancel()
            const timer = setTimeout(() => {
              timedOut = true
              controller.abort()
            }, requestTimeoutMs)
            try {
              const maxAttempts = executionOptions?.allowRetry === false ? 1 : 3
              for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
                try {
                  const current = attempt === 0 ? resolved : await resolvePublicUrl('https://api.tavily.com/search', lookup)
                  const step = await fetchPinned(
                    current,
                    {
                      method: 'POST',
                      redirect: 'error',
                      signal: controller.signal,
                      headers: {
                        Authorization: `Bearer ${options.tavilyKey}`,
                        'Content-Type': 'application/json'
                      },
                      body: JSON.stringify({ query, search_depth: 'basic', max_results: 5 })
                    },
                    fetchImpl,
                    pinDns
                  )
                  let delay: number | null = null
                  try {
                    const response = step.response
                    const retryable = response.status === 429 || response.status >= 500
                    if (!response.ok && retryable && attempt < maxAttempts - 1) {
                      delay = retryDelay(response.headers.get('retry-after'), attempt)
                    } else if (!response.ok) {
                      throw new Error(`TAVILY_HTTP_${response.status}`)
                    } else {
                      const payload = (await response.json()) as {
                        results?: Array<{ title?: string; url?: string; content?: string; score?: number }>
                      }
                      const results = (payload.results ?? []).slice(0, 5).map((result) => ({
                        title: result.title ?? '',
                        url: result.url ?? '',
                        content: result.content ?? '',
                        score: result.score ?? 0
                      }))
                      return { output: JSON.stringify(results) }
                    }
                  } finally {
                    await step.close()
                  }
                  if (delay !== null) {
                    await sleep(delay)
                    if (controller.signal.aborted) throw new Error('WEB_REQUEST_CANCELLED')
                    continue
                  }
                } catch (error) {
                  if (controller.signal.aborted) throw error
                  const message = error instanceof Error ? error.message : ''
                  if (message.startsWith('TAVILY_HTTP_') || attempt >= maxAttempts - 1) throw error
                  await sleep(retryDelay(null, attempt))
                }
              }
              throw new Error('TAVILY_RETRY_EXHAUSTED')
            } catch (error) {
              if (controller.signal.aborted) {
                throw new Error(timedOut && !externalSignal?.aborted ? 'WEB_SEARCH_TIMEOUT' : 'WEB_REQUEST_CANCELLED')
              }
              throw error
            } finally {
              clearTimeout(timer)
              externalSignal?.removeEventListener('abort', cancel)
            }
          }
        }
      }

      throw new Error('UNKNOWN_TOOL')
    }
  }
}
