import assert from 'node:assert/strict'

import { describe, test } from 'vitest'

import { verifyReleasePromotionIdentity } from './verify-release-promotion-identity.mjs'

const EXPECTED_SHA = '0123456789abcdef0123456789abcdef01234567'
const TAG_OBJECT_SHA = '89abcdef0123456789abcdef0123456789abcdef'

function releaseFixture(overrides = {}) {
  return {
    draft: true,
    id: 74005,
    tag_name: 'v1.2.3',
    target_commitish: EXPECTED_SHA,
    ...overrides
  }
}

describe('release promotion identity verification', () => {
  test('accepts an immutable lightweight tag and draft release identity', () => {
    assert.deepEqual(
      verifyReleasePromotionIdentity({
        expectedSha: EXPECTED_SHA,
        releaseTag: 'v1.2.3',
        remoteRelease: releaseFixture(),
        remoteTagsText: `${EXPECTED_SHA}\trefs/tags/v1.2.3\n`
      }),
      {
        releaseId: 74005,
        tagCommit: EXPECTED_SHA,
        tagName: 'v1.2.3',
        targetCommitish: EXPECTED_SHA
      }
    )
  })

  test('uses the peeled commit for an annotated tag', () => {
    const result = verifyReleasePromotionIdentity({
      expectedSha: EXPECTED_SHA,
      releaseTag: 'v1.2.3',
      remoteRelease: releaseFixture(),
      remoteTagsText: [`${TAG_OBJECT_SHA}\trefs/tags/v1.2.3`, `${EXPECTED_SHA}\trefs/tags/v1.2.3^{}`, ''].join('\n')
    })

    assert.equal(result.tagCommit, EXPECTED_SHA)
  })

  test('rejects a tag that moved away from the workflow commit', () => {
    assert.throws(
      () =>
        verifyReleasePromotionIdentity({
          expectedSha: EXPECTED_SHA,
          releaseTag: 'v1.2.3',
          remoteRelease: releaseFixture(),
          remoteTagsText: `${TAG_OBJECT_SHA}\trefs/tags/v1.2.3\n`
        }),
      /remote tag v1\.2\.3 resolves to .* not workflow commit/
    )
  })

  test('rejects malformed release identity fields', () => {
    assert.throws(
      () =>
        verifyReleasePromotionIdentity({
          expectedSha: EXPECTED_SHA,
          releaseTag: 'v1.2.3',
          remoteRelease: releaseFixture({ id: 'not-a-release-id' }),
          remoteTagsText: `${EXPECTED_SHA}\trefs/tags/v1.2.3\n`
        }),
      /stable id/
    )
  })

  test('rejects release replacement, retargeting, or loss of draft state before promotion', () => {
    const base = {
      expectedReleaseId: '74005',
      expectedSha: EXPECTED_SHA,
      expectedTargetCommitish: EXPECTED_SHA,
      releaseTag: 'v1.2.3',
      remoteTagsText: `${EXPECTED_SHA}\trefs/tags/v1.2.3\n`
    }

    assert.throws(
      () => verifyReleasePromotionIdentity({ ...base, remoteRelease: releaseFixture({ id: 74006 }) }),
      /release id changed/
    )
    assert.throws(
      () =>
        verifyReleasePromotionIdentity({
          ...base,
          remoteRelease: releaseFixture({ target_commitish: 'main' })
        }),
      /release target_commitish changed/
    )
    assert.throws(
      () => verifyReleasePromotionIdentity({ ...base, remoteRelease: releaseFixture({ draft: false }) }),
      /must still be a draft/
    )
  })
})
