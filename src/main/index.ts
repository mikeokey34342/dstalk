import { app, BrowserWindow, Menu, session, shell } from 'electron'
import { join } from 'path'
import { registerIpc } from './ipc'
import { initDb, flush } from './db'
import { parseExternalUrl } from './security'

// 主窗口安全壳（file:// + 严格 CSP + 拒绝导航 + 权限拒绝 + sandbox）。
function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 640,
    minHeight: 520,
    backgroundColor: '#1a1a1a',
    title: 'Dstalk',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false
    }
  })

  // 开发态加载 vite dev server；生产态加载打包后的 index.html
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  win.once('ready-to-show', () => win.show())

  // 禁止任何主窗口内导航（SPA 无需导航）；远程/本地文件均不能进入主窗口
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-redirect', (e) => e.preventDefault())

  // 新窗口一律拒绝；合法 http(s) 外链交系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = parseExternalUrl(url)
    if (safe) void shell.openExternal(safe)
    return { action: 'deny' }
  })

  return win
}

// 默认拒绝敏感权限；其余按需
const SENSITIVE_PERMISSIONS = new Set([
  'camera',
  'microphone',
  'geolocation',
  'notifications',
  'media',
  'midi',
  'midiSysex',
  'pointerLock',
  'fullscreen',
  'display-capture'
])

app.whenReady().then(async () => {
  registerIpc()
  await initDb()

  // 隐藏 Electron 默认菜单栏（File/Edit/View… 英文且与顶栏冗余）
  Menu.setApplicationMenu(null)

  // 权限：敏感类全部拒绝
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(!SENSITIVE_PERMISSIONS.has(permission))
  )
  session.defaultSession.setPermissionCheckHandler(
    (_wc, permission) => !SENSITIVE_PERMISSIONS.has(permission)
  )

  // 生产环境严格 CSP：渲染进程不直连网络，所有 API 调用经 IPC 走主进程
  if (!process.env['ELECTRON_RENDERER_URL']) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:"
          ]
        }
      })
    })
  }

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// 退出前强制把内存库落盘
app.on('before-quit', () => flush())

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
