#!/usr/bin/env node
// CI part of scripts/verify-universal-nck1-publish.mjs: top-level publication fixtures: historical audio, Screen right rail, public-only, native replay, legacy, happy path and pre-commit.
// verify-resource: browser-render
process.env.EQB_UNIVERSAL_PUBLISH_PART = 'fixtures'
await import('./verify-universal-nck1-publish.mjs')
