#!/usr/bin/env node
// Verification: listening 「再练同类」 (Spec v2 cut 1, labels v2 by content fingerprint 2026-12-10).
// Runs the node:test suites in server/listening-rec/listeningRec.test.mjs, state.test.mjs (作答底座 A:
// log → derived state, live = rebuild, 我的错题 old = new) and the import-side
// scripts/import-pipeline/listening-rec-labels.test.mjs; lives under scripts/ so the CI planner
// can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/listening-rec/listeningRec.test.mjs'),
  // BUB-475: listening topic vectors (side store, pending/upload by kind, ranking, recording clusters).
  path.join(root, 'server/listening-rec/listeningVectors.test.mjs'),
  path.join(root, 'scripts/import-pipeline/listening-rec-labels.test.mjs'),
  path.join(root, 'server/listening-rec/state.test.mjs'),
  // BUB-648: phone listening (mastered rule, finder, notebook order / transfer / progress).
  path.join(root, 'server/listening-rec/listeningPhone.test.mjs'),
  path.join(root, 'server/listening-notebook/store.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
