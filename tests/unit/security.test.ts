import { describe, it, expect, afterEach } from 'vitest'
import { isPermissionAllowed, isTrustedRenderer, parseExternalUrl } from '../../src/main/security'

describe('isTrustedRenderer', () => {
  const orig = process.env['ELECTRON_RENDERER_URL']
  afterEach(() => {
    if (orig === undefined) delete process.env['ELECTRON_RENDERER_URL']
    else process.env['ELECTRON_RENDERER_URL'] = orig
  })

  it('生产态接受 file://', () => {
    delete process.env['ELECTRON_RENDERER_URL']
    expect(isTrustedRenderer('file:///E:/dstalk/out/renderer/index.html')).toBe(true)
  })

  it('生产态拒绝远程 https', () => {
    delete process.env['ELECTRON_RENDERER_URL']
    expect(isTrustedRenderer('https://evil.example.com')).toBe(false)
  })

  it('开发态只接受精确 dev origin', () => {
    process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173'
    expect(isTrustedRenderer('http://localhost:5173/index.html')).toBe(true)
    expect(isTrustedRenderer('http://localhost:5174/index.html')).toBe(false)
    expect(isTrustedRenderer('https://localhost:5173')).toBe(false)
  })

  it('拒绝空/未定义', () => {
    expect(isTrustedRenderer(undefined)).toBe(false)
    expect(isTrustedRenderer('')).toBe(false)
    expect(isTrustedRenderer(null)).toBe(false)
  })
})

describe('parseExternalUrl', () => {
  it('放行 http/https', () => {
    expect(parseExternalUrl('https://example.com')).toBe('https://example.com/')
    expect(parseExternalUrl('http://example.com')).toBe('http://example.com/')
  })

  it('拒绝 file/javascript/data/blob', () => {
    expect(parseExternalUrl('file:///etc/passwd')).toBeNull()
    expect(parseExternalUrl('javascript:alert(1)')).toBeNull()
    expect(parseExternalUrl('data:text/html,<script>')).toBeNull()
    expect(parseExternalUrl('blob:https://example.com/abc')).toBeNull()
  })

  it('拒绝非法 URL', () => {
    expect(parseExternalUrl('not a url at all')).toBeNull()
  })
})

describe('isPermissionAllowed', () => {
  it('默认拒绝所有网页权限', () => {
    expect(isPermissionAllowed('camera')).toBe(false)
    expect(isPermissionAllowed('clipboard-read')).toBe(false)
    expect(isPermissionAllowed('unknown-permission')).toBe(false)
  })
})
