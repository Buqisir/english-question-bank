#!/usr/bin/env node
// Verification: listening 「再练同类」 (Spec v2 cut 1). Runs the node:test suite in
// server/listening-rec/listeningRec.test.mjs; lives under scripts/ so the CI
// planner can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/listening-rec/listeningRec.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
