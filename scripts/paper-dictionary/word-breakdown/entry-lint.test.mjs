// 升词条共性检查（entry-lint.mjs）：规则本身 + 已提交的全部 indexTier 词条都要过（防回归）。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ipaDerivedProblems, ipaProblems, readingProblems, isCausativePair, isSameGlossPair, lintPromotedEntry, otherGlossEntries, participleSenseProblems, phraseVariantProblems, senseLedgerProblems, sensePairProblems, sensitiveSenseProblems, spacedSpellingProblems, spellingVariantPairs, verbFormProblems, phraseTwinProblems, phraseTwins } from './entry-lint.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const dataDir = path.join(root, 'server/paper-dictionary/otter-data')
const entriesDir = path.join(dataDir, 'entries')
const rules = (entry, options) => lintPromotedEntry(entry, options).map(problem => problem.rule)
const senseOrder = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/promotion-sense-order.json'), 'utf8')).words
const entry = (headword, uk, us, forms = []) => ({ entryId: `w:${headword}`, headword, kind: 'word', indexTier: 'derived',
  pronunciations: [{ pronunciationId: `w:${headword}#p-main`, ipa: { uk, us } }], forms })

test('each rule catches the error it was written for', () => {
  assert.deepEqual(rules(entry('cross-country', '/krɒsˈkʌntrɪ; (?@) ˌkrɔːs-/', '/ˌkrɔːsˈkʌntri/')), ['ipaJunk'])
  assert.deepEqual(rules(entry('notably', '/ˈnəjtbəli/', '/ˈnoʊtəbli/')), ['ipaJunk'])
  assert.deepEqual(rules(entry('mispronunciation', '/ˈmɪsprə/', '/ˌmɪsprəˌnʌnsiˈeɪʃn/')), ['ipaTruncated'])
  assert.deepEqual(rules(entry('overcharge', '/ˌəʊvəˈtʃɑːdʒ/', '/ˌoʊvəˈtʃɑːdʒ/')), ['usRhotic'])
  assert.deepEqual(rules(entry('beloved', '/bɪˈlʌvd/', '/bɪˈlʌvd/', [{ form: 'beloveder', tags: ['comparative'] }])), ['oddDegree'])
  assert.deepEqual(rules(entry('overcharge', '/ˌəʊvəˈtʃɑːdʒ/', '/ˌoʊvərˈtʃɑːrdʒ/')), [])
  assert.deepEqual(rules(entry('rainfall', '/ˈreɪnfɔːl/', '/ˈreɪnfɔːl/')), [])
  const empower = { ...entry('empower', '/ɪmˈpaʊə/', '/ɪmˈpaʊər/'), senses: [{ senseId: 'w:empower#s2', pos: 'v.' }, { senseId: 'w:empower#s1', pos: 'v.' }] }
  assert.deepEqual(rules(empower), ['senseOrder'])
  assert.deepEqual(rules(empower, { senseOrder: { empower: { order: ['w:empower#s2'] } } }), [])
  assert.deepEqual(rules({ ...empower, senses: [{ senseId: 'w:x#s3', pos: 'n.' }, { senseId: 'w:x#s1', pos: 'v.' }] }), [])
  const colourful = { entryId: 'w:colourful', headword: 'colourful', kind: 'word', indexTier: 'derived' }
  const colorful = { entryId: 'w:colorful', headword: 'colorful', kind: 'word', indexTier: 'opaque' }
  assert.deepEqual(spellingVariantPairs([colourful, colorful]), [['w:colourful', 'w:colorful']])
  // 挂了变体也不够：两条都还在，判义就可能挂到旧的那条上。
  assert.deepEqual(spellingVariantPairs([{ ...colourful, variants: ['colorful'] }, colorful]), [['w:colourful', 'w:colorful']])
  assert.deepEqual(spellingVariantPairs([colourful, colorful], new Set(['w:colorful'])), [])
  const pair = (a, b, kind = 'word') => [{ entryId: `w:${a}`, headword: a, kind: 'word' }, { entryId: `w:${b}`, headword: b, kind }]
  for (const [a, b] of [['traveller', 'traveler'], ['skilful', 'skillful'], ['non-stop', 'nonstop'], ['backward', 'backwards'], ['centre', 'center'], ['organise', 'organize'], ['grey', 'gray']]) {
    assert.equal(spellingVariantPairs(pair(a, b)).length, 1, `${a}/${b}`)
  }
  for (const [a, b] of [['later', 'latter'], ['desert', 'dessert'], ['for', 'four'], ['need', 'net'], ['advice', 'advise']]) assert.deepEqual(spellingVariantPairs(pair(a, b)), [], `${a}/${b}`)
  // 带空格的短语和单词：互相指了才放行。
  const [cellphone, cell] = pair('cellphone', 'cell phone', 'phrase')
  assert.equal(spellingVariantPairs([cellphone, cell]).length, 1)
  assert.equal(spellingVariantPairs([{ ...cellphone, relatedPhrases: [cell.entryId] }, cell]).length, 1)
  assert.deepEqual(spellingVariantPairs([{ ...cellphone, relatedPhrases: [cell.entryId] }, { ...cell, relatedPhrases: [cellphone.entryId] }]), [])
  assert.deepEqual(spellingVariantPairs(pair('check', 'cheque')), [])
  // 短语的写法里又列了另有词条的单词，卷里一处就挂两条。
  const shortList = { entryId: 'w:short-list', headword: 'short list', kind: 'phrase', variants: ['shortlist'] }
  const shortlist = { entryId: 'w:shortlist', headword: 'shortlist', kind: 'word' }
  assert.equal(phraseVariantProblems([shortList, shortlist]).length, 1)
  assert.deepEqual(phraseVariantProblems([{ ...shortList, variants: [] }, shortlist]), [])
})

test('every committed promoted entry passes, and no two spellings of one word stand unmerged', () => {
  const entries = readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8')))
  const redirected = new Set(Object.keys(JSON.parse(readFileSync(path.join(dataDir, 'entry-redirects.json'), 'utf8')).redirects))
  const promoted = entries.filter(item => item.indexTier && !redirected.has(item.entryId))
  assert.ok(promoted.length > 2000, `promoted entries: ${promoted.length}`)
  const bad = promoted.flatMap(item => lintPromotedEntry(item, { senseOrder }).map(problem => `${item.headword} ${problem.rule} ${problem.detail}`))
  assert.deepEqual(bad, [])
  assert.deepEqual(spellingVariantPairs(entries, redirected), [])
  assert.deepEqual(phraseVariantProblems(entries, redirected), [])
  // 已提交义项的 id 只增不改，新义项也要进账本（apply-entry-fixes.mjs 维护）。
  const ledger = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/promoted-sense-ids.json'), 'utf8')).entries
  const moves = JSON.parse(readFileSync(path.join(dataDir, 'sense-moves.json'), 'utf8')).moves
  assert.deepEqual(senseLedgerProblems(entries, ledger, redirected, moves), [])
  const missing = promoted.flatMap(item => item.senses.filter(sense => !ledger[item.entryId]?.[sense.senseId]).map(sense => sense.senseId))
  assert.deepEqual(missing, [], '新义项没进 promoted-sense-ids.json：跑 apply-entry-fixes.mjs')
})

test('a renumbered sense id is caught', () => {
  const live = { entryId: 'w:empower', senses: [{ senseId: 'w:empower#s1', pos: 'v.' }, { senseId: 'w:empower#s2', pos: 'v.' }] }
  const ledger = { 'w:empower': { 'w:empower#s1': 'v.', 'w:empower#s2': 'v.', 'w:empower#s3': 'n.' } }
  assert.deepEqual(senseLedgerProblems([live], ledger), ['w:empower#s3 不见了'])
  assert.deepEqual(senseLedgerProblems([live], ledger, new Set(), { 'w:empower#s3': 'w:empower#s2' }), [])
  assert.deepEqual(senseLedgerProblems([live], ledger, new Set(), { 'w:empower#s2': 'w:empower#s1', 'w:empower#s3': null }), ['w:empower#s2 已在 sense-moves 撤下，又被用了'])
  assert.deepEqual(senseLedgerProblems([{ ...live, senses: [{ senseId: 'w:empower#s1', pos: 'n.' }] }], { 'w:empower': { 'w:empower#s1': 'v.' } }), ['w:empower#s1 词性 v. → n.'])
})

const registry = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/promotion-sense-pairs.json'), 'utf8'))

test('a same-POS sense pair needs a registered difference, and 使X／X verb pairs are caught', () => {
  const s = (n, pos, glossZh) => ({ senseId: `w:sample#s${n}`, pos, glossZh })
  const sample = { entryId: 'w:sample', headword: 'sample', indexTier: 'derived', senses: [s(1, 'n.', '甲'), s(2, 'n.', '乙'), s(3, 'v.', '丙')] }
  const found = extra => sensePairProblems(sample, extra).map(problem => problem.rule)
  const examples = { 'w:sample#s1': 'One sample is here.', 'w:sample#s2': 'Samples were free.' }
  assert.deepEqual(found({}), ['sensePair'])
  assert.deepEqual(found({ baseline: { 'w:sample': ['s1/s2'] } }), [])
  assert.deepEqual(found({ pending: { 'w:sample': ['s1/s2'] } }), [])
  assert.deepEqual(found({ judged: { 'w:sample': { 's1/s2': { examples, swap: '互换后不通' } } } }), [])
  // 光写一句说明、缺例句、例句没用到这个词，都不放行。
  for (const record of [{ swap: '有区别' }, { examples }, { examples: { ...examples, 'w:sample#s2': '' }, swap: 'x' }, { examples: { ...examples, 'w:sample#s2': 'No such word.' }, swap: 'x' }]) {
    assert.deepEqual(found({ judged: { 'w:sample': { 's1/s2': record } } }), ['sensePair'])
  }
  for (const [a, b] of [['使变深', '变深'], ['使变锋利；使更尖锐', '变得锋利；变得更尖锐'], ['爆炸', '使爆炸']]) assert.ok(isCausativePair(s(1, 'v.', a), s(2, 'v.', b)), `${a}／${b}`)
  assert.ok(!isCausativePair(s(1, 'v.', '（使）变深'), s(2, 'v.', '变宽')))
  const listed = { entryId: 'w:worry', headword: 'worry', senses: [s(1, 'v.', '担心'), s(2, 'v.', '使担心')] }
  assert.deepEqual(sensePairProblems(listed, {}).map(problem => problem.rule), ['causativePair'])
  assert.deepEqual(sensePairProblems(listed, { causative: { 'w:worry': { 's1/s2': '主语不同' } } }), [])
})

test('two glosses that match once brackets and 使 are dropped are caught', () => {
  const s = (n, pos, glossZh) => ({ senseId: `w:read#s${n}`, pos, glossZh })
  for (const [pos, a, b] of [['v.', '阅读', '阅读（过去时或过去分词）'], ['短语', '使（症状）消退', '（症状、皮疹等）消退'], ['v.', '（使）增长；提高', '提高；增长'], ['pron.', '她', '她（拟人指船等）']]) assert.ok(isSameGlossPair(s(1, pos, a), s(2, pos, b)), `${a}／${b}`)
  assert.ok(!isSameGlossPair(s(1, 'n.', '阅读'), s(2, 'v.', '阅读')))
  assert.ok(!isSameGlossPair(s(1, 'v.', '阅读'), s(2, 'v.', '朗读')))
  assert.ok(!isSameGlossPair(s(1, '助词', '（引出不定式）'), s(2, '助词', '（表示目的）')))
  // 老词条（没升过的）也查；登记理由才放行。
  const read = { entryId: 'w:read', headword: 'read', senses: [s(1, 'v.', '阅读'), s(2, 'v.', '阅读（过去时）')] }
  assert.deepEqual(sensePairProblems(read, {}).map(problem => problem.rule), ['sameGloss'])
  assert.deepEqual(sensePairProblems(read, { sameGloss: { 'w:read': { 's1/s2': '' } } }).map(problem => problem.rule), ['sameGloss'])
  assert.deepEqual(sensePairProblems(read, { sameGloss: { 'w:read': { 's1/s2': '理由' } } }), [])
  assert.deepEqual(sensePairProblems(read, { pending: { 'w:read': ['s1/s2'] } }), [])
})

test('every live word entry passes the sense-pair check, and no applied merge lingers in pending', () => {
  const redirected = new Set(Object.keys(JSON.parse(readFileSync(path.join(dataDir, 'entry-redirects.json'), 'utf8')).redirects))
  const live = readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8'))).filter(item => !redirected.has(item.entryId))
  assert.deepEqual(live.flatMap(item => sensePairProblems(item, registry).map(problem => `${problem.rule} ${problem.detail}`)), [])
  const ids = new Set(live.flatMap(item => item.senses.map(sense => sense.senseId)))
  const stale = Object.entries(registry.pending).flatMap(([id, pairs]) => pairs.filter(pair => pair.split('/').some(short => !ids.has(`${id}#${short}`))).map(pair => `${id} ${pair}`))
  assert.deepEqual(stale, [], '已套用的合并要从 pending 删掉')
  const byId = new Map(live.map(item => [item.entryId, item]))
  const unused = Object.entries(registry.sameGloss).flatMap(([id, pairs]) => Object.keys(pairs).filter(pair => {
    const [a, b] = pair.split('/').map(short => byId.get(id)?.senses.find(sense => sense.senseId === `${id}#${short}`))
    return !a || !b || !isSameGlossPair(a, b)
  }).map(pair => `${id} ${pair}`))
  assert.deepEqual(unused, [], 'sameGloss 里不用再登记的要删掉')
})

const liveEntries = () => {
  const redirected = new Set(Object.keys(JSON.parse(readFileSync(path.join(dataDir, 'entry-redirects.json'), 'utf8')).redirects))
  return readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8'))).filter(item => !redirected.has(item.entryId))
}

test('a verb entry without a single inflection is caught, and exemptions do not go stale', () => {
  const verb = (forms, pos = 'v.') => ({ entryId: 'w:entitle', headword: 'entitle', kind: 'word', senses: [{ pos }], forms })
  assert.equal(verbFormProblems([verb([])]).length, 1)
  assert.equal(verbFormProblems([verb([{ form: 'entitles', tags: ['plural'] }])]).length, 1)
  assert.deepEqual(verbFormProblems([verb([{ form: 'entitled', tags: ['participle', 'past'] }])]), [])
  assert.deepEqual(verbFormProblems([verb([], 'n.')]), [])
  assert.deepEqual(verbFormProblems([verb([])], { entitle: '理由' }), [])
  assert.equal(verbFormProblems([verb([{ form: 'entitled', tags: ['past'] }])], { entitle: '理由' }).length, 1)
  const exemptions = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/verb-form-exemptions.json'), 'utf8')).words
  assert.deepEqual(verbFormProblems(liveEntries(), exemptions), [])
})

test('a spaced spelling on a word entry needs its own phrase entry, linked both ways', () => {
  const ai = { entryId: 'w:ai', headword: 'AI', kind: 'word', variants: ['artificial intelligence'], relatedPhrases: ['w:artificial-intelligence'] }
  const phrase = { entryId: 'w:artificial-intelligence', headword: 'artificial intelligence', kind: 'phrase', relatedPhrases: ['w:ai'] }
  assert.equal(spacedSpellingProblems([ai]).length, 1)
  assert.equal(spacedSpellingProblems([ai, { ...phrase, relatedPhrases: [] }]).length, 1)
  assert.deepEqual(spacedSpellingProblems([ai, phrase]), [])
  assert.deepEqual(spacedSpellingProblems([{ entryId: 'w:down', headword: 'down', kind: 'word', forms: [{ form: 'farther down', tags: ['comparative'] }] }]), [])
  assert.deepEqual(spacedSpellingProblems(liveEntries()), [])
})

test('a sense only one participle has gets its own headword (heated 激烈的), not a line under the base', () => {
  const entry = sense => ({ headword: 'heat', forms: [{ form: 'heated', tags: ['participle', 'past'] }], senses: [{ senseId: 'w:heat#s8', pos: 'adj.', ...sense }] })
  const examples = [{ text: 'A heated debate.', target: { start: 2, end: 8 } }]
  assert.equal(participleSenseProblems(entry({ examples })).length, 1)
  assert.equal(participleSenseProblems(entry({ examples, form: 'heated' })).length, 1)
  assert.equal(participleSenseProblems(entry({ examples, pos: 'n.' })).length, 1)
  assert.deepEqual(participleSenseProblems(entry({ examples, form: 'heated' }), { 'w:heat#s8': '理由' }), [])
  assert.deepEqual(participleSenseProblems(entry({ examples: [...examples, { text: 'A heat wave.', target: { start: 2, end: 6 } }] })), [])
  // heated water 是单纯屈折，动词义留在原形。
  assert.deepEqual(participleSenseProblems(entry({ examples, pos: 'v.' })), [])

  const { words, stay } = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/form-splits.json'), 'utf8'))
  const live = liveEntries()
  assert.deepEqual(live.flatMap(item => participleSenseProblems(item, stay)), [])
  const byId = new Map(live.map(item => [item.entryId, item]))
  const senses = new Set(live.flatMap(item => item.senses.map(sense => sense.senseId)))
  assert.deepEqual(Object.keys(stay).filter(id => !senses.has(id)), [], 'stay 里登记的义项已经不在了，删掉这一行')
  // 分出来的词条都在，旧义项没有回到原形下。
  assert.deepEqual(Object.entries(words).filter(([word, row]) => byId.get(row.entryId ?? `w:${word}`)?.headword !== word || row.senses.some(sense => !sense.keep && sense.from.some(id => senses.has(id)))).map(([word]) => word), [])
})

test('one phrase does not get two entries: 去掉 sb、冠词、开头的 be 后一样的要合并或写明理由', () => {
  const phrase = (id, headword, variants = []) => ({ entryId: `w:${id}`, headword, variants, kind: 'phrase' })
  const big = phrase('big-deal', 'big deal')
  for (const other of [phrase('a-big-deal', 'a big deal'), phrase('be-a-big-deal', 'be a big deal'), phrase('x', 'the big deal (sb)'), phrase('y', 'major thing', ['a big deal'])]) {
    assert.deepEqual(phraseTwins([big, other]), [[big.entryId, other.entryId].sort().join('/')], other.headword)
  }
  assert.deepEqual(phraseTwins([big, phrase('big-day', 'big day')]), [])
  assert.equal(phraseTwins([phrase('by-oneself', 'by oneself'), phrase('by-herself', 'by herself'), phrase('b3', 'by themselves')]).length, 3)
  assert.deepEqual(phraseTwins([phrase('name-after', 'name sb/sth after sb/sth'), phrase('n2', 'name … after …')]).length, 1)
  // 并好的不算；再立一条和并掉的旧写法一样的，照样报。
  const redirects = { 'w:a-big-deal': { to: 'w:big-deal', match: true } }
  assert.deepEqual(phraseTwins([big, phrase('a-big-deal', 'a big deal')], redirects), [])
  assert.equal(phraseTwins([phrase('used-to', 'used to'), phrase('old', 'get accustomed to'), phrase('new', 'get accustomed to sth')], { 'w:old': { to: 'w:used-to' } }).length, 1)
  assert.equal(phraseTwinProblems([big, phrase('a-big-deal', 'a big deal')], {}, { 'w:a-big-deal/w:big-deal': ' ' }).length, 1)
  assert.deepEqual(phraseTwinProblems([big, phrase('a-big-deal', 'a big deal')], {}, { 'w:a-big-deal/w:big-deal': '理由' }), [])
  assert.equal(phraseTwinProblems([big], {}, { 'w:a-big-deal/w:big-deal': '理由' }).length, 1)
  const { redirects: live } = JSON.parse(readFileSync(path.join(dataDir, 'entry-redirects.json'), 'utf8'))
  const all = readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8')))
  const { pairs } = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/phrase-twins.json'), 'utf8'))
  assert.deepEqual(phraseTwinProblems(all, live, pairs), [])
})

test('a sense about sex or drugs is caught unless a reason is written down', () => {
  const entry = (glossZh, note) => ({ entryId: 'w:old-hat', senses: [{ senseId: 'w:old-hat#s2', glossZh, note }] })
  assert.equal(sensitiveSenseProblems([entry('性交')], {}).length, 1)
  assert.equal(sensitiveSenseProblems([entry('自找麻烦', '北美粗俗俚语。')], {}).length, 1)
  assert.equal(sensitiveSenseProblems([entry('性交')], { 'w:old-hat#s2': '' }).length, 1)
  assert.deepEqual(sensitiveSenseProblems([entry('性交')], { 'w:old-hat#s2': '理由' }), [])
  for (const fine of ['陈旧过时的事物', '强调情况逐步变化', '多维线性关系', '惹上大麻烦', '骄奢淫逸的']) assert.deepEqual(sensitiveSenseProblems([entry(fine)], {}), [])
  assert.equal(sensitiveSenseProblems([entry('陈旧过时的事物')], { 'w:old-hat#s2': '理由' }).length, 1)
  const allowed = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/sensitive-senses.json'), 'utf8')).senses
  const words = file => JSON.parse(readFileSync(path.join(dataDir, file), 'utf8'))
  const others = otherGlossEntries(words('extra-entries.json').entries, words('word-breakdowns.json').words)
  assert.equal(sensitiveSenseProblems(otherGlossEntries({ 'x:tart': { glosses: [{ zh: '果馅饼, 妓女' }] } }, { willy: { senses: [{ zh: '阴茎' }] } }), {}).length, 2)
  assert.deepEqual(sensitiveSenseProblems([...liveEntries(), ...others], allowed), [])
})

test('word pronunciations are complete, in the one house notation, and agree between accents', () => {
  const found = (word, uk, us, differences) => ipaProblems(entry(word, uk, us), differences).map(problem => problem.rule)
  assert.deepEqual(ipaProblems({ headword: 'follow-up', kind: 'word', pronunciations: [] }).map(problem => problem.rule), ['ipaMissing'])
  assert.deepEqual(found('table', '/ˈteɪbəl/', null), ['ipaMissing'])
  for (const [word, uk, us] of [['ago', '/əˈɡəʊ/', '/əˈɡəʊ/'], ['nation', '/ˈneɪʃn/', '/ˈneɪʃn/'], ['mindset', '/ˈmaɪndˌset/', '/ˈmaɪndset/'], ['mere', '/ˈmɪə/', '/mɪr/'], ['blackbird', '/ˈblakbəːd/', '/ˈblækbɜːrd/'],
    ['ability', '/əˈbɪlɪti/', '/əˈbɪləti/'], ['pavement', '/ˈpeɪvmnt/', '/ˈpeɪvmnt/'], ['familiarity', '/fəˌmɪliˈærətiː/', '/fəˌmɪliˈerətiː/'], ['reopen', '/riːˈəʊpən/', '/riːˈoʊpən/'],
    ['typically', '/ˈtɪpɪkəli/', '/ˈtɪpɪkəli/']]) assert.ok(found(word, uk, us).includes('ipaNotation'), word)
  // (r)、多余的主重音、没标重音。
  assert.ok(found('border', '/ˈbɔːdə(r)/', '/ˈbɔːrdər/').includes('ipaJunk'))
  assert.ok(found('nationwide', '/ˈneɪʃənˈwaɪd/', '/ˌneɪʃənˈwaɪd/').includes('ipaStress'))
  assert.ok(found('mainland', '/meɪnlænd/', '/ˈmeɪnlænd/').includes('ipaStress'))
  // 一边丢音、重音记错：和另一边对不上。真有差别的登记了才放行。
  assert.deepEqual(found('long-standing', '/ˌlɒŋ ˈstædɪŋ/', '/ˌlɔːŋ ˈstændɪŋ/'), ['ipaAccents'])
  assert.deepEqual(found('donate', '/dəʊˈneɪt/', '/ˈdoʊneɪt/'), ['ipaAccents'])
  assert.deepEqual(found('donate', '/dəʊˈneɪt/', '/ˈdoʊneɪt/', { donate: '重音不同' }), [])
  assert.deepEqual(found('flexibility', '/ˌfleksəˈbɪləti/', '/ˌfleksəˈbɪləti/'), [])

  // 美音 ɜː 后面要有 r；拼音词除外。
  assert.ok(found('preservative', '/prɪˈzɜːvətɪv/', '/prɪˈzɜːvətɪv/').includes('usRhotic'))
  // 派生词和词根对不上：surprisingly 丢了 r；弱读元音写法不同不算。
  const pair = (...items) => ipaDerivedProblems(items.map(([word, uk, us]) => ({ ...entry(word, uk, us), headword: word, kind: 'word' })), { 'capable/cap': '碰巧' }).length
  assert.equal(pair(['surprising', '/səˈpraɪzɪŋ/', '/sərˈpraɪzɪŋ/'], ['surprisingly', '/səˈpraɪzɪŋli/', '/səˈpraɪzɪŋli/']), 1)
  assert.equal(pair(['definite', '/ˈdefɪnɪt/', '/ˈdefɪnɪt/'], ['definitely', '/ˈdefɪnətli/', '/ˈdefɪnətli/']), 0)
  assert.equal(pair(['cap', '/kæp/', '/kæp/'], ['capable', '/ˈkeɪpəbəl/', '/ˈkeɪpəbəl/']), 0)

  const { words: differences, derived } = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/ipa-accent-differences.json'), 'utf8'))
  const all = readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8')))
  const bad = all.flatMap(item => ipaProblems(item, differences).map(problem => `${item.headword} ${problem.rule} ${problem.detail}`))
  assert.deepEqual(bad, [], '音标：跑 apply-entry-fixes.mjs 统一写法；念法错的补 promotion-ipa-overrides.json')
  assert.deepEqual(ipaDerivedProblems(all, derived), [], '派生词和词根念法对不上：错的补 promotion-ipa-overrides.json，本来就不同的登记 ipa-accent-differences.json 的 derived')
  const headwords = new Set(all.map(item => item.headword))
  assert.deepEqual(Object.keys(differences).filter(word => !headwords.has(word)), [])
})

test('a spelling read in several ways: every sense has its reading, every reading a label', () => {
  const heteronyms = JSON.parse(readFileSync(path.join(root, 'scripts/paper-dictionary/word-breakdown/heteronyms.json'), 'utf8'))
  const one = [{ pronunciationId: 'w:resume#p-main', ipa: { uk: '/rɪˈzjuːm/', us: '/rɪˈzuːm/' } }]
  const two = [{ ...one[0], label: '动词' }, { pronunciationId: 'w:resume#p-noun', ipa: { uk: '/ˈrezjumeɪ/', us: '/ˈrezəmeɪ/' }, label: '名词' }]
  const senses = [{ senseId: 'w:resume#s1', pos: 'v.', pronunciationId: 'w:resume#p-main' }, { senseId: 'w:resume#s2', pos: 'n.', pronunciationId: 'w:resume#p-noun' }]
  const found = item => readingProblems({ headword: 'resume', kind: 'word', senses, ...item }, heteronyms).map(problem => problem.rule)
  assert.deepEqual(found({ pronunciations: one }), ['readingMissing'])
  assert.deepEqual(found({ pronunciations: two }), [])
  assert.deepEqual(found({ pronunciations: two, senses: [...senses, { senseId: 'w:resume#s3', pos: 'n.' }] }), ['senseReading'])
  assert.deepEqual(found({ pronunciations: [{ ...two[0], label: undefined }, two[1]] }), ['readingLabel'])

  const all = readdirSync(entriesDir).filter(file => file.startsWith('w-')).map(file => JSON.parse(readFileSync(path.join(entriesDir, file), 'utf8')))
  assert.deepEqual(all.flatMap(item => readingProblems(item, heteronyms).map(problem => `${item.headword} ${problem.rule} ${problem.detail}`)), [], '补读音、挂义项或写 label；确实同音的登记 heteronyms.json 的 same')
  const headwords = new Set(all.map(item => item.headword))
  assert.deepEqual(Object.keys(heteronyms.same).filter(word => !heteronyms.words.includes(word) || !headwords.has(word)), [])
})
