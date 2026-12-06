#!/usr/bin/env node
// CI part of scripts/verify-review-publication-content.mjs: the --v4-scoring-figures reference run.
process.argv.push('--v4-scoring-figures', '--references-only')
await import('./verify-review-publication-content.mjs')
