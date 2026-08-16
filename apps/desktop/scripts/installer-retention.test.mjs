import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { describe, test } from 'vitest'

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'electron', 'installer-retention.nsh'), 'utf8')

describe('NSIS retained-installer transaction', () => {
  test('uses same-directory temporary and backup paths for atomic promotion', () => {
    assert.match(source, /installers\\\$\{VERSION\}\.exe/)
    assert.match(source, /installers\\\$\{VERSION\}\.tmp/)
    assert.match(source, /installers\\\$\{VERSION\}\.bak/)
  })

  test('deletes stale temporary state and aborts promotion when the installer copy fails', () => {
    assert.match(
      source,
      /Delete "\$retainedInstallerTemp"[\s\S]*ClearErrors[\s\S]*CopyFiles \/SILENT "\$EXEPATH" "\$retainedInstallerTemp"[\s\S]*IfErrors retain_installer_cleanup_temp/
    )
  })

  test('backs up an existing retained installer before removing and replacing it', () => {
    assert.match(
      source,
      /IfFileExists "\$retainedInstaller" 0 retain_installer_promote[\s\S]*CopyFiles \/SILENT "\$retainedInstaller" "\$retainedInstallerBackup"[\s\S]*IfErrors retain_installer_cleanup_temp[\s\S]*Delete "\$retainedInstaller"[\s\S]*IfErrors retain_installer_cleanup_temp/
    )
    assert.match(
      source,
      /retain_installer_promote:[\s\S]*Rename "\$retainedInstallerTemp" "\$retainedInstaller"[\s\S]*IfErrors retain_installer_restore_backup/
    )
  })

  test('keeps the backup unless restoration succeeds', () => {
    assert.match(
      source,
      /retain_installer_restore_backup:[\s\S]*CopyFiles \/SILENT "\$retainedInstallerBackup" "\$retainedInstaller"[\s\S]*IfErrors retain_installer_done[\s\S]*Delete "\$retainedInstallerBackup"/
    )
  })
})
