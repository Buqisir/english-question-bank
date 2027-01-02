#!/usr/bin/env node
// Verification: 找题「不看用过的」 (BUB-807). Runs server/used-groups/usedGroups.test.mjs: only exported
// groups and downloaded papers count, nobody sees another person's, and old exports are backfilled once.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = spawnSync(process.execPath, ['--test', path.join(root, 'server/used-groups/usedGroups.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(node.status ?? 1)
