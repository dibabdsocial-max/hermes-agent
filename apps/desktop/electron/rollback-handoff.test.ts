import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const mainSource = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8')

describe('managed rollback handoff', () => {
  it('verifies the exact launch copy against the packaged publisher before execution', () => {
    const prepareIndex = mainSource.indexOf('await managedUpdateHealth.prepareRollbackInstaller(decision)')

    const publisherIndex = mainSource.indexOf(
      'await managedUpdater.verifyPublisher(prepared.launchPath, MANAGED_UPDATE_PUBLISHERS)',
      prepareIndex
    )

    const spawnIndex = mainSource.indexOf('spawn(prepared.launchPath', prepareIndex)

    expect(prepareIndex).toBeGreaterThan(-1)
    expect(publisherIndex).toBeGreaterThan(prepareIndex)
    expect(spawnIndex).toBeGreaterThan(publisherIndex)
  })

  it('uses electron-updater compatible silent NSIS arguments', () => {
    expect(mainSource).toMatch(
      /spawn\(prepared\.launchPath, \['--updated', '\/S', '--force-run'\], \{[\s\S]*?detached: true,[\s\S]*?stdio: 'ignore'/
    )
    expect(mainSource).not.toContain('/KEEP_APP_DATA')
    expect(mainSource).not.toContain('/KEEP_SHORTCUTS')
    expect(mainSource).not.toContain('/KEEP_FILE_ASSOCIATIONS')
  })
})
