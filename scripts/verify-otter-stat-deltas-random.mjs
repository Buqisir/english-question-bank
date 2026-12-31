#!/usr/bin/env node
// CI part of scripts/verify-otter-stat-deltas.mjs: step 5, 200 random publish/withdraw/revise/visibility/twin/sense steps compared every 20.
process.env.EQB_OTTER_DELTAS_PART = 'random'
await import('./verify-otter-stat-deltas.mjs')
