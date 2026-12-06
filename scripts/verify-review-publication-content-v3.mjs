#!/usr/bin/env node
// CI part of scripts/verify-review-publication-content.mjs: the --v3-figures reference run.
process.argv.push('--v3-figures', '--references-only')
await import('./verify-review-publication-content.mjs')
