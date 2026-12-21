import test from 'node:test';
import assert from 'node:assert/strict';
import { confidenceGradeFor } from '../../lib/serial-refinement/confidence-grade.js';
import { createRefinementResponse } from '../../lib/serial-refinement/response-schema.js';

test('confidence grades follow the StrikeCheck A/B/C/X rules', () => {
  assert.equal(confidenceGradeFor({ status: 'resolved', candidateYears: [2019] }), 'A');
  assert.equal(confidenceGradeFor({ status: 'resolved', candidateYears: [2007, 2019] }), 'B');
  assert.equal(confidenceGradeFor({ status: 'resolved', candidateYears: [2019], resolutionBasis: 'model-only' }), 'C');
  assert.equal(confidenceGradeFor({ status: 'conflict', candidateYears: [2007, 2019] }), 'X');
  for (const status of ['ranked', 'ambiguous', 'ambiguous_with_era', 'clarification', 'unavailable']) {
    assert.equal(confidenceGradeFor({ status, candidateYears: [2007, 2019] }), null, status);
  }
});

test('refinement responses carry the grade; the public tool never assigns D', () => {
  const resolved = createRefinementResponse({ status: 'resolved', candidateYears: [2007, 2019], remainingCandidateYears: [2019] });
  assert.equal(resolved.confidenceGrade, 'B');
  assert.equal(createRefinementResponse({ status: 'conflict', candidateYears: [2007, 2019] }).confidenceGrade, 'X');
  assert.equal(createRefinementResponse({}).confidenceGrade, null);
});
