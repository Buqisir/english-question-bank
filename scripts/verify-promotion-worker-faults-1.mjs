#!/usr/bin/env node
// CI slice 1 of 4 of the promotion fault matrix in scripts/verify-promotion-worker.mjs.
process.env.EQB_PROMOTION_WORKER_PART = 'faults-1-of-4'
await import('./verify-promotion-worker.mjs')
