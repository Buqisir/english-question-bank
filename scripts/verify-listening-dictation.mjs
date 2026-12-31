#!/usr/bin/env node
// Verification: 听句填词听写单（BUB-483）。dict-1 选句挖空规则、短码/限速/剪音频排队的单测，
// 再起一份真服务器跑接口：播放接口不给原文和答案、内部卷短码对外 404、剪出的音频能放。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const unit = spawnSync(process.execPath, ['--test',
  path.join(root, 'server/listening-dictation/dict1.test.mjs'),
  path.join(root, 'server/listening-dictation/routes.test.mjs'),
], { cwd: root, stdio: 'inherit' })
if (unit.status !== 0) process.exit(unit.status ?? 1)
const { verifyListeningDictationApi } = await import('../test-fixtures/listening-dictation-api.mjs')
await verifyListeningDictationApi()
console.log('listening dictation: ok')
