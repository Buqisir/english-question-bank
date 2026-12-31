#!/usr/bin/env node
// Verification: listening Opus renditions (省流量音轨, F2). Runs the store/route tests in
// server/listening-renditions/: WebM header parsing, upload validation bound to the visible
// publication's playback (duration within 0.1 s, mono Opus, size cap, Owner/import-agent only),
// the switch-off default, and Range/206/HEAD streaming with the WebM type and caller cache header.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = spawnSync(process.execPath, ['--test', path.join(root, 'server/listening-renditions/renditions.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(node.status ?? 1)
