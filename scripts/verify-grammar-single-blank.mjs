#!/usr/bin/env node
// Verification: grammar single-blank bank (语法单空题库, cut rule cut-1, 2026-12-10).
// Runs the node:test suite in server/grammar-single-blank/grammarSingleBlank.test.mjs (cutting
// rules, QC side store, routes and answer isolation); lives under scripts/ so the CI planner
// can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/grammar-single-blank/grammarSingleBlank.test.mjs')],
  { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
