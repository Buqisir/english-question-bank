#!/usr/bin/env node
// CI part of scripts/verify-review-publication-content.mjs: the native NCK1
// publication content checks and verify-source-reference-figures, without the
// per-version reference re-runs (registered as their own parts).
process.env.EQB_REVIEW_PUBLICATION_PART = 'main'
await import('./verify-review-publication-content.mjs')
