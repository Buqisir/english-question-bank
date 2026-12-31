// 过生词用的两本词表（高考 3000 词、万唯中考词表）→ 新录音（BUB-785）。词表里的词有自己的编号，和词典的读音编号不是一回事，
// 这里按词头找到词典的词条；有几种读音的，挑和词表印的音标一致的那种。结果随 build-word-audio.mjs 写进 server/vocabulary/program-audio.json。
import { houseIpa } from '../../shared/paper-dictionary/ipaNotation.mjs'
import { gaokaoHeadwordVariants } from '../../server/paper-dictionary/gaokao.mjs'
import { SIDES, audioIdOf, readJson, sideOf } from './ledger.mjs'

const ROOT = new URL('../../', import.meta.url)
export const PROGRAM_FILE = new URL('server/vocabulary/program-audio.json', ROOT)
const read = file => readJson(new URL(file, ROOT))

// 源表的断字、写法找不到词条的。
const ENTRY_OF = { 'de-fense': 'defence', 'ought to': 'ought to do sth' }
// 词表印的音标和哪一种读音都不完全一样的，逐个看词性定的。
const READING_OF = {
  'gaokao-frequency-0978-us-u-s': 'w:us#p-country', 'gaokao-frequency-1112-transport': 'w:transport#p-main',
  'gaokao-frequency-1372-separate': 'w:separate#p-main', 'gaokao-frequency-2739-ad-a-d': 'w:ad#p-main',
  // 印的英音像形容词、美音像名词，教的是「地铁」。
  'wanwei-basic-1172-underground': 'w:underground#p-noun',
}
// 「a / an」教的是冠词，两个都放弱读。a 有几种读音，指明用哪种；an 归在 a 的词条下、没有自己的编号，按音标挑录音，
// 不拿重读的 an 配弱读的 a，也不能挂到 a 上（点 a 会念 an）。
const PAIR_READING = { a: 'w:a#p-main' }
const PAIR_IPA = { an: '/ən/' }
const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’‘]/gu, "'").replace(/[. ]/gu, '')

const bare = text => text.replace(/\(to\)/u, 'to').replace(/\s*\(.*$/u, '')

/** 两本词表的词：{ id, texts（先试前面的写法）, ipa: { uk, us } }。 */
export function programWords() {
  const vocabulary = name => read(`server/vocabulary-data/${name}`).entries
  const reviewed = new Map(vocabulary('gaokao-frequency-learning-reviewed-v1.json').map(item => [item.entryId, item.phonetics]))
  const spoken = new Map(vocabulary('gaokao-frequency-full-american-audio-manifest-v1.json').map(item => [item.entryId, item.text]))
  const gaokao = vocabulary('gaokao-frequency-source-content-v1.json').map(({ entryId, headword }) => {
    const text = spoken.get(entryId) ?? headword
    return { id: entryId, texts: [text, ...gaokaoHeadwordVariants(text).map(({ cased }) => cased)], ipa: { uk: reviewed.get(entryId)?.british, us: reviewed.get(entryId)?.american } }
  })
  const wanwei = vocabulary('wanwei-american-phonetics-v1.json').map(({ entryId, headword, sourcePhonetic, phonetic }) => ({
    id: entryId,
    // 「leaf (pl. leaves)」念 leaf；「actor / actress」是两个词，两条新录音接成一条（pairs.mjs）。
    texts: headword.includes(' / ') ? [] : [bare(headword)],
    pair: headword.includes(' / ') ? bare(headword).split(' / ') : null,
    ipa: { uk: sourcePhonetic, us: phonetic },
  }))
  return [...gaokao, ...wanwei]
}

/** 一条里有两个词的，编号写成「头一个-第二个」。
 * → { table: { 词表编号: [英, 美] }, missing: [没有新录音的] }。一侧没有新录音是 null，那一侧还放旧的。 */
export function buildProgramAudio({ words, entries, table, rows }) {
  const byText = new Map(), byVariant = new Map(), recorded = new Map()
  const put = (map, text, value) => map.set(text, [...(map.get(text) ?? []), value])
  for (const entry of entries.values()) {
    put(byText, plain(entry.headword), entry)
    for (const variant of entry.variants ?? []) put(byVariant, plain(variant), entry)
  }
  for (const row of rows) {
    if (row.review === 'held') continue
    recorded.set(`${row.text} ${sideOf(row.accent)}`, audioIdOf(row.sha256))
    recorded.set(`${row.text} ${sideOf(row.accent)} ${row.ipa}`, audioIdOf(row.sha256))
  }
  const out = {}, missing = []
  for (const { id, texts, ipa, pair } of words) {
    if (pair) {
      // 词典里没有自己词条的（an），用念它的录音；有几种读音又没指明的，分不清该放哪种，不接。
      const parts = pair.map(text => {
        if (PAIR_READING[text]) return table[PAIR_READING[text]] ?? [null, null]
        const found = byText.get(plain(text))
        if (!found) return SIDES.map(side => recorded.get(`${text} ${side}${PAIR_IPA[text] ? ` ${PAIR_IPA[text]}` : ''}`) ?? null)
        const keys = found.flatMap(entry => (entry.pronunciations ?? []).map(item => item.pronunciationId))
        return (keys.length === 1 && table[keys[0]]) || [null, null]
      })
      const ids = SIDES.map((_, at) => (parts.every(part => part[at]) ? parts.map(part => part[at]).join('-') : null))
      if (ids.some(Boolean)) out[id] = ids
      if (!ids.every(Boolean)) missing.push({ id, text: pair.join(' / '), key: null, why: `两个词没录全：${pair.filter((_, at) => !parts[at].every(Boolean)).join('、')}` })
      continue
    }
    const names = texts.map(text => ENTRY_OF[text] ?? text)
    const find = map => names.map(name => map.get(plain(name))).find(Boolean)
    let found = find(byText)
    // US 和 us、AD 和 ad：大小写也一样的优先。
    if (found?.some(({ headword }) => headword === names[0])) found = found.filter(({ headword }) => headword === names[0])
    // 词典里没有自己词条的写法（TV 归在 television 下），用念这个写法的录音。
    const direct = !found ? SIDES.map(side => recorded.get(`${texts[0]} ${side}`) ?? null) : []
    const readings = (found ?? find(byVariant) ?? []).flatMap(entry => (entry.pronunciations?.length
      ? entry.pronunciations.map(item => ({ key: item.pronunciationId, ipa: item.ipa })) : [{ key: entry.entryId, ipa: null }]))
    // 词表一个词印了几种音标的，按头一种。
    const shown = side => houseIpa(`/${String(ipa[side] ?? '').split(/[;,]/u)[0].replaceAll('/', '').trim()}/`, side, names[0] ?? '')
    const score = item => (item.ipa ? SIDES.filter(side => shown(side) === item.ipa[side]).length : 0)
    const named = readings.find(item => item.key === READING_OF[id])
    const best = named ?? [...readings].sort((a, b) => score(b) - score(a))[0]
    const certain = best && (named || readings.length === 1 || score(best) > 0)
    const ids = direct.some(Boolean) ? direct : certain ? table[best.key] ?? [null, null] : [null, null]
    if (ids.some(Boolean)) out[id] = ids
    if (!ids.every(Boolean)) missing.push({ id, text: texts[0] ?? '', key: best?.key ?? null, why: !best ? '词典里没有' : !certain ? '分不清是哪种读音' : '这种读音还没录' })
  }
  return { table: out, missing }
}
