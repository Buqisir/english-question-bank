#!/usr/bin/env node
// CI part of scripts/verify-universal-nck1-publish.mjs: source-reference publication, Owner HTTP/browser promotion and CLI promotion/hydration.
// verify-resource: browser-render
process.env.EQB_UNIVERSAL_PUBLISH_PART = 'publication'
await import('./verify-universal-nck1-publish.mjs')
