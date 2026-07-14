// 安全策略：可信渲染来源判定 + 外链协议白名单。
// 主进程在 IPC 与导航/打开外链处使用，绝不依赖前端检查。

/** 判定 IPC 调用来源是否可信。开发态只接受 dev server 精确 origin；生产态只接受 file://。 */
export function isTrustedRenderer(frameUrl: string | undefined | null): boolean {
  if (!frameUrl) return false
  // 每次调用读取当前值（便于测试与运行时切换）
  const devOrigin = process.env['ELECTRON_RENDERER_URL']
  if (devOrigin) {
    try {
      const u = new URL(frameUrl)
      const dev = new URL(devOrigin)
      return u.origin === dev.origin
    } catch {
      return false
    }
  }
  // 生产态：主页面由 file:// 加载本应用 index.html
  return frameUrl.startsWith('file://')
}

/** 外链白名单：只放行 http/https；拒绝 file/javascript/data/blob/自定义协议。 */
export function parseExternalUrl(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return parsed.href
  }
  return null
}

/** 渲染页面不需要任何 Electron 网页权限，统一默认拒绝。 */
export function isPermissionAllowed(_permission: string): boolean {
  return false
}
