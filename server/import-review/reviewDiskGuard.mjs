import { statfsSync } from 'node:fs'

// Review maintenance work (compatibility worker, subject backfill) pauses when
// free disk drops: below 10 GiB it waits, below 7 GiB it stops.
const GIB = 1024 ** 3
export const REVIEW_DISK_WAIT_BYTES = 10 * GIB
export const REVIEW_DISK_STOP_BYTES = 7 * GIB

// Test-only: verifiers on small cloud disks may lower the wait line with
// EQB_TEST_REVIEW_DISK_WAIT_BYTES. It is honoured only inside an isolated Review
// test lock root (set by scripts/lib/reviewTestLockRoot.mjs), may only lower the
// lines, and the stop line keeps its 7:10 ratio. Real runs always get 10/7 GiB.
export function reviewDiskThresholds(env = process.env) {
  const raw = env.EQB_TEST_REVIEW_DISK_WAIT_BYTES
  if (raw === undefined || !env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT) {
    return { wait: REVIEW_DISK_WAIT_BYTES, stop: REVIEW_DISK_STOP_BYTES }
  }
  const wait = Number(raw)
  if (!Number.isSafeInteger(wait) || wait <= 0 || wait > REVIEW_DISK_WAIT_BYTES) {
    throw new Error('EQB_TEST_REVIEW_DISK_WAIT_BYTES must be a positive integer no larger than 10 GiB')
  }
  return { wait, stop: Math.floor(wait * REVIEW_DISK_STOP_BYTES / REVIEW_DISK_WAIT_BYTES) }
}

export function reviewDiskPause(directory, env = process.env) {
  const disk = statfsSync(directory)
  const free = disk.bavail * disk.bsize
  const { wait, stop } = reviewDiskThresholds(env)
  if (free >= wait) return null
  return free < stop ? 'DISK_STOP_BELOW_7_GIB' : 'DISK_WAIT_BELOW_10_GIB'
}
