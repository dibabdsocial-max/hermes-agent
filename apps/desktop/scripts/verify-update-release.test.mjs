import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

import { blake2b } from '@noble/hashes/blake2.js'
import { afterEach, describe, test } from 'vitest'

import { readPackagedPublisherNames, verifyUpdateRelease, verifyWindowsBuildBinding } from './verify-update-release.mjs'

const tempDirs = []

function makeFixture() {
  const releaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-update-release-'))
  tempDirs.push(releaseDir)

  const version = '1.2.3'
  const installerName = `Hermes-Setup-${version}.exe`
  const installer = Buffer.from('signed-installer-fixture')
  const sha512 = crypto.createHash('sha512').update(installer).digest('base64')

  fs.writeFileSync(path.join(releaseDir, installerName), installer)
  fs.writeFileSync(
    path.join(releaseDir, `${installerName}.blockmap`),
    zlib.gzipSync(
      Buffer.from(
        JSON.stringify({
          files: [
            {
              checksums: [Buffer.from(blake2b(installer, { dkLen: 18 })).toString('base64')],
              name: 'file',
              offset: 0,
              sizes: [installer.length]
            }
          ],
          version: '2'
        })
      )
    )
  )
  fs.writeFileSync(
    path.join(releaseDir, 'latest.yml'),
    [
      `version: ${version}`,
      'files:',
      `  - url: ${installerName}`,
      `    sha512: ${sha512}`,
      `    size: ${installer.length}`,
      `path: ${installerName}`,
      `sha512: ${sha512}`,
      "releaseDate: '2026-07-28T00:00:00.000Z'",
      ''
    ].join('\n')
  )

  return { installerName, releaseDir, version }
}

function makeBuildBindingFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-update-binding-'))
  tempDirs.push(root)

  const installerPath = path.join(root, 'Hermes-1.2.3-win-x64.exe')
  const packagedExecutable = path.join(root, 'win-unpacked', 'Hermes.exe')
  const payloadExecutable = path.join(root, 'payload', 'Hermes.exe')

  fs.mkdirSync(path.dirname(packagedExecutable), { recursive: true })
  fs.mkdirSync(path.dirname(payloadExecutable), { recursive: true })
  fs.writeFileSync(installerPath, 'nsis-installer')
  fs.writeFileSync(packagedExecutable, 'same-packaged-executable')
  fs.writeFileSync(payloadExecutable, 'same-packaged-executable')

  return { installerPath, packagedExecutable, payloadExecutable }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { force: true, recursive: true })
  }
})

describe('update release verification', () => {
  test('accepts a synchronized installer, blockmap, and latest.yml', async () => {
    const fixture = makeFixture()
    const result = await verifyUpdateRelease({
      expectedVersion: fixture.version,
      releaseDir: fixture.releaseDir
    })

    assert.equal(result.version, fixture.version)
    assert.equal(result.installer, fixture.installerName)
    assert.equal(result.signature, 'not-required')
  })

  test('rejects metadata version drift', async () => {
    const fixture = makeFixture()

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: '1.2.4', releaseDir: fixture.releaseDir }),
      /latest\.yml version 1\.2\.3 does not match expected 1\.2\.4/
    )
  })

  test('rejects installer hash mismatches', async () => {
    const fixture = makeFixture()
    fs.appendFileSync(path.join(fixture.releaseDir, fixture.installerName), 'tampered')

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: fixture.version, releaseDir: fixture.releaseDir }),
      /installer size mismatch|installer SHA-512 mismatch/
    )
  })

  test('requires the matching differential blockmap', async () => {
    const fixture = makeFixture()
    fs.rmSync(path.join(fixture.releaseDir, `${fixture.installerName}.blockmap`))

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: fixture.version, releaseDir: fixture.releaseDir }),
      /missing blockmap/
    )
  })

  test('rejects a malformed differential blockmap', async () => {
    const fixture = makeFixture()
    fs.writeFileSync(path.join(fixture.releaseDir, `${fixture.installerName}.blockmap`), 'not-a-gzip-blockmap')

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: fixture.version, releaseDir: fixture.releaseDir }),
      /blockmap.*(?:parse|gzip|invalid)/i
    )
  })

  test('rejects a blockmap whose chunks do not cover the installer bytes', async () => {
    const fixture = makeFixture()
    const installer = fs.readFileSync(path.join(fixture.releaseDir, fixture.installerName))
    fs.writeFileSync(
      path.join(fixture.releaseDir, `${fixture.installerName}.blockmap`),
      zlib.gzipSync(
        Buffer.from(
          JSON.stringify({
            files: [
              {
                checksums: [Buffer.from(blake2b(installer.subarray(0, 1), { dkLen: 18 })).toString('base64')],
                name: 'file',
                offset: 0,
                sizes: [1]
              }
            ],
            version: '2'
          })
        )
      )
    )

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: fixture.version, releaseDir: fixture.releaseDir }),
      /blockmap chunk sizes.*installer/i
    )
  })

  test('rejects a blockmap checksum that does not match the installer bytes', async () => {
    const fixture = makeFixture()
    const installerSize = fs.statSync(path.join(fixture.releaseDir, fixture.installerName)).size
    fs.writeFileSync(
      path.join(fixture.releaseDir, `${fixture.installerName}.blockmap`),
      zlib.gzipSync(
        Buffer.from(
          JSON.stringify({
            files: [
              {
                checksums: [Buffer.alloc(18, 0).toString('base64')],
                name: 'file',
                offset: 0,
                sizes: [installerSize]
              }
            ],
            version: '2'
          })
        )
      )
    )

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: fixture.version, releaseDir: fixture.releaseDir }),
      /blockmap chunk 0 checksum does not match installer bytes/i
    )
  })

  test('requires the requested packaged executable', async () => {
    const fixture = makeFixture()
    const packagedExecutable = path.join(fixture.releaseDir, 'win-unpacked', 'Hermes.exe')

    await assert.rejects(
      verifyUpdateRelease({
        expectedVersion: fixture.version,
        packagedExecutable,
        releaseDir: fixture.releaseDir
      }),
      /missing packaged executable/
    )
  })

  test('requires both packaged trust artifacts in production signature mode', async () => {
    const fixture = makeFixture()

    await assert.rejects(
      verifyUpdateRelease({
        expectedVersion: fixture.version,
        releaseDir: fixture.releaseDir,
        requireSignature: true
      }),
      /--require-signature requires a packaged executable/
    )

    const packagedExecutable = path.join(fixture.releaseDir, 'Hermes.exe')
    fs.writeFileSync(packagedExecutable, 'packaged-executable-fixture')

    await assert.rejects(
      verifyUpdateRelease({
        expectedVersion: fixture.version,
        packagedExecutable,
        releaseDir: fixture.releaseDir,
        requireSignature: true
      }),
      /--require-signature requires a packaged updater configuration/
    )
  })

  test('reads runtime publisher identities from packaged app-update.yml', () => {
    const fixture = makeFixture()
    const updateConfig = path.join(fixture.releaseDir, 'app-update.yml')
    fs.writeFileSync(
      updateConfig,
      ['provider: github', 'publisherName:', "  - 'CN=Nous Research, O=Nous Research'", '  - Nous Research', ''].join(
        '\n'
      )
    )

    assert.deepEqual(readPackagedPublisherNames(updateConfig), ['CN=Nous Research, O=Nous Research', 'Nous Research'])
  })

  test('rejects packaged updater configuration that disables runtime signature verification', () => {
    const fixture = makeFixture()
    const updateConfig = path.join(fixture.releaseDir, 'app-update.yml')
    fs.writeFileSync(updateConfig, ['provider: github', 'owner: NousResearch', 'repo: hermes-agent', ''].join('\n'))

    assert.throws(() => readPackagedPublisherNames(updateConfig), /does not contain a non-empty publisherName/)
  })

  test('rejects metadata paths that escape the release directory', async () => {
    const fixture = makeFixture()
    const latestPath = path.join(fixture.releaseDir, 'latest.yml')
    fs.writeFileSync(latestPath, fs.readFileSync(latestPath, 'utf8').replaceAll(fixture.installerName, '../evil.exe'))

    await assert.rejects(
      verifyUpdateRelease({ expectedVersion: fixture.version, releaseDir: fixture.releaseDir }),
      /must be a plain filename/
    )
  })

  test('binds installer and packaged executable versions to one extracted NSIS payload', async () => {
    const fixture = makeBuildBindingFixture()
    const inspected = []
    const result = await verifyWindowsBuildBinding({
      expectedVersion: '1.2.3',
      extractInstallerExecutable: async () => ({
        cleanup() {},
        executablePath: fixture.payloadExecutable
      }),
      inspectWindowsVersion: filePath => {
        inspected.push(filePath)

        return { fileVersion: '1.2.3', productVersion: '1.2.3' }
      },
      installerPath: fixture.installerPath,
      packagedExecutable: fixture.packagedExecutable
    })

    assert.deepEqual(inspected, [fixture.installerPath, fixture.packagedExecutable])
    assert.equal(result.payloadMatchesPackagedExecutable, true)
    assert.equal(result.productVersion, '1.2.3')
  })

  test('rejects release artifacts whose Windows version resources drift', async () => {
    const fixture = makeBuildBindingFixture()

    await assert.rejects(
      verifyWindowsBuildBinding({
        expectedVersion: '1.2.3',
        extractInstallerExecutable: async () => ({
          cleanup() {},
          executablePath: fixture.payloadExecutable
        }),
        inspectWindowsVersion: filePath =>
          filePath === fixture.installerPath
            ? { fileVersion: '1.2.2', productVersion: '1.2.2' }
            : { fileVersion: '1.2.3', productVersion: '1.2.3' },
        installerPath: fixture.installerPath,
        packagedExecutable: fixture.packagedExecutable
      }),
      /installer ProductVersion 1\.2\.2 does not match expected 1\.2\.3/
    )
  })

  test('rejects a separately packaged executable from a different installer build', async () => {
    const fixture = makeBuildBindingFixture()
    fs.writeFileSync(fixture.payloadExecutable, 'different-installer-payload')

    await assert.rejects(
      verifyWindowsBuildBinding({
        expectedVersion: '1.2.3',
        extractInstallerExecutable: async () => ({
          cleanup() {},
          executablePath: fixture.payloadExecutable
        }),
        inspectWindowsVersion: () => ({ fileVersion: '1.2.3', productVersion: '1.2.3' }),
        installerPath: fixture.installerPath,
        packagedExecutable: fixture.packagedExecutable
      }),
      /installer payload executable does not match the packaged executable/
    )
  })
})
