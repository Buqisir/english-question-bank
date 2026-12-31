#!/usr/bin/env node
// CI part of scripts/verify-review-publication-content.mjs: the --v2-references reference run.
process.argv.push('--v2-references', '--references-only')
await import('./verify-review-publication-content.mjs')
