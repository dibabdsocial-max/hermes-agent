import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const GITHUB_SHA = /^[a-f0-9]{40}$/i
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function parseRemoteTagCommit(remoteTagsText, releaseTag) {
  const directRef = `refs/tags/${releaseTag}`
  const peeledRef = `${directRef}^{}`
  const direct = []
  const peeled = []

  for (const line of remoteTagsText.split(/\r?\n/)) {
    if (!line.trim()) continue

    const match = /^([a-f0-9]{40})\s+(.+)$/i.exec(line.trim())
    if (!match) {
      throw new Error(`remote tag query returned an invalid row: ${line}`)
    }

    if (match[2] === directRef) direct.push(match[1].toLowerCase())
    if (match[2] === peeledRef) peeled.push(match[1].toLowerCase())
  }

  const candidates = peeled.length > 0 ? peeled : direct

  if (candidates.length !== 1 || direct.length !== 1 || peeled.length > 1) {
    throw new Error(`remote tag ${releaseTag} did not resolve to one immutable commit`)
  }

  return candidates[0]
}

export function verifyReleasePromotionIdentity({
  expectedReleaseId,
  expectedSha,
  expectedTargetCommitish,
  releaseTag,
  remoteRelease,
  remoteTagsText
}) {
  if (!GITHUB_SHA.test(expectedSha)) {
    throw new Error(`invalid expected workflow commit: ${JSON.stringify(expectedSha)}`)
  }
  if (!RELEASE_TAG.test(releaseTag)) {
    throw new Error(`invalid release tag: ${JSON.stringify(releaseTag)}`)
  }

  const normalizedExpectedSha = expectedSha.toLowerCase()
  const tagCommit = parseRemoteTagCommit(remoteTagsText, releaseTag)

  if (tagCommit !== normalizedExpectedSha) {
    throw new Error(`remote tag ${releaseTag} resolves to ${tagCommit}, not workflow commit ${normalizedExpectedSha}`)
  }
  if (!remoteRelease || typeof remoteRelease !== 'object') {
    throw new Error('remote release JSON is missing')
  }
  if (remoteRelease.draft !== true) {
    throw new Error(`release ${releaseTag} must still be a draft`)
  }
  if (remoteRelease.tag_name !== releaseTag) {
    throw new Error(`release tag_name ${JSON.stringify(remoteRelease.tag_name)} does not match ${releaseTag}`)
  }

  const releaseId = remoteRelease.id
  const targetCommitish = remoteRelease.target_commitish

  if (!Number.isSafeInteger(releaseId) || releaseId < 1) {
    throw new Error('remote release does not contain a stable id')
  }
  if (typeof targetCommitish !== 'string' || targetCommitish.length === 0) {
    throw new Error('remote release does not contain target_commitish')
  }
  if (expectedReleaseId !== undefined && String(releaseId) !== String(expectedReleaseId)) {
    throw new Error(`release id changed from ${expectedReleaseId} to ${releaseId}`)
  }
  if (expectedTargetCommitish !== undefined && targetCommitish !== expectedTargetCommitish) {
    throw new Error(`release target_commitish changed from ${expectedTargetCommitish} to ${targetCommitish}`)
  }

  return {
    releaseId,
    tagCommit,
    tagName: releaseTag,
    targetCommitish
  }
}

function parseArguments(argv) {
  const options = {}

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const value = argv[index + 1]

    if (
      [
        '--expected-release-id',
        '--expected-sha',
        '--expected-target-commitish',
        '--release-json',
        '--release-tag',
        '--remote-tags'
      ].includes(argument)
    ) {
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`)
      options[argument.slice(2).replaceAll('-', '_')] = value
      index += 1
    } else {
      throw new Error(`unknown argument: ${argument}`)
    }
  }

  for (const required of ['expected_sha', 'release_json', 'release_tag', 'remote_tags']) {
    if (!options[required]) throw new Error(`--${required.replaceAll('_', '-')} is required`)
  }

  return options
}

function main() {
  const options = parseArguments(process.argv.slice(2))
  const result = verifyReleasePromotionIdentity({
    expectedReleaseId: options.expected_release_id,
    expectedSha: options.expected_sha,
    expectedTargetCommitish: options.expected_target_commitish,
    releaseTag: options.release_tag,
    remoteRelease: JSON.parse(fs.readFileSync(options.release_json, 'utf8')),
    remoteTagsText: fs.readFileSync(options.remote_tags, 'utf8')
  })

  process.stdout.write(`${JSON.stringify(result)}\n`)
}

const scriptPath = fileURLToPath(import.meta.url)
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(scriptPath)) {
  try {
    main()
  } catch (error) {
    process.stderr.write(
      `[verify-release-promotion-identity] ${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  }
}
