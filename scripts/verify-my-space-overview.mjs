#!/usr/bin/env node
// Verification: 个人空间首页汇总（第一期）. Runs server/my-space/overview.test.mjs;
// lives under scripts/ so the CI planner can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/my-space/overview.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
