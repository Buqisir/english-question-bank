#!/usr/bin/env node
// CI slice 6 of 6 of the promotion fault matrix in scripts/verify-promotion-worker.mjs.
process.env.EQB_PROMOTION_WORKER_PART = 'faults-6-of-6'
await import('./verify-promotion-worker.mjs')
