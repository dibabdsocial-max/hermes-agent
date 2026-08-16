import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { describe, test } from 'vitest'

import { resolveRetentionPackageName } from './verify-installer-retention.mjs'

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
const releaseWorkflow = fs.readFileSync(
  path.join(repoRoot, '.github', 'workflows', 'desktop-windows-release.yml'),
  'utf8'
)

describe('installer retention safety boundary', () => {
  test('production CI derives the canonical package identity instead of trusting a caller label', () => {
    assert.equal(resolveRetentionPackageName({ productionCi: true }), 'hermes')
    assert.equal(resolveRetentionPackageName({ appPackageName: 'HERMES', productionCi: true }), 'hermes')
    assert.throws(
      () => resolveRetentionPackageName({ appPackageName: 'unrelated-package', productionCi: true }),
      /production retention mode is bound to package hermes/i
    )
  })

  test('isolated mode accepts a test package but rejects production case variants', () => {
    assert.equal(
      resolveRetentionPackageName({ appPackageName: 'hermes-update-e2e', productionCi: false }),
      'hermes-update-e2e'
    )
    assert.throws(
      () => resolveRetentionPackageName({ appPackageName: 'HeRmEs', productionCi: false }),
      /requires explicit production CI mode/
    )
  })

  test('the protected release workflow opts into production retention mode explicitly', () => {
    const retentionStep = releaseWorkflow.match(
      / {6}- name: Exercise signed NSIS installer retention[\s\S]*?(?=\n {6}- name:)/
    )?.[0]

    assert.ok(retentionStep, 'missing signed NSIS retention step')
    assert.match(retentionStep, /verify-installer-retention\.mjs[\s\S]*--production-ci/)
    assert.doesNotMatch(retentionStep, /--app-package-name/)
  })
})
