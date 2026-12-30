#!/usr/bin/env node
// Verification: 拆词卡（BUB-518）. Runs the unit tests for the build-time segmenter, the runtime breakdown
// lookup (derivations, compounds with phrase links, number compounds like one-tenth) and the form/sense
// guard (a past-tense-only form such as sprang never gets a noun sense), and the stray-gloss daily increment's
// ledger, answer checks, blind-review settling and candidate filter, and the promoted-entry lint (IPA junk/truncation,
// US r-colouring, odd -er/-est, unmerged British/American twins) over every committed indexTier entry.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = [
  'shared/paper-dictionary/segment.test.mjs',
  'shared/paper-dictionary/abbreviations.test.mjs',
  'shared/paper-dictionary/contractions.test.mjs',
  'shared/paper-dictionary/sharedForms.test.mjs',
  'shared/paper-dictionary/spelledForms.test.mjs',
  'server/paper-dictionary/wordBreakdown.test.mjs',
  'shared/paper-dictionary/formSense.test.mjs',
  'shared/paper-dictionary/halfQuotes.test.mjs',
  'shared/paper-dictionary/pronunciations.test.mjs',
  'scripts/word-books/recording-reading.test.mjs',
  'server/paper-dictionary/wordGuess.test.mjs',
  'server/paper-dictionary/otterSearchFallback.test.mjs',
  'server/paper-dictionary/exampleMark.test.mjs',
  'server/paper-dictionary/quickCard.test.mjs',
  'server/paper-dictionary/clozeBlank.test.mjs',
  'server/paper-dictionary/phraseWordSense.test.mjs',
  'scripts/paper-dictionary/stray-gloss/daily.test.mjs',
  'scripts/paper-dictionary/word-breakdown/entry-lint.test.mjs',
].map(file => path.join(root, file))
const node = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' })
process.exit(node.status ?? 1)
