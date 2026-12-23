// 同形词表（otter-data/shared-forms.json）：一个词形既是某词条的词头、又是别的词条的词形时，
// 出现索引里由谁认领。forms 里的词形两边都作候选（歧义组，判义时定词条）；exclusive 里的仍由
// 同形词头独占。sole 里的只归列出的那一个词条（happening 归 happen，ads 归 w:ad）；contested 里的不是任何词条的词头，
// 却是两个词条的词形（lives、leaves），两边都作候选，登记在这里表示看过、不是误标。pointed 按写法和前后文直接归一个词条（LED、No. 5、a saw），先于前四张表。这和 otter-entry-overrides.json 的 excludedForms 不同：excludedForms 把词形从
// 词条里删掉（词条卡、查词都跟着变），这里只管出现索引。2026-12-10 线程「提速判义并收录超纲词」。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isStandardSearchForm } from './store.mjs'

export function sharedFormsPath(rootDir) {
  return path.join(rootDir, 'server', 'paper-dictionary', 'otter-data', 'shared-forms.json')
}

export function readSharedForms(rootDir) {
  const { forms = {}, exclusive = {}, sole = {}, contested = {}, pointed = [] } = JSON.parse(readFileSync(sharedFormsPath(rootDir), 'utf8'))
  const table = rows => new Map(Object.entries(rows))
  return { forms: table(forms), exclusive: table(exclusive), sole: table(sole), contested: table(contested), pointed }
}

// 并进别的词条的源（entry-redirects.json，colorful→colourful）不参与匹配，也就不算同形。
const indexedWord = entry => entry.kind !== 'phrase' && !entry.redirectTo && ((entry.lists ?? []).some(list => list === '3000' || list === '3100') || entry.curriculumRoot === true
  || Boolean(entry.indexTier))

const formClaims = entries => {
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
  return claims
}

// Every form two or more indexed word entries share while none of them has it as headword (lives, leaves, bases).
export function findContestedForms(entries) {
  const claims = formClaims(entries)
  for (const entry of entries.values()) if (indexedWord(entry)) claims.delete(entry.headword.toLowerCase())
  return new Map([...claims].filter(([, ids]) => ids.size > 1).map(([form, ids]) => [form, [...ids].sort()]))
}

// Every headword that is also a standard form of another indexed word entry, with the entries that claim it.
export function findHomographs(entries) {
  const claims = formClaims(entries)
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
export function sharedFormProblems(entries, { forms, exclusive, sole = new Map(), contested = new Map(), pointed = [] }) {
  const problems = []
  const homographs = findHomographs(entries)
  const rivals = findContestedForms(entries)
  const tables = { forms, exclusive, sole, contested }
  const listedIn = form => Object.keys(tables).filter(name => tables[name].has(form))
  for (const [form, ids] of homographs) {
    if (!listedIn(form).length) problems.push(`同形词 ${form}（${ids.join('、')}）不在 shared-forms.json 的 forms 或 exclusive 里`)
  }
  // 两个词条共有、又都不是词头的词形：多半是认错的变形（ski 的 skies、bee 的 been）。
  for (const [form, ids] of rivals) {
    if (!listedIn(form).length) problems.push(`词形 ${form} 同时属于 ${ids.join('、')}：认错的写进 otter-entry-overrides.json 的 excludedForms，都对的登记进 contested，只该归一个的登记进 sole`)
  }
  for (const [name, table] of Object.entries(tables)) {
    for (const [form, ids] of table) {
      if (listedIn(form).length > 1 && listedIn(form)[0] === name) problems.push(`同形词 ${form} 同时在 ${listedIn(form).join(' 和 ')} 里`)
      const all = name === 'contested' ? rivals.get(form) : homographs.get(form) ?? (name === 'sole' ? rivals.get(form) : undefined)
      if (!all) problems.push(`${name} 的 ${form} 已不是同形词`)
      else if (name === 'sole' && !(ids.length === 1 && all.includes(ids[0]))) problems.push(`sole 的 ${form} 要写一个、且是 ${all.join('、')} 里的`)
      for (const id of ids) if (!entries.has(id)) problems.push(`shared-forms.json 的 ${form} 指向不存在的词条 ${id}`)
    }
  }
  // pointed：词条要在索引里、写法不重复给两条、条件里要有 ¶（词本身的位置）且是能编译的正则。
  const surfaces = new Set()
  for (const row of pointed) {
    const entry = entries.get(row.entry)
    if (!entry || !indexedWord(entry)) problems.push(`pointed 的 ${row.entry} 不是出现索引里的单词词条`)
    if (!row.surfaces?.length) problems.push(`pointed 的 ${row.entry} 没写 surfaces`)
    for (const surface of row.surfaces ?? []) {
      if (surfaces.has(surface)) problems.push(`pointed 的写法 ${surface} 给了两个词条`)
      surfaces.add(surface)
    }
    if (row.when !== undefined && !row.when.length) problems.push(`pointed 的 ${row.entry} 的 when 是空的`)
    for (const source of row.when ?? []) {
      if (!source.includes('¶')) problems.push(`pointed 的 ${row.entry} 有一条条件没写 ¶：${source}`)
      try { new RegExp(source, 'u') } catch { problems.push(`pointed 的 ${row.entry} 有一条条件不是正则：${source}`) }
    }
  }
  return problems
}
