#!/usr/bin/env node
// CI part of scripts/verify-universal-nck1-publish.mjs: public teaching analyses, historical authority replay, header title and waveform retirement.
// verify-resource: browser-render
process.env.EQB_UNIVERSAL_PUBLISH_PART = 'analyses'
await import('./verify-universal-nck1-publish.mjs')
