#!/usr/bin/env node
// CI part of scripts/verify-otter-stat-deltas.mjs: every step but the random 200: publish/withdraw/revise, same-text representatives, sense write-back, drift audit, negative counts, fast lists, writer, list backfill, worst-case slices.
process.env.EQB_OTTER_DELTAS_PART = 'rest'
await import('./verify-otter-stat-deltas.mjs')
