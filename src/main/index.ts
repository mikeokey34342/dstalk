import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron'
import { join } from 'path'
import { registerIpc } from './ipc'
import { isPermissionAllowed, parseExternalUrl } from './security'
import { CoreClient } from './core-client'

let core: CoreClient | null = null

if (process.env.DSTALK_USER_DATA_DIR) {
  app.setPath('userData', process.env.DSTALK_USER_DATA_DIR)
}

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

app.whenReady().then(async () => {
  core = new CoreClient(join(__dirname, 'core.js'), app.getPath('userData'))
  try {
    await core.start()
  } catch (error) {
    console.error('Dstalk Core startup failed:', error)
    dialog.showErrorBox(
      'Dstalk recovery error',
      `Core could not open the local database. Your original database and migration backup were preserved.\n\n${error instanceof Error ? error.message : 'CORE_START_FAILED'}`
    )
    app.exit(1)
    return
  }

  if (process.argv.includes('--dstalk-smoke-test')) {
    try {
      await core.request('conversations.list')
      await core.stop()
      app.exit(0)
    } catch {
      await core.stop()
      app.exit(1)
    }
    return
  }
  registerIpc(core)

  // 隐藏 Electron 默认菜单栏（File/Edit/View… 英文且与顶栏冗余）
  Menu.setApplicationMenu(null)

  // 渲染页面不需要网页权限：默认全部拒绝，新增权限不会意外放行。
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(isPermissionAllowed(permission))
  )
  session.defaultSession.setPermissionCheckHandler(
    (_wc, permission) => isPermissionAllowed(permission)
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

// 退出时终止独立 Core；SQLite 自身负责事务与 WAL 持久化。
app.on('before-quit', () => {
  void core?.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
