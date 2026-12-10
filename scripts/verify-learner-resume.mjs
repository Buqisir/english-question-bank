#!/usr/bin/env node
// Verification: 换设备不丢 (my-space N5). Runs the node:test suite in
// server/user-data/learnerResume.test.mjs; lives under scripts/ so the CI
// planner can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/user-data/learnerResume.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
