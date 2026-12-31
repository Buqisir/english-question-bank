#!/usr/bin/env node
// Verification: 个人空间首页汇总（第一期）and 小海湾纪念物 (K1). Runs server/my-space/overview.test.mjs
// and server/my-space/keepsakes.test.mjs + luckyFinds.test.mjs + keepsakesRoutes.test.mjs;
// lives under scripts/ so the CI planner can classify it like every other check.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test', path.join(root, 'server/my-space/overview.test.mjs'), path.join(root, 'server/my-space/keepsakes.test.mjs'), path.join(root, 'server/my-space/luckyFinds.test.mjs'), path.join(root, 'server/my-space/keepsakesRoutes.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
