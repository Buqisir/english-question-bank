#!/usr/bin/env node
// CI part of scripts/verify-promotion-worker.mjs: every check before the fault matrix.
process.env.EQB_PROMOTION_WORKER_PART = 'pre'
await import('./verify-promotion-worker.mjs')
