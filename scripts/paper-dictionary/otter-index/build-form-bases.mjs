#!/usr/bin/env node
// 生成 otter-data/form-bases.json：同形词（found、left、means…）的原形、叫法、卷子里各判给谁多少次、先列哪几个义项。
// 改了 shared-forms.json、sense-moves.json、这些词的义项，或换了 form-judgments.json 以后重跑；verify-otter-index 会查是否过期。
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFormBases, formBasesPath } from '../../../server/paper-dictionary/formBases.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const forms = buildFormBases(rootDir)
writeFileSync(formBasesPath(rootDir), `${JSON.stringify({ version: 1,
  note: '由 scripts/paper-dictionary/otter-index/build-form-bases.mjs 生成，不手改。judged：form-judgments.json 里这个词形判给同形词头（own）和原形（base）的次数。',
  forms }, null, 1)}\n`)
const leads = Object.entries(forms).filter(([, item]) => item.judged.base > item.judged.own).map(([form]) => form)
console.log(`form-bases：${Object.keys(forms).length} 个词形，原形在前 ${leads.length} 个：${leads.join('、')}`)
