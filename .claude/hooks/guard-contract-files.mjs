#!/usr/bin/env node
// PreToolUse hook — 契约级文件审查提醒。
// 试行：Owner 2026-12-04 同意，到期 2026-12-18，见 BUB-344。
// 若一次未经规定审查的契约改动进入 main，当天恢复旧护栏并记录。
// 晚于 12 月 4 日生效时自实际生效日起算两周，在 BUB-344 记录起止。
// 到期由 Owner 决定是否保留。

import { readFileSync } from 'node:fs'

function readStdin() {
  try { return readFileSync(0, 'utf8') } catch { return '' }
}

let data = {}
try { data = JSON.parse(readStdin() || '{}') } catch { data = {} }

const filePath =
  data?.tool_input?.file_path ||
  data?.tool_input?.path ||
  ''

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd()
let rel = String(filePath)
if (rel.startsWith(root)) rel = rel.slice(root.length)
rel = rel.replace(/^\/+/, '')

// 原有契约文件范围。
const protectedPrefixes = [
  'app/src/domain/',
  'schemas/',
  'shared/papersurface/',
]
const isAdapter = /Adapter\.ts$/.test(rel)
const isProtected = Boolean(rel) && (protectedPrefixes.some((p) => rel.startsWith(p)) || isAdapter)

if (isProtected) {
  process.stdout.write(JSON.stringify({
    systemMessage: `「${rel}」涉及共享契约。请按 AGENTS.md 核对适用的审查与验证要求。（BUB-344 试行提醒）`,
  }))
}
