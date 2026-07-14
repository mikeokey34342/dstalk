/* eslint-disable @typescript-eslint/no-require-imports -- Electron test harness is loaded as CommonJS. */
const { app, BrowserWindow } = require('electron')
const { join } = require('path')

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1000,
    height: 720,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'renderer-mock-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  await window.loadFile(join(__dirname, '..', '..', 'out', 'renderer', 'index.html'))
  window.show()
})

app.on('window-all-closed', () => app.quit())
