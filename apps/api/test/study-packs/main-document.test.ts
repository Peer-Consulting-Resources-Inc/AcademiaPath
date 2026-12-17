/**
 * AP-STUDY-07A pure rules of Administration › Study packs: the pack status shown for a main study document, when a pack
 * is outdated (an older generator version), and which documents a batch builds, so that a batch always ends.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { batchCandidate, CURRENT_GENERATOR_VERSION, isOutdated, olderVersion, overviewStatus } from '../../src/study-packs/main-document.js';
import { rulesV1Generator } from '../../src/study-packs/generator.js';

const rev = (status: 'draft' | 'submitted' | 'approved' | 'failed', generatorVersion = CURRENT_GENERATOR_VERSION) => ({ status, generatorVersion });

describe('AP-STUDY-07A main study documents (rules)', () => {
  it('compares dotted versions numerically', () => {
    assert.equal(olderVersion('1.0.0', '1.2.0'), true);
    assert.equal(olderVersion('1.2.0', '1.10.0'), true);
    assert.equal(olderVersion('1.2.0', '1.2.0'), false);
    assert.equal(olderVersion('1.3.0', '1.2.0'), false);
    assert.equal(olderVersion('1.2', '1.2.1'), true);
    assert.equal(CURRENT_GENERATOR_VERSION, rulesV1Generator.version);
  });

  it('the status is the working revision’s, else approved, else none', () => {
    assert.equal(overviewStatus(null, null), 'none');
    assert.equal(overviewStatus(null, rev('approved')), 'approved');
    assert.equal(overviewStatus(rev('draft'), rev('approved')), 'draft');
    assert.equal(overviewStatus(rev('submitted'), null), 'submitted');
    assert.equal(overviewStatus(rev('failed'), rev('approved')), 'failed');
  });

  it('a pack is outdated when the draft or review (else the approved pack) is from an older generator version', () => {
    assert.equal(isOutdated(null, null), false);
    assert.equal(isOutdated(null, rev('approved', '1.0.0')), true);
    assert.equal(isOutdated(rev('draft'), rev('approved', '1.0.0')), false, 'a current draft replaces it once approved');
    assert.equal(isOutdated(rev('draft', '1.0.0'), null), true);
    assert.equal(isOutdated(rev('failed'), rev('approved', '1.0.0')), true, 'a failed build is no pack');
    assert.equal(isOutdated(rev('failed'), null), false);
  });

  it('batches build missing packs and rebuild outdated ones, never a review or a failure on the current version', () => {
    assert.equal(batchCandidate('missing', null, null), true);
    assert.equal(batchCandidate('missing', rev('failed'), null), false, 'failures wait for Retry');
    assert.equal(batchCandidate('missing', null, rev('approved')), false);
    assert.equal(batchCandidate('outdated', null, rev('approved', '1.0.0')), true);
    assert.equal(batchCandidate('outdated', rev('draft', '1.0.0'), null), true);
    assert.equal(batchCandidate('outdated', rev('submitted', '1.0.0'), null), false, 'waiting for review');
    assert.equal(batchCandidate('outdated', rev('failed', '1.0.0'), rev('approved', '1.0.0')), true, 'an old failure is retried by the rebuild');
    assert.equal(batchCandidate('outdated', rev('failed'), rev('approved', '1.0.0')), false, 'already tried on the current version');
    assert.equal(batchCandidate('outdated', rev('draft'), rev('approved', '1.0.0')), false, 'already rebuilt');
    assert.equal(batchCandidate('outdated', null, rev('approved')), false);
  });
});
