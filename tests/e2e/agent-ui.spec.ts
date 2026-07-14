import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { resolve } from 'path'

async function launch(preset?: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [resolve('tests/e2e/renderer-harness.cjs')],
    env: {
      ...process.env,
      ...(preset ? { DSTALK_E2E_PRESET: preset } : {})
    }
  })
}

test('completes a mocked ordinary chat in the real Electron renderer', async () => {
  const application = await launch()
  try {
    const window = await application.firstWindow()
    const input = window.locator('textarea')
    await input.fill('hello chat')
    await input.press('Enter')
    await expect(window.getByText('Mock chat reply')).toBeVisible()
  } finally {
    await application.close()
  }
})

test('chooses a workspace, previews a diff, and approves the file write', async () => {
  const application = await launch()
  try {
    const window = await application.firstWindow()
    await window.getByRole('button', { name: 'Agent' }).click()
    const input = window.locator('textarea')
    await input.fill('edit file')
    await input.press('Enter')

    await expect(window.getByText(/C:\\e2e-workspace/)).toBeVisible()
    await expect(window.getByText('+after')).toBeVisible()
    await window.getByRole('button', { name: /允许一次|Allow once/ }).click()
    await window.locator('details.tool-card', { hasText: 'apply_patch' }).locator('summary').click()
    await expect(window.getByText('updated note.txt')).toBeVisible()
  } finally {
    await application.close()
  }
})

test('returns denial to the Agent and lets the user stop a running task', async () => {
  const application = await launch()
  try {
    const window = await application.firstWindow()
    await window.getByRole('button', { name: 'Agent' }).click()
    const input = window.locator('textarea')
    await input.fill('deny edit')
    await input.press('Enter')
    await window.getByRole('button', { name: /拒绝|Deny/ }).click()
    await expect(window.getByText(/操作已被用户拒绝|denied/i)).toBeVisible()

    await input.fill('long task')
    await input.press('Enter')
    await window.getByRole('button', { name: /停止|Stop/ }).click()
    await expect(window.getByText(/已取消|Cancelled/)).toBeVisible()
  } finally {
    await application.close()
  }
})

test('hydrates an interrupted Agent and resumes it manually', async () => {
  const application = await launch('interrupted')
  try {
    const window = await application.firstWindow()
    await expect(window.locator('.run-status.interrupted')).toBeVisible()
    await window.getByRole('button', { name: /继续|Continue/ }).click()
    await expect(window.getByText('Recovered safely')).toBeVisible()
  } finally {
    await application.close()
  }
})
