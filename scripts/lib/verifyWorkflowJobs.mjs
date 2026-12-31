// Single source for the Verify workflow topology. .github/workflows/verify.yml
// lists these shard numbers in its matrices; deployment and ship tooling read
// the job names from here. Owner 2026-12-06: use up to 20 concurrent Actions
// jobs (GitHub Free public-repo limit) to cut Verify wall time. Workers take
// 18 slots so a rollback or deploy job can still start during a Verify run.
export const VERIFY_SHARD_COUNTS = Object.freeze({ verify: 12, e2e: 4 })
export const VERIFY_SEAM_JOBS = Object.freeze(['e2e-seams-1', 'e2e-seams-2'])

const numbered = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`)

export const VERIFY_WORKER_JOBS = Object.freeze([
  ...numbered('verify', VERIFY_SHARD_COUNTS.verify),
  ...VERIFY_SEAM_JOBS,
  ...numbered('e2e-render', VERIFY_SHARD_COUNTS.e2e),
])
// Sorted, as deployment compares the sorted job names of one workflow attempt.
export const VERIFY_REQUIRED_JOBS = Object.freeze(['verify', 'e2e', ...VERIFY_WORKER_JOBS].sort())
