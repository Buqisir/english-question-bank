#!/usr/bin/env node
// Verification: community「N 人用过」base (ADR-0029). Runs the store/route tests in server/community/:
// one member counts once, import and agent QA accounts never count, nothing below 3 members and no
// user id ever leaves the summary route, and the backfill does not duplicate rows.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = spawnSync(process.execPath, ['--test', path.join(root, 'server/community/community.test.mjs'), path.join(root, 'server/community/ratings.test.mjs')], { cwd: root, stdio: 'inherit' })
process.exit(node.status ?? 1)
