#!/usr/bin/env node
// Verification: member reports (成员纠错, community T3). Runs the store/route tests in
// server/community/reports.test.mjs and wishes.test.mjs (想看某句的分析) (validation, merge + daily limit, inbox/resolve/echoes/thanks,
// staff-only reads, soft-published papers refused) and the walk→repair row mapping in
// scripts/import-pipeline/lib-member-reports.test.mjs.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, ['--test',
  path.join(root, 'server/community/reports.test.mjs'),
  path.join(root, 'server/community/wishes.test.mjs'),
  path.join(root, 'scripts/import-pipeline/lib-member-reports.test.mjs'),
], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
