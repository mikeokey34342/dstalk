import { describe, expect, it, vi } from 'vitest'
import { createWebTools, validatePublicUrl } from '../../src/core/tools/web-tools'

describe('web tools security', () => {
  it.each([
    ['http://localhost/a', ['127.0.0.1']],
    ['http://example.test/a', ['10.0.0.8']],
    ['http://example.test/a', ['169.254.10.2']],
    ['http://example.test/a', ['::1']],
    ['http://example.test/a', ['fc00::1']]
    ,['http://example.test/a', ['::ffff:7f00:1']]
    ,['http://example.test/a', ['::ffff:a00:1']]
    ,['http://example.test/a', ['::ffff:a9fe:a9fe']]
  ])('rejects private destination %s -> %s', async (url, addresses) => {
    await expect(validatePublicUrl(url, async () => addresses)).rejects.toThrow(
      'WEB_ADDRESS_NOT_ALLOWED'
    )
  })

  it('recognizes bracketed IPv6 literals before DNS resolution', async () => {
    const lookup = vi.fn(async () => ['93.184.216.34'])

    await expect(validatePublicUrl('http://[::1]/', lookup)).rejects.toThrow(
      'WEB_ADDRESS_NOT_ALLOWED'
    )
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each([
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:a00:1]/',
    'http://[::ffff:a9fe:a9fe]/'
  ])('rejects a hexadecimal IPv4-mapped IPv6 literal: %s', async (url) => {
    const lookup = vi.fn(async () => ['93.184.216.34'])
    await expect(validatePublicUrl(url, lookup)).rejects.toThrow('WEB_ADDRESS_NOT_ALLOWED')
    expect(lookup).not.toHaveBeenCalled()
  })

  it('validates every redirect target before fetching it', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } })
      )
    const tools = createWebTools({
      fetch,
      lookup: async (hostname) => (hostname === 'public.test' ? ['93.184.216.34'] : ['127.0.0.1'])
    })
    const prepared = await tools.prepare('fetch_url', { url: 'https://public.test/start' })

    await expect(prepared.execute()).rejects.toThrow('WEB_ADDRESS_NOT_ALLOWED')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('revalidates DNS immediately before a fetch', async () => {
    const lookup = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['93.184.216.34'])
      .mockResolvedValueOnce(['127.0.0.1'])
    const fetch = vi.fn<typeof globalThis.fetch>()
    const tools = createWebTools({ fetch, lookup })
    const prepared = await tools.prepare('fetch_url', { url: 'https://public.test/page' })

    await expect(prepared.execute()).rejects.toThrow('WEB_ADDRESS_NOT_ALLOWED')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('returns a structured missing-key result for Tavily search', async () => {
    const tools = createWebTools({
      fetch: vi.fn<typeof globalThis.fetch>(),
      lookup: async () => ['93.184.216.34']
    })
    const prepared = await tools.prepare('web_search', { query: 'Dstalk' })

    await expect(prepared.execute()).resolves.toEqual({
      output: 'Tavily API key is not configured.',
      errorCode: 'MISSING_PROVIDER_KEY'
    })
  })

  it('retries Tavily 429 responses and respects Retry-After', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('busy', { status: 429, headers: { 'retry-after': '2' } }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ title: 'ok', url: 'https://example.com' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      )
    const sleep = vi.fn(async () => {})
    const tools = createWebTools({
      tavilyKey: 'secret',
      fetch,
      sleep,
      lookup: async () => ['93.184.216.34']
    })
    const prepared = await tools.prepare('web_search', { query: 'Dstalk' })

    await expect(prepared.execute()).resolves.toMatchObject({ output: expect.stringContaining('ok') })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(2_000)
  })

  it('does not retry Tavily after the run has executed a side effect', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response('busy', { status: 503 }))
    const tools = createWebTools({
      tavilyKey: 'secret',
      fetch,
      sleep: vi.fn(async () => {}),
      lookup: async () => ['93.184.216.34']
    })
    const prepared = await tools.prepare('web_search', { query: 'Dstalk' })

    await expect(prepared.execute(undefined, { allowRetry: false })).rejects.toThrow(
      'TAVILY_HTTP_503'
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('extracts bounded text from a public HTML response', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response('<html><body><h1>Title</h1><script>ignore()</script><p>Body</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })
    )
    const tools = createWebTools({ fetch, lookup: async () => ['93.184.216.34'] })
    const prepared = await tools.prepare('fetch_url', { url: 'https://public.test/page' })
    const result = await prepared.execute()

    expect(result.output).toMatch(/title/i)
    expect(result.output).toContain('Body')
    expect(result.output).not.toContain('ignore()')
  })

  it('rejects oversized and non-text responses', async () => {
    const lookup = async () => ['93.184.216.34']
    const oversized = createWebTools({
      lookup,
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        new Response('too large', {
          status: 200,
          headers: { 'content-type': 'text/plain', 'content-length': String(2 * 1024 * 1024 + 1) }
        })
      )
    })
    const binary = createWebTools({
      lookup,
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' }
        })
      )
    })

    await expect(
      (await oversized.prepare('fetch_url', { url: 'https://public.test/large' })).execute()
    ).rejects.toThrow('WEB_RESPONSE_TOO_LARGE')
    await expect(
      (await binary.prepare('fetch_url', { url: 'https://public.test/file' })).execute()
    ).rejects.toThrow('WEB_CONTENT_TYPE_NOT_ALLOWED')
  })

  it('aborts an in-flight fetch when its Agent run is cancelled', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true }
        )
      })
    })
    const tools = createWebTools({ fetch, lookup: async () => ['93.184.216.34'] })
    const prepared = await tools.prepare('fetch_url', { url: 'https://public.test/slow' })
    const controller = new AbortController()
    const execution = prepared.execute(controller.signal)
    controller.abort()

    await expect(execution).rejects.toThrow()
  })

  it('returns a structured timeout for a stalled fetch', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true }
        )
      })
    })
    const tools = createWebTools({
      fetch,
      requestTimeoutMs: 10,
      lookup: async () => ['93.184.216.34']
    })
    const prepared = await tools.prepare('fetch_url', { url: 'https://public.test/slow' })

    await expect(prepared.execute()).rejects.toThrow('FETCH_TIMEOUT')
  })
})
