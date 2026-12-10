#!/usr/bin/env node
// Verification: listening 今日听力 (listening notebook plan part E). Runs the node:test suite in
// server/listening-today/listeningToday.test.mjs; lives under scripts/ so the CI
// planner can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/listening-today/listeningToday.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
