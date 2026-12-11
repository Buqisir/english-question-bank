#!/usr/bin/env node
// Verification: textbook unit pack storage and read API (教材单元包, BUB-385). Runs the store/route
// tests in server/unit-pack/: upload validation, Owner/import-agent-only upload, staff-only packs,
// and per-sentence filtering by each source paper's current publication visibility.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = spawnSync(process.execPath, ['--test', path.join(root, 'server/unit-pack/unitPack.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(node.status ?? 1)
