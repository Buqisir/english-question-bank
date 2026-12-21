// 同形词表（otter-data/shared-forms.json）：一个词形既是某词条的词头、又是别的词条的词形时，
// 出现索引里由谁认领。forms 里的词形两边都作候选（歧义组，判义时定词条）；exclusive 里的仍由
// 同形词头独占。这和 otter-entry-overrides.json 的 excludedForms 不同：excludedForms 把词形从
// 词条里删掉（词条卡、查词都跟着变），这里只管出现索引。2026-12-10 线程「提速判义并收录超纲词」。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isStandardSearchForm } from './store.mjs'

export function sharedFormsPath(rootDir) {
  return path.join(rootDir, 'server', 'paper-dictionary', 'otter-data', 'shared-forms.json')
}

export function readSharedForms(rootDir) {
  const { forms = {}, exclusive = {} } = JSON.parse(readFileSync(sharedFormsPath(rootDir), 'utf8'))
  return { forms: new Map(Object.entries(forms)), exclusive: new Map(Object.entries(exclusive)) }
}

// 并进别的词条的源（entry-redirects.json，colorful→colourful）不参与匹配，也就不算同形。
const indexedWord = entry => entry.kind !== 'phrase' && !entry.redirectTo && ((entry.lists ?? []).some(list => list === '3000' || list === '3100') || entry.curriculumRoot === true
  || Boolean(entry.indexTier))

// Every headword that is also a standard form of another indexed word entry, with the entries that claim it.
export function findHomographs(entries) {
  const claims = new Map()
  for (const entry of entries.values()) {
    if (!indexedWord(entry)) continue
    const forms = [...(entry.variants ?? []), ...(entry.forms ?? []).filter(({ tags }) => isStandardSearchForm(tags))
      .map(({ form }) => form)]
    for (const form of forms) {
      const key = form.toLowerCase()
      if (!claims.has(key)) claims.set(key, new Set())
      claims.get(key).add(entry.entryId)
    }
  }
  const homographs = new Map()
  for (const entry of entries.values()) {
    if (!indexedWord(entry)) continue
    const key = entry.headword.toLowerCase()
    const others = [...claims.get(key) ?? []].filter(id => id !== entry.entryId).sort()
    if (others.length) homographs.set(key, [entry.entryId, ...others])
  }
  return homographs
}

// Problems that keep the two tables complete and consistent with the entry data.
export function sharedFormProblems(entries, { forms, exclusive }) {
  const problems = []
  const homographs = findHomographs(entries)
  for (const [form, ids] of homographs) {
    if (!forms.has(form) && !exclusive.has(form)) problems.push(`同形词 ${form}（${ids.join('、')}）不在 shared-forms.json 的 forms 或 exclusive 里`)
    if (forms.has(form) && exclusive.has(form)) problems.push(`同形词 ${form} 同时在 forms 和 exclusive 里`)
  }
  for (const [form, ids] of forms) {
    if (!homographs.has(form)) problems.push(`shared-forms.json 的 ${form} 已不是同形词`)
    for (const id of ids) if (!entries.has(id)) problems.push(`shared-forms.json 的 ${form} 指向不存在的词条 ${id}`)
  }
  for (const form of exclusive.keys()) if (!homographs.has(form)) problems.push(`exclusive 的 ${form} 已不是同形词`)
  return problems
}
