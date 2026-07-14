import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// 测试用 electron 桩：app.getPath 指向临时目录；safeStorage 用简单可逆变换代替加密。
export const testUserData = mkdtempSync(join(tmpdir(), 'dstalk-test-'))

export const app = {
  getPath: (_name?: string): string => testUserData,
  whenReady: (): Promise<void> => Promise.resolve(),
  on: (): void => {},
  quit: (): void => {}
}

export const safeStorage = {
  isEncryptionAvailable: (): boolean => true,
  encryptString: (s: string): Buffer => Buffer.from(s, 'utf-8'),
  decryptString: (b: Buffer): string => b.toString('utf-8')
}

export const ipcMain = { handle: (): void => {} }
export const session = {
  defaultSession: {
    setPermissionRequestHandler: (): void => {},
    setPermissionCheckHandler: (): void => {}
  }
}
export const shell = { openExternal: async (_url: string): Promise<void> => {} }
export class BrowserWindow {}
