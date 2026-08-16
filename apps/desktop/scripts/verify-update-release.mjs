import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

import { blake2b } from '@noble/hashes/blake2.js'

const require = createRequire(import.meta.url)
const {
  verifySignature: verifyRuntimeUpdateSignature
} = require('electron-updater/out/windowsExecutableCodeSignatureVerifier.js')
const { getPath7za } = require('app-builder-lib/out/toolsets/7zip.js')

function yamlScalar(value) {
  const trimmed = value.trim()

  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1)
  }

  return trimmed
}

function requiredMatch(text, pattern, label) {
  const match = text.match(pattern)

  if (!match) {
    throw new Error(`latest.yml is missing ${label}`)
  }

  return yamlScalar(match[1])
}

function parseLatestYml(text) {
  const version = requiredMatch(text, /^version:\s*(.+)$/mu, 'top-level version')
  const installerPath = requiredMatch(text, /^path:\s*(.+)$/mu, 'top-level path')
  const topLevelSha512 = requiredMatch(text, /^sha512:\s*(.+)$/mu, 'top-level sha512')
  const fileUrl = requiredMatch(text, /^\s{2}-\s+url:\s*(.+)$/mu, 'files[0].url')
  const fileSha512 = requiredMatch(text, /^\s{4}sha512:\s*(.+)$/mu, 'files[0].sha512')
  const sizeText = requiredMatch(text, /^\s{4}size:\s*(\d+)\s*$/mu, 'files[0].size')
  const size = Number(sizeText)

  if (!Number.isSafeInteger(size) || size < 1) {
    throw new Error(`latest.yml contains an invalid installer size: ${sizeText}`)
  }

  if (installerPath !== fileUrl) {
    throw new Error(`latest.yml path ${installerPath} does not match files[0].url ${fileUrl}`)
  }

  if (topLevelSha512 !== fileSha512) {
    throw new Error('latest.yml top-level SHA-512 does not match files[0].sha512')
  }

  return { installerPath, sha512: topLevelSha512, size, version }
}

export function readPackagedPublisherNames(configPath) {
  const resolvedConfigPath = path.resolve(configPath)

  if (!fs.existsSync(resolvedConfigPath)) {
    throw new Error(`missing packaged updater configuration: ${resolvedConfigPath}`)
  }

  const lines = fs.readFileSync(resolvedConfigPath, 'utf8').split(/\r?\n/u)
  const publisherLine = lines.findIndex(line => /^publisherName\s*:/u.test(line))

  if (publisherLine < 0) {
    throw new Error(`packaged updater configuration does not contain a non-empty publisherName: ${resolvedConfigPath}`)
  }

  const inlineValue = lines[publisherLine].replace(/^publisherName\s*:\s*/u, '').trim()
  const publisherNames = []

  if (inlineValue) {
    if (!['[]', "''", '""', 'null', '~'].includes(inlineValue)) {
      publisherNames.push(yamlScalar(inlineValue))
    }
  } else {
    for (const line of lines.slice(publisherLine + 1)) {
      if (!line.trim()) {
        continue
      }

      const listItem = line.match(/^\s+-\s+(.+)$/u)

      if (!listItem) {
        break
      }

      const publisherName = yamlScalar(listItem[1])

      if (publisherName) {
        publisherNames.push(publisherName)
      }
    }
  }

  if (publisherNames.length === 0) {
    throw new Error(`packaged updater configuration does not contain a non-empty publisherName: ${resolvedConfigPath}`)
  }

  return publisherNames
}

function sha512Base64(filePath) {
  const hash = crypto.createHash('sha512')
  hash.update(fs.readFileSync(filePath))

  return hash.digest('base64')
}

export function readAndValidateBlockmap(blockmapPath, installerPath) {
  const resolvedInstaller = path.resolve(installerPath)
  const installerSize = fs.statSync(resolvedInstaller).size
  let blockmap

  try {
    blockmap = JSON.parse(zlib.gunzipSync(fs.readFileSync(blockmapPath)).toString('utf8'))
  } catch (error) {
    throw new Error(`blockmap is invalid gzip or JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (!blockmap || typeof blockmap !== 'object' || blockmap.version !== '2') {
    throw new Error('blockmap is invalid: expected version 2')
  }
  if (!Array.isArray(blockmap.files) || blockmap.files.length !== 1) {
    throw new Error('blockmap is invalid: expected exactly one installer file')
  }

  const file = blockmap.files[0]

  if (!file || typeof file !== 'object' || file.name !== 'file' || file.offset !== 0) {
    throw new Error('blockmap is invalid: expected the installer file at offset 0')
  }
  if (!Array.isArray(file.checksums) || !Array.isArray(file.sizes) || file.sizes.length === 0) {
    throw new Error('blockmap is invalid: missing chunk checksums or sizes')
  }
  if (file.checksums.length !== file.sizes.length) {
    throw new Error('blockmap is invalid: chunk checksum and size counts differ')
  }

  let coveredBytes = 0
  const installerDescriptor = fs.openSync(resolvedInstaller, 'r')

  try {
    for (let index = 0; index < file.sizes.length; index += 1) {
      const chunkSize = file.sizes[index]
      const checksum = file.checksums[index]

      if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 32 * 1024) {
        throw new Error(`blockmap is invalid: chunk ${index} has an invalid size`)
      }
      if (
        typeof checksum !== 'string' ||
        Buffer.from(checksum, 'base64').length !== 18 ||
        Buffer.from(checksum, 'base64').toString('base64') !== checksum
      ) {
        throw new Error(`blockmap is invalid: chunk ${index} has an invalid checksum`)
      }

      const chunk = Buffer.allocUnsafe(chunkSize)
      let bytesRead = 0

      while (bytesRead < chunkSize) {
        const read = fs.readSync(installerDescriptor, chunk, bytesRead, chunkSize - bytesRead, coveredBytes + bytesRead)

        if (read === 0) {
          throw new Error(`blockmap chunk sizes exceed installer size at chunk ${index}`)
        }

        bytesRead += read
      }

      const actualChecksum = Buffer.from(blake2b(chunk, { dkLen: 18 }))
      const expectedChecksum = Buffer.from(checksum, 'base64')

      if (!crypto.timingSafeEqual(actualChecksum, expectedChecksum)) {
        throw new Error(`blockmap chunk ${index} checksum does not match installer bytes`)
      }

      coveredBytes += chunkSize
    }
  } finally {
    fs.closeSync(installerDescriptor)
  }

  if (!Number.isSafeInteger(coveredBytes) || coveredBytes !== installerSize) {
    throw new Error(`blockmap chunk sizes cover ${coveredBytes} bytes, not installer size ${installerSize}`)
  }

  return { chunkCount: file.sizes.length, coveredBytes, version: blockmap.version }
}

export function inspectWindowsVersion(filePath) {
  if (process.platform !== 'win32') {
    throw new Error('Windows executable version resources can only be verified on Windows')
  }

  const escapedPath = path.resolve(filePath).replaceAll("'", "''")
  const command = [
    `$versionInfo = (Get-Item -LiteralPath '${escapedPath}').VersionInfo`,
    '[pscustomobject]@{ ProductVersion = $versionInfo.ProductVersion; FileVersion = $versionInfo.FileVersion } | ConvertTo-Json -Compress'
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true
  })

  if (result.error) {
    throw new Error(`Windows version inspection could not start: ${result.error.message}`)
  }
  if (result.status !== 0) {
    throw new Error(`Windows version inspection failed: ${result.stderr.trim() || `exit ${result.status}`}`)
  }

  try {
    const parsed = JSON.parse(result.stdout.trim())

    return {
      fileVersion: typeof parsed.FileVersion === 'string' ? parsed.FileVersion.trim() : '',
      productVersion: typeof parsed.ProductVersion === 'string' ? parsed.ProductVersion.trim() : ''
    }
  } catch (error) {
    throw new Error(
      `Windows version inspection returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export async function extractNsisExecutable(installerPath, executableName) {
  if (!executableName || path.basename(executableName) !== executableName) {
    throw new Error(`invalid packaged executable name: ${JSON.stringify(executableName)}`)
  }

  const extractionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-nsis-build-binding-'))

  try {
    const sevenZip = await getPath7za()
    const result = spawnSync(
      sevenZip,
      ['x', '-bd', '-y', `-o${extractionRoot}`, path.resolve(installerPath), executableName],
      { encoding: 'utf8', windowsHide: true }
    )

    if (result.error) {
      throw new Error(`NSIS payload extraction could not start: ${result.error.message}`)
    }
    if (result.status !== 0) {
      throw new Error(
        `NSIS payload extraction failed: ${result.stderr.trim() || result.stdout.trim() || `exit ${result.status}`}`
      )
    }

    const executablePath = path.join(extractionRoot, executableName)

    if (!fs.existsSync(executablePath) || !fs.statSync(executablePath).isFile()) {
      throw new Error(`NSIS payload does not contain ${executableName}`)
    }

    return {
      cleanup() {
        fs.rmSync(extractionRoot, { force: true, recursive: true })
      },
      executablePath
    }
  } catch (error) {
    fs.rmSync(extractionRoot, { force: true, recursive: true })
    throw error
  }
}

function versionMatchesExpected(actual, expected) {
  return actual === expected || actual === `${expected}.0`
}

function requireExpectedVersion(versionInfo, expectedVersion, label) {
  for (const [field, value] of [
    ['ProductVersion', versionInfo.productVersion],
    ['FileVersion', versionInfo.fileVersion]
  ]) {
    if (!versionMatchesExpected(value, expectedVersion)) {
      throw new Error(`${label} ${field} ${value || '(missing)'} does not match expected ${expectedVersion}`)
    }
  }
}

export async function verifyWindowsBuildBinding({
  expectedVersion,
  extractInstallerExecutable = extractNsisExecutable,
  inspectWindowsVersion: inspectVersion = inspectWindowsVersion,
  installerPath,
  packagedExecutable
}) {
  const resolvedInstaller = path.resolve(installerPath)
  const resolvedPackagedExecutable = path.resolve(packagedExecutable)
  const installerVersion = inspectVersion(resolvedInstaller)
  const packagedVersion = inspectVersion(resolvedPackagedExecutable)

  requireExpectedVersion(installerVersion, expectedVersion, 'installer')
  requireExpectedVersion(packagedVersion, expectedVersion, 'packaged executable')

  const extraction = await extractInstallerExecutable(resolvedInstaller, path.basename(resolvedPackagedExecutable))

  try {
    const payloadSha512 = sha512Base64(extraction.executablePath)
    const packagedExecutableSha512 = sha512Base64(resolvedPackagedExecutable)

    if (payloadSha512 !== packagedExecutableSha512) {
      throw new Error('installer payload executable does not match the packaged executable')
    }

    return {
      fileVersion: packagedVersion.fileVersion,
      packagedExecutableSha512,
      payloadMatchesPackagedExecutable: true,
      productVersion: packagedVersion.productVersion
    }
  } finally {
    extraction.cleanup()
  }
}

function verifyAuthenticode(filePath, label) {
  if (process.platform !== 'win32') {
    throw new Error('--require-signature can only be verified on Windows')
  }

  const escapedPath = filePath.replaceAll("'", "''")
  const command = `(Get-AuthenticodeSignature -LiteralPath '${escapedPath}').Status.ToString()`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true
  })

  if (result.error) {
    throw new Error(`Authenticode verification could not start: ${result.error.message}`)
  }

  const status = result.stdout.trim()

  if (result.status !== 0 || status !== 'Valid') {
    const detail = result.stderr.trim() || status || `exit ${result.status}`
    throw new Error(`${label} Authenticode signature is not valid: ${detail}`)
  }

  return status
}

export async function verifyUpdateRelease({
  expectedVersion,
  packagedExecutable,
  packagedUpdateConfig,
  releaseDir,
  requireSignature = false
}) {
  const resolvedReleaseDir = path.resolve(releaseDir)
  const latestPath = path.join(resolvedReleaseDir, 'latest.yml')

  if (!fs.existsSync(latestPath)) {
    throw new Error(`missing update metadata: ${latestPath}`)
  }

  const metadata = parseLatestYml(fs.readFileSync(latestPath, 'utf8'))

  if (metadata.version !== expectedVersion) {
    throw new Error(`latest.yml version ${metadata.version} does not match expected ${expectedVersion}`)
  }

  if (path.basename(metadata.installerPath) !== metadata.installerPath) {
    throw new Error(`latest.yml installer path must be a plain filename: ${metadata.installerPath}`)
  }

  const installerPath = path.join(resolvedReleaseDir, metadata.installerPath)
  const blockmapPath = `${installerPath}.blockmap`

  if (!fs.existsSync(installerPath)) {
    throw new Error(`missing installer: ${installerPath}`)
  }

  if (!fs.existsSync(blockmapPath)) {
    throw new Error(`missing blockmap: ${blockmapPath}`)
  }

  const actualSize = fs.statSync(installerPath).size

  if (actualSize !== metadata.size) {
    throw new Error(`installer size mismatch: latest.yml=${metadata.size}, actual=${actualSize}`)
  }

  const actualSha512 = sha512Base64(installerPath)

  if (actualSha512 !== metadata.sha512) {
    throw new Error('installer SHA-512 mismatch')
  }

  const blockmap = readAndValidateBlockmap(blockmapPath, installerPath)

  if (requireSignature && !packagedExecutable) {
    throw new Error('--require-signature requires a packaged executable')
  }

  if (requireSignature && !packagedUpdateConfig) {
    throw new Error('--require-signature requires a packaged updater configuration')
  }

  const publisherNames = packagedUpdateConfig ? readPackagedPublisherNames(packagedUpdateConfig) : []
  const signature = requireSignature ? verifyAuthenticode(installerPath, 'installer') : 'not-required'
  let runtimePublisherSignature = 'not-required'

  if (requireSignature) {
    const runtimeSignatureError = await verifyRuntimeUpdateSignature(publisherNames, installerPath, {
      info() {},
      warn() {}
    })

    if (runtimeSignatureError !== null) {
      throw new Error(`installer signature does not match packaged publisherName: ${publisherNames.join(' | ')}`)
    }

    runtimePublisherSignature = 'valid'
  }

  let packagedExecutableName = null
  let packagedExecutableSignature = 'not-requested'
  let resolvedPackagedExecutable = null

  if (packagedExecutable) {
    resolvedPackagedExecutable = path.resolve(packagedExecutable)

    if (!fs.existsSync(resolvedPackagedExecutable)) {
      throw new Error(`missing packaged executable: ${resolvedPackagedExecutable}`)
    }

    packagedExecutableName = path.basename(resolvedPackagedExecutable)
    packagedExecutableSignature = requireSignature
      ? verifyAuthenticode(resolvedPackagedExecutable, 'packaged executable')
      : 'not-required'
  }

  const buildBinding = requireSignature
    ? await verifyWindowsBuildBinding({
        expectedVersion,
        installerPath,
        packagedExecutable: resolvedPackagedExecutable
      })
    : null

  return {
    blockmap: path.basename(blockmapPath),
    blockmapChunks: blockmap.chunkCount,
    blockmapVersion: blockmap.version,
    buildBinding,
    installer: metadata.installerPath,
    installerBytes: actualSize,
    latest: path.basename(latestPath),
    packagedExecutable: packagedExecutableName,
    packagedExecutableSignature,
    packagedUpdateConfig: packagedUpdateConfig ? path.basename(packagedUpdateConfig) : null,
    publisherNames,
    runtimePublisherSignature,
    sha512: actualSha512,
    signature,
    version: metadata.version
  }
}

async function main() {
  const [releaseDir, expectedVersion, ...flags] = process.argv.slice(2)

  if (!releaseDir || !expectedVersion) {
    throw new Error(
      'usage: node scripts/verify-update-release.mjs <release-dir> <expected-version> [--require-signature] [--packaged-executable <path>] [--packaged-update-config <path>]'
    )
  }

  const packagedExecutableFlag = flags.indexOf('--packaged-executable')
  const packagedExecutable = packagedExecutableFlag >= 0 ? flags[packagedExecutableFlag + 1] : undefined

  if (packagedExecutableFlag >= 0 && !packagedExecutable) {
    throw new Error('--packaged-executable requires a path')
  }

  const packagedUpdateConfigFlag = flags.indexOf('--packaged-update-config')
  const packagedUpdateConfig = packagedUpdateConfigFlag >= 0 ? flags[packagedUpdateConfigFlag + 1] : undefined

  if (packagedUpdateConfigFlag >= 0 && !packagedUpdateConfig) {
    throw new Error('--packaged-update-config requires a path')
  }

  const result = await verifyUpdateRelease({
    expectedVersion,
    packagedExecutable,
    packagedUpdateConfig,
    releaseDir,
    requireSignature: flags.includes('--require-signature')
  })

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`[verify-update-release] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
