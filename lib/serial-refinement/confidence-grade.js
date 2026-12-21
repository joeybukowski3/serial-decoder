// Confidence grades from the StrikeCheck age method (section 1.5), mapped onto refinement results.
//   A  Decoded: the serial decodes to one year inside the model window.
//   B  Decoded, cycle resolved: the serial decodes to several years and the model window picks one.
//   C  Model window only: no usable date code; the year comes from the model's production window.
//   D  Default: nothing supports a year. Reserved for a dormant claims mode; the public tool never assigns it.
//   X  Conflict: the serial decode and the model window disagree.
// Ranked, ambiguous and unavailable results carry no grade: the public tool shows them as unresolved.

export const CONFIDENCE_GRADES = Object.freeze({
  A: 'Decoded',
  B: 'Decoded, cycle resolved',
  C: 'Model window only',
  D: 'Default',
  X: 'Conflict',
});

export function confidenceGradeFor({ status, candidateYears = [], resolutionBasis = null } = {}) {
  if (status === 'conflict') return 'X';
  if (status !== 'resolved') return null;
  if (resolutionBasis === 'model-only') return 'C';
  return candidateYears.length > 1 ? 'B' : 'A';
}
