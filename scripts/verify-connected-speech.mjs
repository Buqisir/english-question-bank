#!/usr/bin/env node
// Verification: listening connected-speech marks (连读标注). Runs the store/route tests in
// server/listening-connected-speech/, the check after a soft publish, and the labelling rules in scripts/connected-speech/
// (standard-library Python, fixed dictionary; the model stack is not needed here).
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = spawnSync(process.execPath, ['--test', path.join(root, 'server/listening-connected-speech/connectedSpeech.test.mjs'),
  path.join(root, 'scripts/connected-speech/after-publish.test.mjs')], { cwd: root, stdio: 'inherit' })
if (node.status !== 0) process.exit(node.status ?? 1)
const python = spawnSync('python3', ['-I', path.join(root, 'scripts/connected-speech/rules_test.py')], { cwd: root, stdio: 'inherit' })
process.exit(python.status ?? 1)
