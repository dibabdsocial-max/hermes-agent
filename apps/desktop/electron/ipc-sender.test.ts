import fs from 'node:fs'

import { describe, expect, it } from 'vitest'

import { isPrimaryWindowIpcSender } from './ipc-sender'

describe('isPrimaryWindowIpcSender', () => {
  it('accepts only the live primary application renderer', () => {
    const primarySender = { id: 1 }
    const auxiliarySender = { id: 2 }

    const primaryWindow = {
      isDestroyed: () => false,
      webContents: primarySender
    }

    expect(isPrimaryWindowIpcSender(primarySender, primaryWindow)).toBe(true)
    expect(isPrimaryWindowIpcSender(auxiliarySender, primaryWindow)).toBe(false)
    expect(isPrimaryWindowIpcSender(primarySender, null)).toBe(false)
  })

  it('rejects a sender associated with a destroyed primary window', () => {
    const primarySender = { id: 1 }

    expect(
      isPrimaryWindowIpcSender(primarySender, {
        isDestroyed: () => true,
        webContents: primarySender
      })
    ).toBe(false)
  })

  it('guards managed update health confirmation with the primary-window check', () => {
    const mainSource = fs.readFileSync(new URL('./main.ts', import.meta.url), 'utf8')

    expect(mainSource).toContain("ipcMain.handle('hermes:updates:health:confirm', async event =>")
    expect(mainSource).toContain('if (!isPrimaryWindowIpcSender(event.sender, mainWindow))')
  })
})
