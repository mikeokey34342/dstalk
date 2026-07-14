import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

test('starts Core and exposes Chat / Agent mode controls', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dstalk-e2e-'))
  const application = await electron.launch({
    args: ['.'],
    env: { ...process.env, DSTALK_USER_DATA_DIR: userData }
  })
  const electronProcess = application.process()
  const diagnostics: string[] = []
  electronProcess.stdout?.on('data', (chunk: Buffer | string) => {
    diagnostics.push(chunk.toString())
  })
  electronProcess.stderr?.on('data', (chunk: Buffer | string) => {
    diagnostics.push(chunk.toString())
  })
  try {
    const window = await application.firstWindow()
    await expect(window).toHaveTitle('Dstalk')
    await expect(window.getByRole('button', { name: 'Agent' })).toBeVisible()
    await window.getByRole('button', { name: 'Agent' }).click()
    await expect(window.getByRole('button', { name: /选择工作区|Choose workspace/ })).toBeVisible()
  } catch (error) {
    console.error(`Electron startup diagnostics:\n${diagnostics.join('').slice(-8_000)}`)
    throw error
  } finally {
    if (electronProcess.exitCode === null) await application.close()
    rmSync(userData, { recursive: true, force: true })
  }
})
